-- Run against a test database with an active cashier; all changes are rolled back.
BEGIN;

DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_product uuid;
  v_total numeric;
  v_balance_rows bigint;
  v_failed boolean := false;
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

  UPDATE public.petty_cash SET balance = 0 WHERE branch_type = v_branch;
  SELECT count(*) INTO v_balance_rows FROM public.petty_cash WHERE branch_type = v_branch;

  INSERT INTO public.products (category, name, price, is_raw)
  VALUES ('Test', 'Sales-funded petty expense test', 1, true)
  RETURNING id INTO v_product;

  v_total := public.record_cashier_petty_cash_expenses(jsonb_build_array(
    jsonb_build_object('name', 'Sales-funded petty expense test', 'product_id', v_product,
                       'quantity', 2, 'unit', 'pcs', 'unit_price', 3.25),
    jsonb_build_object('name', 'Unlinked expense', 'quantity', 1, 'unit', 'pcs', 'unit_price', 5)
  ));
  IF v_total <> 11.50 THEN
    RAISE EXCEPTION 'Unexpected expense total: %', v_total;
  END IF;
  IF (SELECT count(*) FROM public.petty_cash_expenses
      WHERE cashier_id = v_cashier AND branch_type = v_branch
        AND product_id = v_product AND amount = 6.50) <> 1
     OR (SELECT qty FROM public.branch_stock
         WHERE branch_type = v_branch AND product_id = v_product) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Expense or linked stock was not recorded correctly';
  END IF;
  IF (SELECT count(*) FROM public.petty_cash WHERE branch_type = v_branch) <> v_balance_rows
     OR EXISTS (SELECT 1 FROM public.petty_cash WHERE branch_type = v_branch AND balance <> 0) THEN
    RAISE EXCEPTION 'A separate petty-cash balance was changed';
  END IF;

  DELETE FROM public.petty_cash WHERE branch_type = v_branch;
  PERFORM public.record_cashier_petty_cash_expenses(jsonb_build_array(
    jsonb_build_object('name', 'No separate balance', 'quantity', 1, 'unit', 'pcs', 'unit_price', 2)
  ));
  IF EXISTS (SELECT 1 FROM public.petty_cash WHERE branch_type = v_branch)
     OR NOT EXISTS (
       SELECT 1 FROM public.petty_cash_expenses
       WHERE cashier_id = v_cashier AND branch_type = v_branch
         AND description = 'No separate balance' AND amount = 2
     ) THEN
    RAISE EXCEPTION 'Expense without a separate balance was not recorded correctly';
  END IF;

  BEGIN
    PERFORM public.record_cashier_petty_cash_expenses(jsonb_build_array(
      jsonb_build_object('name', 'Invalid expense', 'quantity', 1, 'unit', 'pcs', 'unit_price', 0)
    ));
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed OR EXISTS (
    SELECT 1 FROM public.petty_cash_expenses
    WHERE cashier_id = v_cashier AND description = 'Invalid expense'
  ) THEN
    RAISE EXCEPTION 'Invalid expenses must fail without recording data';
  END IF;

  v_failed := false;
  BEGIN
    PERFORM public.record_cashier_petty_cash_expenses(jsonb_build_array(
      jsonb_build_object('name', 'Atomicity test', 'product_id', v_product,
                         'quantity', 1, 'unit', 'pcs', 'unit_price', 1),
      jsonb_build_object('name', 'Missing product', 'product_id', '00000000-0000-0000-0000-000000000000',
                         'quantity', 1, 'unit', 'pcs', 'unit_price', 1)
    ));
  EXCEPTION WHEN raise_exception THEN
    v_failed := true;
  END;
  IF NOT v_failed
     OR (SELECT count(*) FROM public.petty_cash_expenses WHERE product_id = v_product) <> 1
     OR (SELECT qty FROM public.branch_stock
         WHERE branch_type = v_branch AND product_id = v_product) IS DISTINCT FROM 2
     OR (SELECT count(*) FROM public.stock_updates WHERE product_id = v_product) <> 1
     OR (SELECT count(*) FROM public.stock_movements WHERE product_id = v_product) <> 1 THEN
    RAISE EXCEPTION 'A failed batch must not record earlier items';
  END IF;

  IF has_function_privilege('anon', 'public.record_cashier_petty_cash_expenses(jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.record_cashier_petty_cash_expenses(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected expense function permissions';
  END IF;
END
$test$;

ROLLBACK;
