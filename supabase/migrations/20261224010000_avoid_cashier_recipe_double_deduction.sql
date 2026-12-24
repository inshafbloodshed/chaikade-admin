CREATE OR REPLACE FUNCTION public.consume_product_recipe_on_sale()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text;
  v_pending_takeaway boolean;
  v_product_name text;
  v_ingredient record;
  v_quantity numeric;
  v_new_stock numeric;
  v_has_branch_recipe boolean;
BEGIN
  IF NEW.product_id IS NULL OR coalesce(NEW.qty, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(o.branch_type, 'main'), o.pending_takeaway
  INTO v_branch, v_pending_takeaway
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;
  IF v_branch IS NULL THEN
    RETURN NEW;
  END IF;

  -- The cashier app adjusts stock itself for normal orders and order edits.
  IF NOT v_pending_takeaway AND public.current_cashier_role() = 'cashier' THEN
    RETURN NEW;
  END IF;

  SELECT p.name INTO v_product_name
  FROM public.products AS p
  WHERE p.id = NEW.product_id;
  IF v_product_name IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.product_recipes
    WHERE branch_type = v_branch AND trigger_product_id = NEW.product_id
  ) INTO v_has_branch_recipe;

  FOR v_ingredient IN
    SELECT r.raw_product_id, r.qty_per_unit, p.name
    FROM public.product_recipes AS r
    JOIN public.products AS p ON p.id = r.raw_product_id
    WHERE r.trigger_product_id = NEW.product_id
      AND r.branch_type = CASE WHEN v_has_branch_recipe THEN v_branch ELSE '*' END
  LOOP
    v_quantity := v_ingredient.qty_per_unit * NEW.qty;

    INSERT INTO public.branch_stock (branch_type, product_id, qty)
    VALUES (v_branch, v_ingredient.raw_product_id, 0)
    ON CONFLICT (branch_type, product_id) DO NOTHING;

    UPDATE public.branch_stock
    SET qty = qty - v_quantity,
        updated_at = now()
    WHERE branch_type = v_branch
      AND product_id = v_ingredient.raw_product_id
    RETURNING qty INTO v_new_stock;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Unable to update raw-material stock for "%".', v_ingredient.name;
    END IF;

    INSERT INTO public.stock_updates (
      branch_type, product_id, product_name, prev_qty, new_qty, delta, reason
    )
    VALUES (
      v_branch,
      v_ingredient.raw_product_id,
      v_ingredient.name,
      v_new_stock + v_quantity,
      v_new_stock,
      -v_quantity,
      'Product recipe sale: ' || v_product_name
    );

    INSERT INTO public.stock_movements (
      product_id, product_name, from_location, to_location, qty, reason, reference
    )
    VALUES (
      v_ingredient.raw_product_id,
      v_ingredient.name,
      v_branch,
      'recipe',
      v_quantity,
      'Product recipe sale: ' || v_product_name,
      NEW.order_id::text
    );
  END LOOP;

  RETURN NEW;
END;
$$;
