-- Run after 20270102020000_cashier_material_availability.sql with an active cashier.
BEGIN;
DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_admin_product uuid;
  v_material uuid;
  v_admin_material uuid;
  v_order uuid;
  v_pending uuid;
  v_request uuid := gen_random_uuid();
  v_day_end uuid := gen_random_uuid();
  v_updated timestamptz;
  v_qty numeric;
BEGIN
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_cashier IS NULL THEN RAISE EXCEPTION 'An active cashier is required.'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Product stock sale test', 10, false, v_branch) RETURNING id INTO v_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Admin-only stock sale test', 10, false, v_branch) RETURNING id INTO v_admin_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Product stock material test', 1, true, v_branch) RETURNING id INTO v_material;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Product stock admin material test', 1, true, v_branch) RETURNING id INTO v_admin_material;
  INSERT INTO public.branch_stock (branch_type, product_id, qty)
  VALUES (v_branch, v_product, 10), (v_branch, v_admin_product, 3),
    (v_branch, v_material, 20), (v_branch, v_admin_material, 2);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_material, 2);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_admin_material, 1), (v_branch, v_admin_product, v_admin_material, 1);

  SELECT id INTO v_order FROM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 3, 'price', 10))
  );
  PERFORM public.save_cashier_order(
    v_request, NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 3, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_product;
  IF v_qty <> 7 THEN RAISE EXCEPTION 'Sale or retry deducted incorrect product stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_qty <> 14 THEN RAISE EXCEPTION 'Sale or retry deducted incorrect material stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_admin_material;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Sale deducted incorrect admin material stock: %', v_qty; END IF;

  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, 'Cash', 0, true,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_product;
  IF v_qty <> 9 THEN RAISE EXCEPTION 'Order reduction did not restore product stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_qty <> 18 THEN RAISE EXCEPTION 'Order reduction did not restore material stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_admin_material;
  IF v_qty <> 1 THEN RAISE EXCEPTION 'Order reduction restored incorrect admin material stock: %', v_qty; END IF;

  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10)), 0
  );
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 20);
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_product;
  IF v_qty <> 7 THEN RAISE EXCEPTION 'Pending completion deducted incorrect product stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_qty <> 14 THEN RAISE EXCEPTION 'Pending completion deducted incorrect material stock: %', v_qty; END IF;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_admin_material;
  IF v_qty <> 0 THEN RAISE EXCEPTION 'Pending sale deducted incorrect admin material stock: %', v_qty; END IF;

  UPDATE public.branch_stock SET qty = 20 WHERE branch_type = v_branch AND product_id = v_material;
  PERFORM public.submit_day_end_stock(v_day_end, '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 10)));
  IF NOT EXISTS (
    SELECT 1 FROM public.day_end d, jsonb_array_elements(d.manual_snapshot) item
    WHERE d.id = v_day_end AND (item->>'product_id')::uuid = v_product
      AND (item->>'expected_qty')::numeric = 10
  ) THEN RAISE EXCEPTION 'Day-end snapshot did not capture cashier material availability.'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.day_end d, jsonb_array_elements(d.manual_snapshot) item
    WHERE d.id = v_day_end AND (item->>'product_id')::uuid = v_admin_product
      AND (item->>'expected_qty')::numeric = 3
  ) THEN RAISE EXCEPTION 'Admin-only recipe did not retain product stock in snapshot.'; END IF;

  UPDATE public.branch_stock SET qty = 0 WHERE branch_type = v_branch AND product_id = v_product;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Product shortage was accepted.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.place_pending_takeaway(
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10)), 0
    );
    RAISE EXCEPTION 'Pending product shortage was accepted.';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  SELECT qty INTO v_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_material;
  IF v_qty <> 20 THEN RAISE EXCEPTION 'Failed sale changed material stock: %', v_qty; END IF;
END
$test$;
ROLLBACK;
