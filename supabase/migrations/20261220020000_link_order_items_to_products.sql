CREATE OR REPLACE FUNCTION public.link_order_item_product_by_name()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text;
  v_candidate_count bigint;
  v_product_id uuid;
BEGIN
  IF NEW.product_id IS NOT NULL OR nullif(btrim(NEW.product_name), '') IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(o.branch_type, 'main')
  INTO v_branch
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;

  IF v_branch IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT count(*), (array_agg(p.id ORDER BY p.id))[1]
  INTO v_candidate_count, v_product_id
  FROM public.products AS p
  WHERE lower(btrim(p.name)) = lower(btrim(NEW.product_name))
    AND NOT coalesce(p.is_raw, false)
    AND coalesce(p.branch_type, 'main') = v_branch;

  IF v_candidate_count = 0 THEN
    SELECT count(*), (array_agg(p.id ORDER BY p.id))[1]
    INTO v_candidate_count, v_product_id
    FROM public.products AS p
    WHERE lower(btrim(p.name)) = lower(btrim(NEW.product_name))
      AND NOT coalesce(p.is_raw, false);
  END IF;

  IF v_candidate_count = 1 THEN
    NEW.product_id := v_product_id;
  ELSIF v_candidate_count > 1 AND EXISTS (
    SELECT 1
    FROM public.products AS p
    JOIN public.product_recipes AS r ON r.trigger_product_id = p.id
    WHERE lower(btrim(p.name)) = lower(btrim(NEW.product_name))
      AND NOT coalesce(p.is_raw, false)
      AND r.branch_type IN ('*', v_branch)
  ) THEN
    RAISE EXCEPTION
      'Order item "%" matches multiple sellable products with recipes; include product_id to deduct raw materials safely.',
      NEW.product_name;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_items_link_product_by_name ON public.order_items;
CREATE TRIGGER order_items_link_product_by_name
  BEFORE INSERT ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.link_order_item_product_by_name();
