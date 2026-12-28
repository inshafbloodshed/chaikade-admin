-- Run against a migrated test database with an active cashier; changes roll back.
BEGIN;

DO $test$
DECLARE
  v_cashier uuid;
  v_branch text;
  v_first uuid;
  v_second uuid;
  v_takeaway uuid;
  v_number bigint;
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

  INSERT INTO public.day_end (id, branch_type, cashier_id, total_sales, total_wastage_qty,
    petty_cash_remaining, petty_cash_spent, cash_in_drawer, wastage_snapshot, manual_snapshot,
    sales_breakdown, petty_spent, period_start, period_end)
  VALUES (gen_random_uuid(), v_branch, v_cashier, 0, 0, 0, 0, 0, '[]', '[]', '{}', '0',
    clock_timestamp(), clock_timestamp());

  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('dinein', 'active', v_cashier, v_branch)
  RETURNING id, dinein_ticket_number INTO v_first, v_number;
  IF v_number IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected first ticket number 1, got %', v_number;
  END IF;

  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('takeaway', 'completed', v_cashier, v_branch)
  RETURNING id, dinein_ticket_number INTO v_takeaway, v_number;
  IF v_number IS NOT NULL THEN
    RAISE EXCEPTION 'Takeaway received a dine-in ticket number';
  END IF;

  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('dinein', 'active', v_cashier, v_branch)
  RETURNING id, dinein_ticket_number INTO v_second, v_number;
  IF v_number IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Expected second ticket number 2, got %', v_number;
  END IF;

  UPDATE public.orders SET status = 'completed' WHERE id IN (v_first, v_second);
  SELECT dinein_ticket_number INTO v_number FROM public.orders WHERE id = v_first;
  IF v_number IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Updating an order changed its ticket number';
  END IF;

  INSERT INTO public.day_end (id, branch_type, cashier_id, total_sales, total_wastage_qty,
    petty_cash_remaining, petty_cash_spent, cash_in_drawer, wastage_snapshot, manual_snapshot,
    sales_breakdown, petty_spent, period_start, period_end)
  VALUES (gen_random_uuid(), v_branch, v_cashier, 0, 0, 0, 0, 0, '[]', '[]', '{}', '0',
    clock_timestamp(), clock_timestamp());

  INSERT INTO public.orders (order_type, status, cashier_id, branch_type)
  VALUES ('dinein', 'active', v_cashier, v_branch)
  RETURNING dinein_ticket_number INTO v_number;
  IF v_number IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Expected ticket number 1 after day end, got %', v_number;
  END IF;
END
$test$;

ROLLBACK;
