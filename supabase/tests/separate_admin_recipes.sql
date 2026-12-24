-- Run against a database with active admin and cashier accounts; all data is rolled back.
BEGIN;

DO $test$
DECLARE
  v_admin uuid;
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_cashier_raw uuid;
  v_admin_raw uuid;
  v_order uuid;
  v_other_order uuid;
  v_qty numeric;
  v_sold bigint;
BEGIN
  SELECT id INTO v_admin FROM public.cashiers
  WHERE role = 'admin' AND active IS DISTINCT FROM false LIMIT 1;
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_admin IS NULL OR v_cashier IS NULL OR v_branch <> 'main' THEN
    RAISE EXCEPTION 'An active admin and a main-branch cashier are required';
  END IF;
  IF has_table_privilege('authenticated', 'public.admin_product_recipes', 'INSERT')
     OR has_table_privilege('authenticated', 'public.admin_product_recipes', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.admin_product_recipes', 'DELETE') THEN
    RAISE EXCEPTION 'Admin recipes must only be modified through the validated function';
  END IF;

  INSERT INTO public.products (category, name, price)
  VALUES ('Test', 'Test reporting product', 1) RETURNING id INTO v_product;
  INSERT INTO public.products (category, name, price, is_raw)
  VALUES ('Test', 'Test cashier material', 1, true) RETURNING id INTO v_cashier_raw;
  INSERT INTO public.products (category, name, price, is_raw)
  VALUES ('Test', 'Test reporting material', 1, true) RETURNING id INTO v_admin_raw;
  INSERT INTO public.product_recipes (trigger_product_id, raw_product_id, qty_per_unit, branch_type)
  VALUES (v_product, v_cashier_raw, 1, '*');

  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM public.save_admin_product_recipe('*', v_product,
    jsonb_build_array(jsonb_build_object('ingredient_id', v_admin_raw, 'quantity', 0.25)));
  IF NOT EXISTS (
    SELECT 1 FROM public.product_recipes
    WHERE trigger_product_id = v_product AND raw_product_id = v_cashier_raw AND qty_per_unit = 1
  ) THEN
    RAISE EXCEPTION 'Saving an admin recipe changed the cashier link';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('takeaway', 'completed', v_cashier, v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_product, 'Test reporting product', 1, 2);
  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('dinein', 'active', v_cashier, v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_product, 'Test reporting product', 1, 1);
  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('takeaway', 'cancelled', v_cashier, v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_product, 'Test reporting product', 1, 11);
  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('takeaway', 'active', v_cashier, v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_product, 'Test reporting product', 1, 10);
  UPDATE public.orders SET pending_takeaway = true WHERE id = v_order;
  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('takeaway', 'completed', v_cashier, 'test-other-branch') RETURNING id INTO v_other_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_other_order, v_product, 'Test reporting product', 1, 4);

  EXECUTE 'SET LOCAL ROLE authenticated';
  IF EXISTS (SELECT 1 FROM public.admin_product_recipes WHERE trigger_product_id = v_product) THEN
    RAISE EXCEPTION 'Cashier unexpectedly read admin recipes';
  END IF;
  EXECUTE 'RESET ROLE';

  BEGIN
    PERFORM public.admin_recipe_usage();
    RAISE EXCEPTION 'Cashier unexpectedly accessed admin usage';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Only admins and franchise admins can view recipe usage.' THEN
      RAISE;
    END IF;
  END;
  BEGIN
    PERFORM public.save_admin_product_recipe('*', v_product, '[]'::jsonb);
    RAISE EXCEPTION 'Cashier unexpectedly edited admin recipes';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Only admins and franchise admins can manage product recipes.' THEN
      RAISE;
    END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SELECT items_sold, quantity_used INTO v_sold, v_qty FROM public.admin_recipe_usage()
  WHERE product_id = v_product AND ingredient_id = v_admin_raw AND branch_type = v_branch;
  IF v_sold IS DISTINCT FROM 3 OR v_qty IS DISTINCT FROM 0.75::numeric THEN
    RAISE EXCEPTION 'Incorrect calculated usage: % items, % material', v_sold, v_qty;
  END IF;
  PERFORM public.save_admin_product_recipe('main', v_product,
    jsonb_build_array(jsonb_build_object('ingredient_id', v_admin_raw, 'quantity', 0.5)));
  SELECT items_sold, quantity_used INTO v_sold, v_qty FROM public.admin_recipe_usage()
  WHERE product_id = v_product AND ingredient_id = v_admin_raw AND branch_type = v_branch;
  IF v_sold IS DISTINCT FROM 3 OR v_qty IS DISTINCT FROM 1.5::numeric THEN
    RAISE EXCEPTION 'Editing a recipe did not recalculate past sales';
  END IF;
  SELECT items_sold, quantity_used INTO v_sold, v_qty FROM public.admin_recipe_usage()
  WHERE product_id = v_product AND ingredient_id = v_admin_raw AND branch_type = 'test-other-branch';
  IF v_sold IS DISTINCT FROM 4 OR v_qty IS DISTINCT FROM 1::numeric THEN
    RAISE EXCEPTION 'Other branches should use the global admin recipe';
  END IF;
  INSERT INTO public.admin_product_recipes (trigger_product_id, raw_product_id, qty_per_unit, branch_type)
  VALUES (v_product, v_admin_raw, 0.25, 'test-other-branch');
  UPDATE public.product_recipes SET qty_per_unit = 2 WHERE trigger_product_id = v_product;
  IF NOT EXISTS (
    SELECT 1 FROM public.admin_product_recipes
    WHERE trigger_product_id = v_product AND branch_type = 'main' AND qty_per_unit = 0.5
  ) THEN
    RAISE EXCEPTION 'Editing the cashier link changed the admin recipe';
  END IF;
  UPDATE public.orders SET status = 'completed' WHERE id = v_order;
  SELECT items_sold, quantity_used INTO v_sold, v_qty FROM public.admin_recipe_usage()
  WHERE product_id = v_product AND ingredient_id = v_admin_raw AND branch_type = v_branch;
  IF v_sold IS DISTINCT FROM 13 OR v_qty IS DISTINCT FROM 6.5::numeric THEN
    RAISE EXCEPTION 'Completed pending takeaway was not included';
  END IF;

  UPDATE public.cashiers SET role = 'franchise_admin' WHERE id = v_cashier;
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF NOT EXISTS (SELECT 1 FROM public.admin_product_recipes WHERE trigger_product_id = v_product)
     OR EXISTS (
       SELECT 1 FROM public.admin_product_recipes
       WHERE branch_type NOT IN ('*', v_branch)
     ) THEN
    RAISE EXCEPTION 'Franchise recipe visibility is incorrect';
  END IF;
  EXECUTE 'RESET ROLE';
  IF EXISTS (SELECT 1 FROM public.admin_recipe_usage() WHERE branch_type <> v_branch) THEN
    RAISE EXCEPTION 'Franchise usage included another branch';
  END IF;
  BEGIN
    PERFORM public.save_admin_product_recipe('*', v_product, '[]'::jsonb);
    RAISE EXCEPTION 'Franchise admin unexpectedly changed an all-branches recipe';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Franchise admins can only manage recipes for their own branch.' THEN
      RAISE;
    END IF;
  END;
END
$test$;

ROLLBACK;
