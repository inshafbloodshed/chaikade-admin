-- Run against a database with an active cashier; all test data is rolled back.
BEGIN;

DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_raw uuid;
  v_first uuid;
  v_second uuid;
  v_order uuid;
  v_pending uuid;
  v_stock numeric;
BEGIN
  SELECT id, coalesce(branch_type, 'main') INTO v_cashier, v_branch
  FROM public.cashiers
  WHERE role = 'cashier' AND active IS DISTINCT FROM false
  LIMIT 1;
  IF v_cashier IS NULL THEN
    RAISE EXCEPTION 'An active cashier is required for this test';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  IF public.current_cashier_role() IS DISTINCT FROM 'cashier' THEN
    RAISE EXCEPTION 'Unable to simulate a cashier session';
  END IF;

  INSERT INTO public.products (category, name, price, is_raw)
  VALUES ('Test', 'Test shared raw material', 1, true) RETURNING id INTO v_raw;
  INSERT INTO public.products (category, name, price)
  VALUES ('Test', 'Test shared product A', 1) RETURNING id INTO v_first;
  INSERT INTO public.products (category, name, price)
  VALUES ('Test', 'Test shared product B', 1) RETURNING id INTO v_second;
  INSERT INTO public.product_recipes (trigger_product_id, raw_product_id, qty_per_unit, branch_type)
  VALUES (v_first, v_raw, 1, v_branch), (v_second, v_raw, 1, v_branch);
  INSERT INTO public.branch_stock (branch_type, product_id, qty)
  VALUES (v_branch, v_raw, 10);

  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('dinein', 'active', v_cashier, v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_first, 'Test shared product A', 1, 1);
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 10 THEN
    RAISE EXCEPTION 'Normal cashier order deducted stock in the trigger: %', v_stock;
  END IF;

  -- Simulate the cashier app's stock adjustment and a subsequent order edit.
  UPDATE public.branch_stock SET qty = qty - 1 WHERE branch_type = v_branch AND product_id = v_raw;
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 9 OR (
    SELECT count(*) FROM public.product_recipes
    WHERE trigger_product_id IN (v_first, v_second)
      AND raw_product_id = v_raw
      AND floor(v_stock / qty_per_unit) = 9
  ) <> 2 THEN
    RAISE EXCEPTION 'Both shared products should have nine available';
  END IF;
  DELETE FROM public.order_items WHERE order_id = v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_first, 'Test shared product A', 1, 2);
  UPDATE public.branch_stock SET qty = qty - 1 WHERE branch_type = v_branch AND product_id = v_raw;
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 8 THEN
    RAISE EXCEPTION 'Cashier order edit deducted the wrong amount: %', v_stock;
  END IF;

  v_pending := public.place_pending_takeaway(
    jsonb_build_array(jsonb_build_object('product_id', v_second, 'qty', 1, 'price', 1)), 0
  );
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 7 THEN
    RAISE EXCEPTION 'Pending takeaway did not deduct exactly one: %', v_stock;
  END IF;
  PERFORM public.complete_pending_takeaway(v_pending, 'Cash', 1);
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 7 THEN
    RAISE EXCEPTION 'Pending takeaway payment deducted stock again: %', v_stock;
  END IF;

  -- Non-cashier insertions retain database-managed recipe deductions.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  INSERT INTO public.orders (order_type, branch_type)
  VALUES ('takeaway', v_branch) RETURNING id INTO v_order;
  INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
  VALUES (v_order, v_first, 'Test shared product A', 1, 1);
  SELECT qty INTO v_stock FROM public.branch_stock WHERE branch_type = v_branch AND product_id = v_raw;
  IF v_stock <> 6 THEN
    RAISE EXCEPTION 'Non-cashier recipe deduction failed: %', v_stock;
  END IF;
END
$test$;

ROLLBACK;
