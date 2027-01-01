-- Run after combined_stock_recipes_setup.sql and the migration, then roll back.
DO $test$
DECLARE
  v_cashier uuid := current_setting('test.combined_cashier')::uuid;
  v_branch text := current_setting('test.combined_branch');
  v_product uuid := current_setting('test.combined_product')::uuid;
  v_cup uuid := current_setting('test.combined_cup')::uuid;
  v_admin uuid;
  v_milk uuid;
  v_only_product uuid;
  v_only_material uuid;
  v_shared_product uuid;
  v_override_product uuid;
  v_order uuid;
  v_pending uuid;
  v_day_end uuid;
  v_updated timestamptz;
  v_cup_qty numeric;
  v_milk_qty numeric;
  v_only_qty numeric;
  v_conflicts integer;
BEGIN
  SELECT id INTO v_admin FROM public.cashiers WHERE role = 'admin' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'An active admin is required.'; END IF;
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);

  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT count(*) INTO v_conflicts FROM public.get_stock_recipes(v_branch)
  WHERE trigger_product_id = v_product AND conflict;
  EXECUTE 'RESET ROLE';
  IF v_conflicts <> 2 THEN RAISE EXCEPTION 'Existing duplicate was not flagged.'; END IF;
  BEGIN
    PERFORM public.get_stock_recipes('not-the-cashier-branch');
    RAISE EXCEPTION 'Cross-branch recipe access was allowed';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'You cannot view stock recipes for this branch.' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
    );
    RAISE EXCEPTION 'Duplicate materials were accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'A material is linked in both%' THEN RAISE; END IF;
  END;
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  IF v_cup_qty <> 10 THEN RAISE EXCEPTION 'Rejected sale changed stock.'; END IF;
  BEGIN
    PERFORM public.submit_day_end_stock(
      gen_random_uuid(), jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1)), '[]'::jsonb
    );
    RAISE EXCEPTION 'Conflicted wastage was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'A material is linked in both%before recording wastage.' THEN RAISE; END IF;
  END;
  BEGIN
    v_day_end := public.submit_day_end_stock(
      gen_random_uuid(), '[]'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1))
    );
    IF NOT EXISTS (
      SELECT 1 FROM public.day_end d, jsonb_array_elements(d.manual_snapshot) item
      WHERE d.id = v_day_end AND item->>'product_id' = v_product::text
        AND item->'expected_qty' = 'null'::jsonb AND item->>'recipe_conflict' = 'true'
    ) THEN RAISE EXCEPTION 'Conflicted counts did not preserve an unavailable expected quantity.'; END IF;
    RAISE EXCEPTION 'rollback conflicted snapshot test';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'rollback conflicted snapshot test' THEN RAISE; END IF;
  END;

  DELETE FROM public.admin_product_recipes WHERE trigger_product_id = v_product AND raw_product_id = v_cup;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Combined test milk', 1, true, v_branch) RETURNING id INTO v_milk;
  INSERT INTO public.branch_stock (branch_type, product_id, qty) VALUES (v_branch, v_milk, 10);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_milk, 0.5);

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  BEGIN
    PERFORM public.save_admin_product_recipe(v_branch, v_product, jsonb_build_array(
      jsonb_build_object('ingredient_id', v_milk, 'quantity', 0.5),
      jsonb_build_object('ingredient_id', v_cup, 'quantity', 1)
    ));
    RAISE EXCEPTION 'Admin duplicate was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Raw material % already linked%' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.admin_product_recipes WHERE trigger_product_id = v_product AND raw_product_id = v_milk) THEN
    RAISE EXCEPTION 'A failed admin save removed the old recipe.';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  BEGIN
    PERFORM public.save_cashier_stock_links(v_product, jsonb_build_array(
      jsonb_build_object('raw_product_id', v_cup, 'qty_per_unit', 1),
      jsonb_build_object('raw_product_id', v_milk, 'qty_per_unit', 1)
    ));
    RAISE EXCEPTION 'Cashier duplicate was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Raw material % already linked%' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.product_recipes WHERE trigger_product_id = v_product AND raw_product_id = v_cup) THEN
    RAISE EXCEPTION 'A failed cashier save removed the old link.';
  END IF;

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Shared material product', 10, false, v_branch) RETURNING id INTO v_shared_product;
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_shared_product, v_milk, 1);
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(
        jsonb_build_object('product_id', v_product, 'qty', 6, 'price', 10),
        jsonb_build_object('product_id', v_shared_product, 'qty', 8, 'price', 10)
      )
    );
    RAISE EXCEPTION 'Shared material shortage was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'Not enough % in stock.%' THEN RAISE; END IF;
  END;
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_cup_qty <> 10 OR v_milk_qty <> 10 THEN RAISE EXCEPTION 'Rejected shared-material sale changed stock.'; END IF;
  BEGIN
    PERFORM public.save_cashier_order(
      gen_random_uuid(), NULL, NULL, 'takeaway', NULL, 'Cash', 0, false,
      jsonb_build_array(
        jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10),
        jsonb_build_object('product_id', v_shared_product, 'qty', 3, 'price', 10)
      )
    );
    SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
    IF v_milk_qty <> 6 THEN RAISE EXCEPTION 'Shared material was not deducted for both products.'; END IF;
    RAISE EXCEPTION 'rollback shared-material test';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'rollback shared-material test' THEN RAISE; END IF;
  END;

  SELECT id INTO v_order FROM public.save_cashier_order(
    gen_random_uuid(), NULL, NULL, 'dinein', 1, NULL, 0, false,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 2, 'price', 10))
  );
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_cup_qty <> 8 OR v_milk_qty <> 9 THEN
    RAISE EXCEPTION 'Combined sale deducted incorrect stock: %, %', v_cup_qty, v_milk_qty;
  END IF;
  UPDATE public.admin_product_recipes SET qty_per_unit = 1 WHERE trigger_product_id = v_product AND raw_product_id = v_milk;
  SELECT updated_at INTO v_updated FROM public.orders WHERE id = v_order;
  PERFORM public.save_cashier_order(
    gen_random_uuid(), v_order, v_updated, 'dinein', 1, 'Cash', 0, true,
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10))
  );
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_cup_qty <> 9 OR v_milk_qty <> 9 THEN
    RAISE EXCEPTION 'Order edit did not preserve the original reservation: %, %', v_cup_qty, v_milk_qty;
  END IF;
  PERFORM set_config('app.atomic_cashier_order', '', true);
  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1, 'price', 10)), 0
  );
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 10);
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_cup_qty <> 8 OR v_milk_qty <> 8 THEN
    RAISE EXCEPTION 'Pending order did not deduct combined materials once: %, %', v_cup_qty, v_milk_qty;
  END IF;

  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Admin only product', 10, false, v_branch) RETURNING id INTO v_only_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Admin only material', 1, true, v_branch) RETURNING id INTO v_only_material;
  INSERT INTO public.branch_stock (branch_type, product_id, qty) VALUES (v_branch, v_only_material, 10);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_only_product, v_only_material, 1);
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Branch override product', 10, false, v_branch) RETURNING id INTO v_override_product;
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES ('*', v_override_product, v_milk, 1), (v_branch, v_override_product, v_only_material, 1);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES ('*', v_override_product, v_cup, 1);
  IF (SELECT count(*) FROM public.get_stock_recipes(v_branch) WHERE trigger_product_id = v_override_product) <> 2
     OR NOT EXISTS (SELECT 1 FROM public.get_stock_recipes(v_branch) WHERE trigger_product_id = v_override_product AND raw_product_id = v_only_material)
     OR NOT EXISTS (SELECT 1 FROM public.get_stock_recipes(v_branch) WHERE trigger_product_id = v_override_product AND raw_product_id = v_cup)
     OR EXISTS (SELECT 1 FROM public.get_stock_recipes(v_branch) WHERE trigger_product_id = v_override_product AND raw_product_id = v_milk) THEN
    RAISE EXCEPTION 'Recipe sources did not resolve branch overrides independently.';
  END IF;
  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_only_product, 'qty', 2, 'price', 10)), 0
  );
  SELECT qty INTO v_only_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_only_material;
  IF v_only_qty <> 8 THEN RAISE EXCEPTION 'Admin-only pending recipe deducted incorrect stock: %', v_only_qty; END IF;
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 20);

  PERFORM public.submit_day_end_stock(
    gen_random_uuid(), jsonb_build_array(jsonb_build_object('product_id', v_product, 'qty', 1)), '[]'::jsonb
  );
  SELECT qty INTO v_cup_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_cup;
  SELECT qty INTO v_milk_qty FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_milk;
  IF v_cup_qty <> 7 OR v_milk_qty <> 7 THEN
    RAISE EXCEPTION 'Day-end wastage did not deduct combined materials: %, %', v_cup_qty, v_milk_qty;
  END IF;
END
$test$;
