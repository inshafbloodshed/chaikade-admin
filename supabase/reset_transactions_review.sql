-- REVIEW SCRIPT: this removes transaction history for every branch.
-- Back up the database, stop all apps/writes, and test on a restored copy first.
-- The original database schema is not included in this repository. Check for
-- additional transaction tables and custom triggers before using this script.
-- Apply all migrations through 20261228010000 before running this script.
-- Run in the Supabase SQL Editor as a database owner, not through the app.
-- The final ROLLBACK makes this a dry run. After reviewing the output, replace
-- it with COMMIT only when you are ready to permanently apply the reset.
-- Product and GRN catalog details, prices, recipes, accounts, branches,
-- employees, and royalty schedules are retained. The GRN catalog's last-used
-- metadata is also retained. Dine-in ticket numbering restarts at 1.

BEGIN;

-- Lock all affected tables together so the counts and reset are consistent.
LOCK TABLE
  public.order_items, public.orders,
  public.purchase_items, public.purchases,
  public.petty_cash_expenses, public.petty_cash_reimbursements,
  public.wastage, public.day_end, public.manual_stock,
  public.stock_movements, public.stock_updates,
  public.royalty_payments, public.royalty_dues,
  public.employee_salary_records, public.other_expenses,
  public.report_opening_balances, public.dinein_ticket_counters,
  public.products, public.branch_stock, public.warehouse_stock, public.petty_cash
IN ACCESS EXCLUSIVE MODE;

CREATE TEMP TABLE reset_products ON COMMIT DROP AS
SELECT id, to_jsonb(products) - 'qty' AS details FROM public.products;

-- RESTRICT is intentional: unknown referencing tables cause an error rather
-- than being cleared automatically. Identity sequences are not restarted.
TRUNCATE TABLE
  public.order_items, public.orders,
  public.purchase_items, public.purchases,
  public.petty_cash_expenses, public.petty_cash_reimbursements,
  public.wastage, public.day_end, public.manual_stock,
  public.stock_movements, public.stock_updates,
  public.royalty_payments, public.royalty_dues,
  public.employee_salary_records, public.other_expenses,
  public.report_opening_balances, public.dinein_ticket_counters
RESTRICT;

UPDATE public.products SET qty = 0 WHERE qty IS DISTINCT FROM 0;
UPDATE public.branch_stock SET qty = 0 WHERE qty IS DISTINCT FROM 0;
UPDATE public.warehouse_stock SET qty = 0 WHERE qty IS DISTINCT FROM 0;
UPDATE public.petty_cash SET balance = 0 WHERE balance IS DISTINCT FROM 0;

DO $$
DECLARE
  table_name text;
  remaining bigint;
BEGIN
  IF EXISTS (
    (SELECT id, details FROM reset_products
     EXCEPT SELECT id, to_jsonb(products) - 'qty' FROM public.products)
    UNION ALL
    (SELECT id, to_jsonb(products) - 'qty' FROM public.products
     EXCEPT SELECT id, details FROM reset_products)
  ) THEN
    RAISE EXCEPTION 'Product details other than quantity changed; reset aborted.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.products WHERE qty IS DISTINCT FROM 0)
     OR EXISTS (SELECT 1 FROM public.branch_stock WHERE qty IS DISTINCT FROM 0)
     OR EXISTS (SELECT 1 FROM public.warehouse_stock WHERE qty IS DISTINCT FROM 0)
     OR EXISTS (SELECT 1 FROM public.petty_cash WHERE balance IS DISTINCT FROM 0) THEN
    RAISE EXCEPTION 'Some quantities or petty-cash balances are not zero; reset aborted.';
  END IF;
  FOREACH table_name IN ARRAY ARRAY[
    'order_items', 'orders', 'purchase_items', 'purchases',
    'petty_cash_expenses', 'petty_cash_reimbursements', 'wastage', 'day_end',
    'manual_stock', 'stock_movements', 'stock_updates', 'royalty_payments',
    'royalty_dues', 'employee_salary_records', 'other_expenses',
    'report_opening_balances', 'dinein_ticket_counters'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO remaining;
    IF remaining <> 0 THEN
      RAISE EXCEPTION 'Transaction table % is not empty; reset aborted.', table_name;
    END IF;
  END LOOP;
END
$$;

SELECT
  (SELECT count(*) FROM public.products) AS products_preserved,
  (SELECT count(*) FROM public.orders) AS remaining_orders,
  (SELECT count(*) FROM public.purchases) AS remaining_purchases,
  (SELECT count(*) FROM public.day_end) AS remaining_day_ends,
  (SELECT count(*) FROM public.report_opening_balances) AS remaining_opening_balances,
  (SELECT count(*) FROM public.dinein_ticket_counters) AS remaining_ticket_counters,
  (SELECT count(*) FROM public.branch_stock WHERE qty IS DISTINCT FROM 0) AS nonzero_branch_stock,
  (SELECT count(*) FROM public.warehouse_stock WHERE qty IS DISTINCT FROM 0) AS nonzero_warehouse_stock,
  (SELECT count(*) FROM public.petty_cash WHERE balance IS DISTINCT FROM 0) AS nonzero_petty_cash;

ROLLBACK;
