CREATE OR REPLACE FUNCTION public.set_day_number()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  next_num integer;
BEGIN
  IF NEW.day_number IS NULL THEN
    SELECT coalesce(max(day_number), 0) + 1
    INTO next_num
    FROM public.day_end
    WHERE branch_type = NEW.branch_type;
    NEW.day_number := next_num;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_royalty_due_on_day_end()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  rate numeric;
  amt numeric;
BEGIN
  IF NEW.branch_type = 'main' THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(f.royalty_rate, 5) INTO rate
  FROM public.franchise_branches f
  WHERE f.branch_key = NEW.branch_type
  LIMIT 1;

  IF rate IS NULL THEN
    rate := 5;
  END IF;

  amt := coalesce(NEW.total_sales, 0) * rate / 100;
  INSERT INTO public.royalty_dues (
    branch_type, day_end_id, day_date, total_sales,
    royalty_rate, royalty_amount, status
  )
  VALUES (
    NEW.branch_type, NEW.id, NEW.day_date, coalesce(NEW.total_sales, 0),
    rate, amt, 'pending'
  )
  ON CONFLICT (day_end_id) DO NOTHING;

  RETURN NEW;
END;
$$;
