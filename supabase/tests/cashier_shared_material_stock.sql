-- Run after 20270102030000_cashier_shared_material_stock.sql with an active cashier.
BEGIN;
DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_sub uuid;
  v_tandoori uuid;
  v_bun uuid;
  v_admin_product uuid;
  v_admin_material uuid;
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
    VALUES ('Test', 'Shared chicken sub', 10, false, v_branch) RETURNING id INTO v_sub;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
    VALUES ('Test', 'Shared tandoori sub', 10, false, v_branch) RETURNING id INTO v_tandoori;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
    VALUES ('Test', 'Shared bun', 1, true, v_branch) RETURNING id INTO v_bun;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
    VALUES ('Test', 'Admin-only product', 10, false, v_branch) RETURNING id INTO v_admin_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
    VALUES ('Test', 'Admin-only material', 1, true, v_branch) RETURNING id INTO v_admin_material;
  INSERT INTO public.branch_stock (branch_type, product_id, qty)
    VALUES (v_branch, v_sub, 0), (v_branch, v_tandoori, 0), (v_branch, v_bun, 3),
      (v_branch, v_admin_product, 2), (v_branch, v_admin_material, 0);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
    VALUES (v_branch, v_sub, v_bun, 1), (v_branch, v_tandoori, v_bun, 1);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
    VALUES (v_branch, v_sub, v_admin_material, 1), (v_branch, v_admin_product, v_admin_material, 1);

  SELECT id INTO v_order FROM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_sub, 'qty', 1, 'price', 10))
  );
  PERFORM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_sub, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_bun;
  IF v_qty <> 2 THEN RAISE EXCEPTION 'Sale or retry changed shared bun stock incorrectly: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_sub;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Cashier-linked product stock was deducted: %', v_qty; END IF;

  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_tandoori, 'qty', 1, 'price', 10)), 0
  );
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 10);
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_bun;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Pending completion changed bun stock incorrectly: %', v_qty; END IF;

  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(
      jsonb_build_object('product_id', v_sub, 'qty', 1, 'price', 10),
      jsonb_build_object('product_id', v_tandoori, 'qty', 1, 'price', 10)
    )
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_bun;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Increasing the order did not reserve the shared bun: %', v_qty; END IF;
  BEGIN
    PERFORM public.place_pending_takeaway(
      jsonb_build_array(jsonb_build_object('product_id', v_tandoori, 'qty', 1, 'price', 10)), 0
    );
    RAISE EXCEPTION 'Pending order accepted without buns.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_sub, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Sale accepted without buns.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;

  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, 'Cash', 0, true,
    jsonb_build_array(jsonb_build_object('product_id', v_tandoori, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_bun;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Reducing the order did not restore the shared bun: %', v_qty; END IF;
  BEGIN
    PERFORM public.place_pending_takeaway(
      jsonb_build_array(
        jsonb_build_object('product_id', v_sub, 'qty', 1, 'price', 10),
        jsonb_build_object('product_id', v_tandoori, 'qty', 1, 'price', 10)
      ), 0
    );
    RAISE EXCEPTION 'Pending order overbooked the shared bun.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;

  PERFORM public.save_cashier_order(
    gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_admin_product, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_admin_product;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Admin-only product stock was not deducted: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_admin_material;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Empty admin material stock changed: %', v_qty; END IF;
  UPDATE public.branch_stock SET qty = 0 WHERE branch_type = v_branch AND product_id = v_admin_product;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_admin_product, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Admin-only sale accepted without product stock.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
END
$test$;
ROLLBACK;
