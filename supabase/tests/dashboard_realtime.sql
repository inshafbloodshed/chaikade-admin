-- Run after the dashboard and report realtime migrations.
DO $test$
DECLARE
  missing_tables text;
BEGIN
  SELECT string_agg(required.table_name, ', ' ORDER BY required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'orders', 'order_items', 'wastage', 'petty_cash', 'products',
    'warehouse_stock', 'branch_stock', 'franchise_branches', 'product_recipes',
    'day_end', 'purchases', 'purchase_items', 'petty_cash_expenses', 'other_expenses'
  ]) AS required(table_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = required.table_name
  );

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Dashboard realtime is missing tables: %', missing_tables;
  END IF;
END
$test$;
