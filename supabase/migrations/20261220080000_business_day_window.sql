ALTER TABLE public.day_end
  ALTER COLUMN day_date SET DEFAULT (
    ((now() AT TIME ZONE 'Asia/Colombo') - interval '15 hours')::date
  );

ALTER TABLE public.purchases
  ALTER COLUMN purchase_date SET DEFAULT (
    ((now() AT TIME ZONE 'Asia/Colombo') - interval '15 hours')::date
  );

ALTER TABLE public.royalty_payments
  ALTER COLUMN payment_date SET DEFAULT (
    ((now() AT TIME ZONE 'Asia/Colombo') - interval '15 hours')::date
  );

CREATE OR REPLACE FUNCTION public.assign_day_end_business_date()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.day_date :=
    (NEW.created_at AT TIME ZONE 'Asia/Colombo' - interval '15 hours')::date;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS day_end_assign_business_date ON public.day_end;
CREATE TRIGGER day_end_assign_business_date
  BEFORE INSERT ON public.day_end
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_day_end_business_date();
