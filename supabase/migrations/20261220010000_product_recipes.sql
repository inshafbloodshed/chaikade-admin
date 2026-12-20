ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'pcs';

UPDATE public.products AS product
SET unit = purchase_item.unit
FROM (
  SELECT DISTINCT ON (item.product_id) item.product_id, item.unit
  FROM public.purchase_items AS item
  JOIN public.purchases AS purchase ON purchase.id = item.purchase_id
  JOIN public.products AS purchased_product
    ON purchased_product.id = item.product_id
   AND coalesce(purchased_product.branch_type, 'main') = coalesce(purchase.branch_type, 'main')
  WHERE item.category = 'Raw Materials'
    AND item.product_id IS NOT NULL
    AND item.unit IN ('pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml')
  ORDER BY item.product_id, purchase.purchase_date DESC
) AS purchase_item
WHERE product.id = purchase_item.product_id
  AND coalesce(product.is_raw, false);

ALTER TABLE public.products
  ADD CONSTRAINT products_unit_check
  CHECK (unit IN ('pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml'));

CREATE OR REPLACE FUNCTION public.sync_raw_material_unit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.category = 'Raw Materials' AND NEW.product_id IS NOT NULL
     AND NEW.unit IN ('pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml') THEN
    UPDATE public.products AS product
    SET unit = NEW.unit
    WHERE product.id = NEW.product_id
      AND coalesce(product.is_raw, false)
      AND EXISTS (
        SELECT 1 FROM public.purchases AS purchase
        WHERE purchase.id = NEW.purchase_id
          AND coalesce(purchase.branch_type, 'main') = coalesce(product.branch_type, 'main')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.branch_stock
        WHERE product_id = NEW.product_id AND qty <> 0
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.warehouse_stock
        WHERE product_id = NEW.product_id AND qty <> 0
      );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS purchase_items_sync_raw_material_unit ON public.purchase_items;
CREATE TRIGGER purchase_items_sync_raw_material_unit
  AFTER INSERT ON public.purchase_items
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_raw_material_unit();

CREATE TABLE IF NOT EXISTS public.product_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  raw_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  qty_per_unit numeric NOT NULL DEFAULT 1 CHECK (qty_per_unit > 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  branch_type text NOT NULL DEFAULT '*',
  CHECK (trigger_product_id <> raw_product_id)
);

ALTER TABLE public.product_recipes
  ADD COLUMN IF NOT EXISTS branch_type text NOT NULL DEFAULT '*';

ALTER TABLE public.product_recipes
  DROP CONSTRAINT IF EXISTS product_recipes_trigger_product_id_raw_product_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS product_recipes_scope_product_material_key
  ON public.product_recipes (branch_type, trigger_product_id, raw_product_id);

DROP POLICY IF EXISTS "anon all product_recipes" ON public.product_recipes;
DROP POLICY IF EXISTS product_recipes_admin_all ON public.product_recipes;
DROP POLICY IF EXISTS product_recipes_franchise_read ON public.product_recipes;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.product_recipes FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_recipes TO authenticated;

CREATE POLICY product_recipes_admin_all ON public.product_recipes
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');

CREATE POLICY product_recipes_franchise_read ON public.product_recipes
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type IN ('*', public.current_cashier_branch())
  );

CREATE OR REPLACE FUNCTION public.save_product_recipe(
  p_branch_type text,
  p_product_id uuid,
  p_ingredients jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ingredient jsonb;
  v_ingredient_id uuid;
  v_quantity numeric;
  v_product_is_raw boolean;
  v_ingredient_is_raw boolean;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF public.current_cashier_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only an admin can manage product recipes.';
  END IF;

  IF nullif(btrim(p_branch_type), '') IS NULL
     OR (p_branch_type <> '*' AND p_branch_type <> 'main'
         AND NOT EXISTS (
           SELECT 1 FROM public.franchise_branches
           WHERE branch_key = p_branch_type
         )) THEN
    RAISE EXCEPTION 'Choose a valid branch or all branches.';
  END IF;

  IF jsonb_typeof(p_ingredients) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_ingredients) > 200 THEN
    RAISE EXCEPTION 'Recipe ingredients must be provided as a list of up to 200 items.';
  END IF;

  SELECT coalesce(p.is_raw, false)
  INTO v_product_is_raw
  FROM public.products AS p
  WHERE p.id = p_product_id;
  IF v_product_is_raw IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'The recipe product must be a sellable product.';
  END IF;

  FOR v_ingredient IN
    SELECT item FROM jsonb_array_elements(p_ingredients) AS ingredient_items(item)
  LOOP
    v_ingredient_id := nullif(v_ingredient->>'ingredient_id', '')::uuid;
    v_quantity := (v_ingredient->>'quantity')::numeric;
    IF v_ingredient_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0
       OR v_quantity <> round(v_quantity, 3)
       OR v_ingredient_id = p_product_id
       OR v_ingredient_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Each ingredient must be unique and have a positive quantity (up to 3 decimals).';
    END IF;

    SELECT coalesce(p.is_raw, false)
    INTO v_ingredient_is_raw
    FROM public.products AS p
    WHERE p.id = v_ingredient_id;
    IF v_ingredient_is_raw IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Every recipe ingredient must be an existing raw material.';
    END IF;
    v_seen := array_append(v_seen, v_ingredient_id);
  END LOOP;

  DELETE FROM public.product_recipes
  WHERE branch_type = p_branch_type
    AND trigger_product_id = p_product_id;

  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  SELECT p_branch_type, p_product_id,
         (item->>'ingredient_id')::uuid,
         (item->>'quantity')::numeric
  FROM jsonb_array_elements(p_ingredients) AS ingredient_items(item);
END;
$$;

REVOKE ALL ON FUNCTION public.save_product_recipe(text, uuid, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_product_recipe(text, uuid, jsonb)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.consume_product_recipe_on_sale()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text;
  v_product_name text;
  v_ingredient record;
  v_quantity numeric;
  v_new_stock numeric;
  v_has_branch_recipe boolean;
BEGIN
  IF NEW.product_id IS NULL OR coalesce(NEW.qty, 0) <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(o.branch_type, 'main')
  INTO v_branch
  FROM public.orders AS o
  WHERE o.id = NEW.order_id;
  IF v_branch IS NULL THEN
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
    VALUES (v_branch, v_ingredient.raw_product_id, -v_quantity)
    ON CONFLICT (branch_type, product_id)
    DO UPDATE SET
      qty = public.branch_stock.qty - v_quantity,
      updated_at = now()
    RETURNING qty INTO v_new_stock;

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

DROP TRIGGER IF EXISTS order_items_consume_product_recipe ON public.order_items;
CREATE TRIGGER order_items_consume_product_recipe
  AFTER INSERT ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.consume_product_recipe_on_sale();
