-- Serialize the backfill with order creation and day-end submission.
LOCK TABLE public.orders, public.day_end IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.orders ADD COLUMN dinein_ticket_number bigint;

CREATE TABLE public.dinein_ticket_counters (
  branch_type text PRIMARY KEY,
  last_number bigint NOT NULL CHECK (last_number >= 0)
);

REVOKE ALL ON public.dinein_ticket_counters FROM PUBLIC, anon, authenticated;

WITH last_day_end AS (
  SELECT coalesce(branch_type, 'main') AS branch_type,
         max(coalesce(period_end, created_at)) AS cutoff
  FROM public.day_end
  GROUP BY coalesce(branch_type, 'main')
), numbered AS (
  SELECT o.id,
         row_number() OVER (
           PARTITION BY coalesce(o.branch_type, 'main')
           ORDER BY o.created_at, o.id
         ) AS ticket_number
  FROM public.orders o
  LEFT JOIN last_day_end d ON d.branch_type = coalesce(o.branch_type, 'main')
  WHERE o.order_type = 'dinein'
    AND (o.status = 'active' OR o.created_at > coalesce(d.cutoff, '-infinity'::timestamptz))
)
UPDATE public.orders o
SET dinein_ticket_number = numbered.ticket_number
FROM numbered
WHERE o.id = numbered.id;

INSERT INTO public.dinein_ticket_counters (branch_type, last_number)
SELECT coalesce(branch_type, 'main'), max(dinein_ticket_number)
FROM public.orders
WHERE dinein_ticket_number IS NOT NULL
GROUP BY coalesce(branch_type, 'main');

CREATE FUNCTION public.assign_dinein_ticket_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := coalesce(NEW.branch_type, 'main');
BEGIN
  IF NEW.order_type = 'dinein' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('day_end:' || v_branch, 0));
    INSERT INTO public.dinein_ticket_counters (branch_type, last_number)
    VALUES (v_branch, 1)
    ON CONFLICT (branch_type) DO UPDATE
      SET last_number = public.dinein_ticket_counters.last_number + 1
    RETURNING last_number INTO NEW.dinein_ticket_number;
  ELSE
    NEW.dinein_ticket_number := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_assign_dinein_ticket_number
BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.assign_dinein_ticket_number();

CREATE FUNCTION public.protect_dinein_ticket_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.dinein_ticket_number IS DISTINCT FROM OLD.dinein_ticket_number
     OR (OLD.dinein_ticket_number IS NOT NULL AND (
       NEW.order_type IS DISTINCT FROM OLD.order_type
       OR coalesce(NEW.branch_type, 'main') IS DISTINCT FROM coalesce(OLD.branch_type, 'main')
     )) THEN
    RAISE EXCEPTION 'A dine-in ticket number cannot be changed.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_protect_dinein_ticket_number
BEFORE UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.protect_dinein_ticket_number();

CREATE FUNCTION public.reset_dinein_ticket_counter()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := coalesce(NEW.branch_type, 'main');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('day_end:' || v_branch, 0));
  INSERT INTO public.dinein_ticket_counters (branch_type, last_number)
  VALUES (v_branch, 0)
  ON CONFLICT (branch_type) DO UPDATE SET last_number = 0;
  RETURN NEW;
END;
$$;

CREATE TRIGGER day_end_reset_dinein_ticket_counter
AFTER INSERT ON public.day_end
FOR EACH ROW EXECUTE FUNCTION public.reset_dinein_ticket_counter();
