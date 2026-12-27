CREATE TABLE public.report_opening_balances (
  period_key text PRIMARY KEY CHECK (length(period_key) BETWEEN 1 AND 100),
  amount numeric(12, 2) NOT NULL CHECK (amount >= 0 AND amount <> 'NaN'::numeric),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.report_opening_balances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.report_opening_balances FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.report_opening_balances TO authenticated;

CREATE POLICY report_opening_balances_admin ON public.report_opening_balances
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'The supabase_realtime publication is missing.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime' AND puballtables)
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
         AND tablename = 'report_opening_balances'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.report_opening_balances;
  END IF;
END
$migration$;
