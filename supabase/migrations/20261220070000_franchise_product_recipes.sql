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
           SELECT 1 FROM public.franchise_branches
           WHERE branch_key = p_branch_type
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
  FROM public.products AS p
  WHERE p.id = p_product_id;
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
       OR v_ingredient_id = p_product_id
       OR v_ingredient_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Each ingredient must be unique and have a positive quantity (up to 3 decimals).';
    END IF;

    SELECT coalesce(p.is_raw, false), coalesce(p.branch_type, 'main')
    INTO v_ingredient_is_raw, v_ingredient_branch
    FROM public.products AS p
    WHERE p.id = v_ingredient_id;
    IF v_ingredient_is_raw IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Every recipe ingredient must be an existing raw material.';
    END IF;
    IF v_role = 'franchise_admin' AND v_ingredient_branch NOT IN ('main', v_branch) THEN
      RAISE EXCEPTION 'Franchise admins can only use ingredients available to their branch.';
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
