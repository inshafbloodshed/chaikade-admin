-- Run against a test database with active admin and cashier accounts; changes are rolled back.
BEGIN;

DO $test$
DECLARE
  v_admin uuid;
  v_cashier uuid;
  v_rejected boolean := false;
BEGIN
  SELECT id INTO v_admin FROM public.cashiers
  WHERE role = 'admin' AND active IS DISTINCT FROM false LIMIT 1;
  SELECT id INTO v_cashier FROM public.cashiers
  WHERE role = 'cashier' AND active IS DISTINCT FROM false LIMIT 1;
  IF v_admin IS NULL OR v_cashier IS NULL THEN
    RAISE EXCEPTION 'An active admin and cashier are required';
  END IF;

  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO public.report_opening_balances (period_key, amount)
  VALUES ('test:opening-balance', 125.50)
  ON CONFLICT (period_key) DO UPDATE SET amount = EXCLUDED.amount;
  IF (SELECT amount FROM public.report_opening_balances
      WHERE period_key = 'test:opening-balance') IS DISTINCT FROM 125.50::numeric THEN
    RAISE EXCEPTION 'Admin could not save an opening balance';
  END IF;
  BEGIN
    INSERT INTO public.report_opening_balances (period_key, amount) VALUES ('test:negative', -1);
  EXCEPTION WHEN check_violation THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'Negative opening balance was accepted'; END IF;
  EXECUTE 'RESET ROLE';

  UPDATE public.cashiers SET role = 'franchise_admin' WHERE id = v_cashier;
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF EXISTS (SELECT 1 FROM public.report_opening_balances WHERE period_key = 'test:opening-balance') THEN
    RAISE EXCEPTION 'Franchise admin could read opening balances';
  END IF;
  v_rejected := false;
  BEGIN
    INSERT INTO public.report_opening_balances (period_key, amount) VALUES ('test:forbidden', 1);
  EXCEPTION WHEN insufficient_privilege THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'Franchise admin could save an opening balance'; END IF;
  EXECUTE 'RESET ROLE';
END
$test$;

ROLLBACK;
