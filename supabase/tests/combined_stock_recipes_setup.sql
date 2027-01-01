-- Run only inside the same transaction before applying the combined recipe migration.
DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_cup uuid;
BEGIN
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_cashier IS NULL THEN RAISE EXCEPTION 'An active cashier is required.'; END IF;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Combined test product', 10, false, v_branch) RETURNING id INTO v_product;
  INSERT INTO public.products (category, name, price, is_raw, branch_type)
  VALUES ('Test', 'Combined test cup', 1, true, v_branch) RETURNING id INTO v_cup;
  INSERT INTO public.branch_stock (branch_type, product_id, qty) VALUES (v_branch, v_cup, 10);
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_cup, 1);
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  VALUES (v_branch, v_product, v_cup, 1);
  PERFORM set_config('test.combined_cashier', v_cashier::text, true);
  PERFORM set_config('test.combined_branch', v_branch, true);
  PERFORM set_config('test.combined_product', v_product::text, true);
  PERFORM set_config('test.combined_cup', v_cup::text, true);
END
$test$;
