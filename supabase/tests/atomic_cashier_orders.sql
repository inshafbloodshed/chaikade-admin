-- Run inside a transaction after applying the atomic order migration; roll back afterwards.
DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_material uuid;
  v_order uuid;
  v_stock numeric;
  v_count integer;
  v_request uuid := gen_random_uuid();
  v_duplicate uuid;
  v_updated timestamptz;
  v_old_updated timestamptz;
  v_status text;
  v_direct uuid;
  v_pending uuid;
BEGIN
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_cashier IS NULL THEN RAISE EXCEPTION 'An active cashier is required.'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  IF has_table_privilege('authenticated', 'public.cashier_order_reservations', 'SELECT')
     OR has_table_privilege('authenticated', 'public.cashier_order_reservation_items', 'INSERT')
     OR has_table_privilege('authenticated', 'public.cashier_order_requests', 'SELECT') THEN
    RAISE EXCEPTION 'Reservation and request tables must not be directly accessible.';
  END IF;

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Atomic test material', 1, true, v_branch) RETURNING id INTO v_material;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Atomic test product', 10, false, v_branch) RETURNING id INTO v_product;
  INSERT INTO public.branch_stock (branch_type, product_id, qty) VALUES (v_branch, v_material, 10);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_material, 2);

  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT id INTO v_order FROM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10))
  );
  EXECUTE 'RESET ROLE';
  SELECT id INTO v_duplicate FROM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10))
  );
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_stock <> 6 OR v_duplicate IS DISTINCT FROM v_order THEN
    RAISE EXCEPTION 'New order or retry deducted incorrect stock: %', v_stock;
  END IF;
  PERFORM set_config('app.atomic_cashier_order', '', true);
  BEGIN
    UPDATE public.order_items SET qty = 4 WHERE order_id = v_order;
    RAISE EXCEPTION 'Outdated cashier unexpectedly edited order items';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Update the cashier app before changing normal order items.' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.orders SET status = 'completed' WHERE id = v_order;
    RAISE EXCEPTION 'Outdated cashier unexpectedly completed an order';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Update the cashier app before editing orders.' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.save_cashier_order(
      v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 3, 'price', 10))
    );
    RAISE EXCEPTION 'A reused request with different items was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'This order request was already used with different details.' THEN RAISE; END IF;
  END;

  SELECT updated_at INTO v_old_updated FROM public.orders WHERE id = v_order;
  UPDATE public.product_recipes SET qty_per_unit = 3 WHERE trigger_product_id = v_product;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_old_updated, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_stock <> 7 THEN RAISE EXCEPTION 'Edit did not use the original stock reservation: %', v_stock; END IF;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;

  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), v_order, v_old_updated, 'dinein', 1, NULL, 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'A stale order edit was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'This order changed on another device. Reload it before saving.' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), v_order, v_updated, 'dinein', 1, NULL, 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 5, 'price', 10))
    );
    RAISE EXCEPTION 'Insufficient stock was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough %' THEN RAISE; END IF;
  END;
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  SELECT qty INTO v_count FROM public.order_items WHERE order_id = v_order;
  IF v_stock <> 7 OR v_count <> 1 THEN
    RAISE EXCEPTION 'Failed edit changed stock or order items.';
  END IF;

  PERFORM public.save_cashier_order(gen_random_uuid(), v_order, v_updated, 'dinein', 1, NULL, 0, false, '[]'::jsonb);
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_stock <> 10 OR EXISTS (SELECT 1 FROM public.order_items WHERE order_id = v_order) THEN
    RAISE EXCEPTION 'Removing all items did not restore the reserved stock.';
  END IF;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  SELECT status INTO v_status FROM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, 'Cash', 0, true, '[]'::jsonb
  );
  IF v_status <> 'completed' THEN RAISE EXCEPTION 'Order was not completed atomically.'; END IF;

  PERFORM set_config('app.atomic_cashier_order', '', true);
  BEGIN
    INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
    VALUES ('takeaway', 'completed', v_cashier, v_branch);
    RAISE EXCEPTION 'Outdated cashier unexpectedly created an order';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Update the cashier app before placing normal orders.' THEN RAISE; END IF;
  END;

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Atomic direct stock', 5, false, v_branch) RETURNING id INTO v_direct;
  INSERT INTO public.branch_stock (branch_type, product_id, qty) VALUES (v_branch, v_direct, 4);
  PERFORM public.save_cashier_order(
    gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_direct, 'qty', 2, 'price', 5))
  );
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_direct;
  IF v_stock <> 2 THEN RAISE EXCEPTION 'Direct product stock deducted incorrectly: %', v_stock; END IF;

  PERFORM set_config('app.atomic_cashier_order', '', true);
  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10)), 0
  );
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_stock <> 7 THEN RAISE EXCEPTION 'Pending takeaway deducted incorrectly: %', v_stock; END IF;
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 10);
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_stock <> 7 THEN RAISE EXCEPTION 'Pending takeaway deducted twice: %', v_stock; END IF;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_direct, 'qty', 1, 'price', 5))
    );
    RAISE EXCEPTION 'An unauthenticated order was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'An active cashier account is required.' THEN RAISE; END IF;
  END;
END
$test$;
