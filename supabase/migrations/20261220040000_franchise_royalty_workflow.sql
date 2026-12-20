CREATE TABLE IF NOT EXISTS public.franchise_royalty_schedules (
  branch_type text PRIMARY KEY
    REFERENCES public.franchise_branches(branch_key) ON DELETE CASCADE,
  frequency text NOT NULL DEFAULT 'monthly'
    CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

INSERT INTO public.franchise_royalty_schedules (branch_type)
SELECT branch_key
FROM public.franchise_branches
ON CONFLICT (branch_type) DO NOTHING;

CREATE OR REPLACE FUNCTION public.create_franchise_royalty_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.franchise_royalty_schedules (branch_type)
  VALUES (NEW.branch_key)
  ON CONFLICT (branch_type) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS franchise_branches_create_royalty_schedule
  ON public.franchise_branches;
CREATE TRIGGER franchise_branches_create_royalty_schedule
  AFTER INSERT ON public.franchise_branches
  FOR EACH ROW
  EXECUTE FUNCTION public.create_franchise_royalty_schedule();

ALTER TABLE public.franchise_royalty_schedules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.franchise_royalty_schedules FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.franchise_royalty_schedules TO authenticated;

DROP POLICY IF EXISTS franchise_royalty_schedules_admin_all
  ON public.franchise_royalty_schedules;
DROP POLICY IF EXISTS franchise_royalty_schedules_franchise_read
  ON public.franchise_royalty_schedules;
CREATE POLICY franchise_royalty_schedules_admin_all
  ON public.franchise_royalty_schedules
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY franchise_royalty_schedules_franchise_read
  ON public.franchise_royalty_schedules
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

ALTER TABLE public.royalty_payments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS submitted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_note text;

ALTER TABLE public.royalty_payments
  DROP CONSTRAINT IF EXISTS royalty_payments_status_check;
ALTER TABLE public.royalty_payments
  ADD CONSTRAINT royalty_payments_status_check
  CHECK (status IN ('pending', 'approved', 'rejected'));

CREATE UNIQUE INDEX IF NOT EXISTS royalty_payments_one_pending_period
  ON public.royalty_payments (branch_type, period_from, period_to)
  WHERE status = 'pending';

DROP POLICY IF EXISTS royalty_payments_franchise_submit
  ON public.royalty_payments;
CREATE POLICY royalty_payments_franchise_submit
  ON public.royalty_payments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
    AND status = 'pending'
    AND submitted_by = auth.uid()
    AND amount > 0
    AND period_from IS NOT NULL
    AND period_to >= period_from
  );

CREATE OR REPLACE FUNCTION public.review_franchise_royalty_payment(
  p_payment_id uuid,
  p_decision text,
  p_review_note text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payment public.royalty_payments%ROWTYPE;
  v_due numeric;
BEGIN
  IF public.current_cashier_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only an admin can review franchise royalty payments.';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Choose approve or reject.';
  END IF;

  SELECT *
  INTO v_payment
  FROM public.royalty_payments
  WHERE id = p_payment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Royalty payment request not found.';
  END IF;
  IF v_payment.status <> 'pending' THEN
    RAISE EXCEPTION 'This royalty payment request has already been reviewed.';
  END IF;
  IF v_payment.amount <= 0
     OR v_payment.period_from IS NULL
     OR v_payment.period_to IS NULL
     OR v_payment.period_to < v_payment.period_from THEN
    RAISE EXCEPTION 'The payment request has an invalid amount or date range.';
  END IF;

  IF p_decision = 'approve' THEN
    SELECT coalesce(sum(royalty_amount), 0)
    INTO v_due
    FROM public.royalty_dues
    WHERE branch_type = v_payment.branch_type
      AND day_date >= v_payment.period_from
      AND day_date <= v_payment.period_to
      AND status = 'pending';

    IF round(v_due, 2) <> round(v_payment.amount, 2) THEN
      RAISE EXCEPTION
        'The pending dues changed since submission. Reject this request and ask the franchise to submit the updated amount.';
    END IF;

    UPDATE public.royalty_dues
    SET status = 'paid',
        paid_at = now()
    WHERE branch_type = v_payment.branch_type
      AND day_date >= v_payment.period_from
      AND day_date <= v_payment.period_to
      AND status = 'pending';

    UPDATE public.royalty_payments
    SET status = 'approved',
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = nullif(btrim(p_review_note), '')
    WHERE id = p_payment_id;
  ELSE
    UPDATE public.royalty_payments
    SET status = 'rejected',
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = nullif(btrim(p_review_note), '')
    WHERE id = p_payment_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.review_franchise_royalty_payment(uuid, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_franchise_royalty_payment(uuid, text, text)
  TO authenticated;
