-- Run after the partial-admin-recipe migration inside a transaction, then roll back.
DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_admin_product uuid;
  v_cashier_product uuid;
  v_standalone uuid;
  v_milk uuid;
  v_cup uuid;
  v_order uuid;
  v_pending uuid;
  v_request uuid := gen_random_uuid();
  v_updated timestamptz;
  v_qty numeric;
BEGIN
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_cashier IS NULL THEN RAISE EXCEPTION 'An active cashier is required.'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Partial recipe product', 10, false, v_branch) RETURNING id INTO v_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Partial admin-only product', 10, false, v_branch) RETURNING id INTO v_admin_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Strict cashier product', 10, false, v_branch) RETURNING id INTO v_cashier_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Strict standalone product', 10, false, v_branch) RETURNING id INTO v_standalone;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Partial recipe material', 1, true, v_branch) RETURNING id INTO v_milk;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Strict recipe material', 1, true, v_branch) RETURNING id INTO v_cup;
  INSERT INTO public.branch_stock (branch_type, product_id, qty)
  VALUES (v_branch, v_milk, 2), (v_branch, v_cup, 10), (v_branch, v_standalone, 0);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_milk, 1), (v_branch, v_admin_product, v_milk, 1);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_cup, 1), (v_branch, v_cashier_product, v_milk, 1);

  SELECT id INTO v_order FROM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 5, 'price', 10))
  );
  PERFORM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 5, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 OR NOT EXISTS (
    SELECT 1 FROM public.cashier_order_admin_reservations
    WHERE order_id = v_order AND raw_product_id = v_milk AND desired_qty = 5 AND deducted_qty = 2
  ) THEN RAISE EXCEPTION 'Partial deduction or idempotent retry failed.'; END IF;

  UPDATE public.branch_stock SET qty = 2 WHERE branch_type = v_branch AND product_id = v_milk;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 5, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 2 THEN RAISE EXCEPTION 'Unchanged edit deducted previously unavailable stock.'; END IF;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 6, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Order increase did not deduct only newly available stock.'; END IF;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, 'Cash', 0, true,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 2 THEN RAISE EXCEPTION 'Order reduction restored a quantity that was not deducted.'; END IF;

  UPDATE public.branch_stock SET qty = 0 WHERE branch_type = v_branch AND product_id = v_milk;
  SELECT id INTO v_order FROM public.save_cashier_order(
    gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_admin_product, 'qty', 2, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Zero-stock admin sale changed material stock.'; END IF;
  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_admin_product, 'qty', 1, 'price', 10)), 0
  );
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 10);
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Zero-stock pending sale changed material stock.'; END IF;

  BEGIN
    PERFORM public.place_pending_takeaway(
      jsonb_build_array(jsonb_build_object('product_id', v_cashier_product, 'qty', 1, 'price', 10)), 0
    );
    RAISE EXCEPTION 'Pending cashier material shortage was accepted.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_cashier_product, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Cashier material shortage was accepted.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_standalone, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Standalone product shortage was accepted.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;

  UPDATE public.branch_stock SET qty = 2 WHERE branch_type = v_branch AND product_id = v_milk;
  SELECT id INTO v_order FROM public.save_cashier_order(
    gen_random_uuid(), NULL, NULL, 'dinein', 2, NULL, 0, false,
    jsonb_build_array(
      jsonb_build_object('product_id', v_admin_product, 'qty', 4, 'price', 10),
      jsonb_build_object('product_id', v_cashier_product, 'qty', 1, 'price', 10)
    )
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 OR NOT EXISTS (
    SELECT 1 FROM public.cashier_order_admin_reservations
    WHERE order_id = v_order AND sale_product_id = v_admin_product AND deducted_qty = 1
  ) THEN RAISE EXCEPTION 'Shared sale did not reserve strict stock before admin stock.'; END IF;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 2, 'Cash', 0, true,
    jsonb_build_array(jsonb_build_object('product_id', v_cashier_product, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Removing the partial admin item restored the wrong amount.'; END IF;

  UPDATE public.branch_stock SET qty = 2 WHERE branch_type = v_branch AND product_id = v_milk;
  v_pending := public.place_pending_takeaway(
    jsonb_build_array(
      jsonb_build_object('product_id', v_admin_product, 'qty', 4, 'price', 10),
      jsonb_build_object('product_id', v_cashier_product, 'qty', 1, 'price', 10)
    ), 0
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Shared pending material did not prioritize the strict requirement.'; END IF;
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 50);
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Pending completion deducted stock twice.'; END IF;
END
$test$;
