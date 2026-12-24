-- The original recipes remain the cashier's stock-deduction links.
DO $$
BEGIN
  IF to_regclass('public.admin_product_recipes') IS NULL THEN
    LOCK TABLE public.product_recipes IN SHARE MODE;
    CREATE TABLE public.admin_product_recipes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      trigger_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
      raw_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
      qty_per_unit numeric NOT NULL DEFAULT 1 CHECK (qty_per_unit > 0),
      note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      branch_type text NOT NULL DEFAULT '*',
      CHECK (trigger_product_id <> raw_product_id),
      UNIQUE (branch_type, trigger_product_id, raw_product_id)
    );
    INSERT INTO public.admin_product_recipes (
      trigger_product_id, raw_product_id, qty_per_unit, note, created_at, branch_type
    )
    SELECT trigger_product_id, raw_product_id, qty_per_unit, note, created_at, branch_type
    FROM public.product_recipes;
  END IF;
END;
$$;

ALTER TABLE public.admin_product_recipes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_product_recipes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_product_recipes TO authenticated;

DROP POLICY IF EXISTS admin_product_recipes_read ON public.admin_product_recipes;
CREATE POLICY admin_product_recipes_read ON public.admin_product_recipes
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'admin'
    OR (
      public.current_cashier_role() = 'franchise_admin'
      AND branch_type IN ('*', public.current_cashier_branch())
    )
  );

CREATE OR REPLACE FUNCTION public.save_admin_product_recipe(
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
  v_role text := public.current_cashier_role();
  v_branch text := public.current_cashier_branch();
  v_ingredient jsonb;
  v_ingredient_id uuid;
  v_quantity numeric;
  v_product_is_raw boolean;
  v_product_branch text;
  v_ingredient_is_raw boolean;
  v_ingredient_branch text;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('admin', 'franchise_admin') THEN
    RAISE EXCEPTION 'Only admins and franchise admins can manage product recipes.';
  END IF;
  IF nullif(btrim(p_branch_type), '') IS NULL
     OR (p_branch_type <> '*' AND p_branch_type <> 'main'
         AND NOT EXISTS (
           SELECT 1 FROM public.franchise_branches WHERE branch_key = p_branch_type
         )) THEN
    RAISE EXCEPTION 'Choose a valid branch or all branches.';
  END IF;
  IF v_role = 'franchise_admin' AND p_branch_type IS DISTINCT FROM v_branch THEN
    RAISE EXCEPTION 'Franchise admins can only manage recipes for their own branch.';
  END IF;
  IF jsonb_typeof(p_ingredients) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_ingredients) > 200 THEN
    RAISE EXCEPTION 'Recipe ingredients must be provided as a list of up to 200 items.';
  END IF;

  SELECT coalesce(p.is_raw, false), coalesce(p.branch_type, 'main')
  INTO v_product_is_raw, v_product_branch
  FROM public.products AS p WHERE p.id = p_product_id;
  IF v_product_is_raw IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'The recipe product must be a sellable product.';
  END IF;
  IF v_role = 'franchise_admin' AND v_product_branch NOT IN ('main', v_branch) THEN
    RAISE EXCEPTION 'Franchise admins can only use products available to their branch.';
  END IF;

  FOR v_ingredient IN
    SELECT item FROM jsonb_array_elements(p_ingredients) AS ingredient_items(item)
  LOOP
    v_ingredient_id := nullif(v_ingredient->>'ingredient_id', '')::uuid;
    v_quantity := (v_ingredient->>'quantity')::numeric;
    IF v_ingredient_id IS NULL OR v_quantity IS NULL OR v_quantity <= 0
       OR v_quantity <> round(v_quantity, 3)
       OR v_ingredient_id = p_product_id OR v_ingredient_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Each ingredient must be unique and have a positive quantity (up to 3 decimals).';
    END IF;

    SELECT coalesce(p.is_raw, false), coalesce(p.branch_type, 'main')
    INTO v_ingredient_is_raw, v_ingredient_branch
    FROM public.products AS p WHERE p.id = v_ingredient_id;
    IF v_ingredient_is_raw IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Every recipe ingredient must be an existing raw material.';
    END IF;
    IF v_role = 'franchise_admin' AND v_ingredient_branch NOT IN ('main', v_branch) THEN
      RAISE EXCEPTION 'Franchise admins can only use ingredients available to their branch.';
    END IF;
    v_seen := array_append(v_seen, v_ingredient_id);
  END LOOP;

  DELETE FROM public.admin_product_recipes
  WHERE branch_type = p_branch_type AND trigger_product_id = p_product_id;
  INSERT INTO public.admin_product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  SELECT p_branch_type, p_product_id, (item->>'ingredient_id')::uuid, (item->>'quantity')::numeric
  FROM jsonb_array_elements(p_ingredients) AS ingredient_items(item);
END;
$$;

REVOKE ALL ON FUNCTION public.save_admin_product_recipe(text, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_admin_product_recipe(text, uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_recipe_usage()
RETURNS TABLE (
  branch_type text,
  product_id uuid,
  product_name text,
  ingredient_id uuid,
  ingredient_name text,
  ingredient_unit text,
  items_sold bigint,
  quantity_used numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role text := public.current_cashier_role();
  v_branch text := public.current_cashier_branch();
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('admin', 'franchise_admin')
     OR (v_role = 'franchise_admin' AND v_branch IS NULL) THEN
    RAISE EXCEPTION 'Only admins and franchise admins can view recipe usage.';
  END IF;

  RETURN QUERY
  SELECT coalesce(o.branch_type, 'main'), p.id, p.name, ingredient.id,
         ingredient.name, ingredient.unit, sum(oi.qty)::bigint,
         sum(oi.qty * r.qty_per_unit)
  FROM public.orders AS o
  JOIN public.order_items AS oi ON oi.order_id = o.id
  JOIN public.products AS p ON p.id = oi.product_id
  JOIN public.admin_product_recipes AS r
    ON r.trigger_product_id = oi.product_id
   AND r.branch_type = CASE WHEN EXISTS (
     SELECT 1 FROM public.admin_product_recipes AS branch_recipe
     WHERE branch_recipe.trigger_product_id = oi.product_id
       AND branch_recipe.branch_type = coalesce(o.branch_type, 'main')
   ) THEN coalesce(o.branch_type, 'main') ELSE '*' END
  JOIN public.products AS ingredient ON ingredient.id = r.raw_product_id
  WHERE o.status <> 'cancelled'
    AND (NOT o.pending_takeaway OR o.status = 'completed')
    AND (v_role = 'admin' OR coalesce(o.branch_type, 'main') = v_branch)
  GROUP BY coalesce(o.branch_type, 'main'), p.id, p.name, ingredient.id,
           ingredient.name, ingredient.unit
  ORDER BY coalesce(o.branch_type, 'main'), p.id, ingredient.id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_recipe_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_recipe_usage() TO authenticated;
