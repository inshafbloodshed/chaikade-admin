BEGIN;

LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.orders WHERE order_type = 'dinein' AND status = 'active') THEN
    RAISE EXCEPTION 'Complete all active dine-in orders before enabling combined stock recipes.';
  END IF;
END;
$$;

CREATE FUNCTION public.stock_recipe_rows(p_branch text)
RETURNS TABLE (
  branch_type text,
  trigger_product_id uuid,
  raw_product_id uuid,
  qty_per_unit numeric,
  source text,
  conflict boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH rules AS (
    SELECT r.trigger_product_id, r.raw_product_id, r.qty_per_unit, 'cashier'::text AS source
    FROM public.product_recipes r
    WHERE r.branch_type = CASE WHEN EXISTS (
      SELECT 1 FROM public.product_recipes b
      WHERE b.trigger_product_id = r.trigger_product_id AND b.branch_type = p_branch
    ) THEN p_branch ELSE '*' END
    UNION ALL
    SELECT r.trigger_product_id, r.raw_product_id, r.qty_per_unit, 'admin'::text AS source
    FROM public.admin_product_recipes r
    WHERE r.branch_type = CASE WHEN EXISTS (
      SELECT 1 FROM public.admin_product_recipes b
      WHERE b.trigger_product_id = r.trigger_product_id AND b.branch_type = p_branch
    ) THEN p_branch ELSE '*' END
  )
  SELECT p_branch, rules.trigger_product_id, rules.raw_product_id, rules.qty_per_unit, rules.source,
    count(*) OVER (PARTITION BY rules.trigger_product_id, rules.raw_product_id) > 1
  FROM rules;
$$;

REVOKE ALL ON FUNCTION public.stock_recipe_rows(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_stock_recipes(p_branch text)
RETURNS TABLE (
  branch_type text,
  trigger_product_id uuid,
  raw_product_id uuid,
  qty_per_unit numeric,
  source text,
  conflict boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role text := public.current_cashier_role();
BEGIN
  IF auth.uid() IS NULL OR v_role IS NULL OR v_role NOT IN ('admin', 'franchise_admin', 'cashier')
     OR nullif(btrim(p_branch), '') IS NULL OR p_branch = '*'
     OR (v_role <> 'admin' AND p_branch IS DISTINCT FROM public.current_cashier_branch()) THEN
    RAISE EXCEPTION 'You cannot view stock recipes for this branch.';
  END IF;
  RETURN QUERY SELECT * FROM public.stock_recipe_rows(p_branch);
END;
$$;

REVOKE ALL ON FUNCTION public.get_stock_recipes(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_stock_recipes(text) TO authenticated;

CREATE FUNCTION public.prevent_duplicate_stock_recipe()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_product uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.trigger_product_id ELSE NEW.trigger_product_id END;
  v_material uuid;
  v_scope text;
  v_name text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || v_product::text, 0));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  v_material := NEW.raw_product_id;
  v_scope := NEW.branch_type;
  IF (TG_TABLE_NAME = 'admin_product_recipes' AND EXISTS (
      SELECT 1 FROM public.product_recipes r
      WHERE r.trigger_product_id = v_product AND r.raw_product_id = v_material
        AND (r.branch_type = v_scope OR r.branch_type = '*' OR v_scope = '*')
    )) OR (TG_TABLE_NAME = 'product_recipes' AND EXISTS (
      SELECT 1 FROM public.admin_product_recipes r
      WHERE r.trigger_product_id = v_product AND r.raw_product_id = v_material
        AND (r.branch_type = v_scope OR r.branch_type = '*' OR v_scope = '*')
    )) THEN
    SELECT name INTO v_name FROM public.products WHERE id = v_material;
    RAISE EXCEPTION 'Raw material "%" is already linked to this product in the other recipe list. Remove the duplicate before saving.',
      coalesce(v_name, 'Unknown material');
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prevent_duplicate_admin_stock_recipe
BEFORE INSERT OR UPDATE OR DELETE ON public.admin_product_recipes
FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_stock_recipe();
CREATE TRIGGER prevent_duplicate_cashier_stock_recipe
BEFORE INSERT OR UPDATE OR DELETE ON public.product_recipes
FOR EACH ROW EXECUTE FUNCTION public.prevent_duplicate_stock_recipe();

CREATE FUNCTION public.save_cashier_stock_links(p_product_id uuid, p_ingredients jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := public.current_cashier_branch();
  v_item jsonb;
  v_id uuid;
  v_qty numeric;
  v_seen uuid[] := ARRAY[]::uuid[];
BEGIN
  IF auth.uid() IS NULL OR public.current_cashier_role() IS DISTINCT FROM 'cashier' OR v_branch IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;
  IF jsonb_typeof(p_ingredients) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ingredients) > 200 THEN
    RAISE EXCEPTION 'Recipe ingredients must be a list of up to 200 materials.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.products p WHERE p.id = p_product_id AND NOT coalesce(p.is_raw, false)
      AND coalesce(p.branch_type, 'main') IN ('main', v_branch)
  ) THEN
    RAISE EXCEPTION 'The product is not available to your branch.';
  END IF;
  IF jsonb_array_length(p_ingredients) = 0 AND EXISTS (
    SELECT 1 FROM public.product_recipes r WHERE r.branch_type = '*' AND r.trigger_product_id = p_product_id
  ) THEN
    RAISE EXCEPTION 'This product has an all-branches cashier recipe. Ask an admin to remove it.';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_ingredients) LOOP
    v_id := (v_item->>'raw_product_id')::uuid;
    v_qty := (v_item->>'qty_per_unit')::numeric;
    IF v_id IS NULL OR v_id = ANY(v_seen) OR v_qty IS NULL
       OR v_qty::text IN ('NaN', 'Infinity', '-Infinity') OR v_qty <= 0
       OR v_qty <> round(v_qty, 3) OR NOT EXISTS (
         SELECT 1 FROM public.products p WHERE p.id = v_id AND p.is_raw IS TRUE
           AND coalesce(p.branch_type, 'main') IN ('main', v_branch)
       ) THEN
      RAISE EXCEPTION 'Each material must be unique, available to your branch and have a positive quantity with at most three decimals.';
    END IF;
    v_seen := array_append(v_seen, v_id);
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || p_product_id::text, 0));
  DELETE FROM public.product_recipes WHERE branch_type = v_branch AND trigger_product_id = p_product_id;
  INSERT INTO public.product_recipes (branch_type, trigger_product_id, raw_product_id, qty_per_unit)
  SELECT v_branch, p_product_id, (item->>'raw_product_id')::uuid, (item->>'qty_per_unit')::numeric
  FROM jsonb_array_elements(p_ingredients) AS rows(item);
END;
$$;

REVOKE ALL ON FUNCTION public.save_cashier_stock_links(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_cashier_stock_links(uuid, jsonb) TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.product_recipes FROM authenticated;

CREATE OR REPLACE FUNCTION public.save_cashier_order(
  p_request_id uuid,
  p_order_id uuid,
  p_expected_updated_at timestamptz,
  p_order_type text,
  p_table_number integer,
  p_payment_method text,
  p_discount numeric,
  p_complete boolean,
  p_items jsonb
)
RETURNS SETOF public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := public.current_cashier_branch();
  v_item jsonb;
  v_product public.products%ROWTYPE;
  v_product_id uuid;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_qty integer;
  v_price numeric;
  v_subtotal numeric := 0;
  v_order public.orders%ROWTYPE;
  v_required jsonb;
  v_previous jsonb;
  v_stock_id uuid;
  v_stock numeric;
  v_old numeric;
  v_new numeric;
  v_delta numeric;
  v_name text;
  v_request public.cashier_order_requests%ROWTYPE;
  v_payload jsonb;
BEGIN
  IF auth.uid() IS NULL OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('day_end:' || v_branch, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier_order_request:' || p_request_id::text, 0));
  v_payload := jsonb_build_object(
    'order_id', p_order_id, 'expected_updated_at', p_expected_updated_at,
    'order_type', p_order_type, 'table_number', p_table_number,
    'payment_method', p_payment_method, 'discount', p_discount, 'complete', p_complete, 'items', p_items
  );
  SELECT * INTO v_request FROM public.cashier_order_requests WHERE request_id = p_request_id;
  IF FOUND THEN
    IF v_request.cashier_id IS DISTINCT FROM auth.uid() OR v_request.branch_type IS DISTINCT FROM v_branch
       OR v_request.request_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'This order request was already used with different details.';
    END IF;
    SELECT * INTO STRICT v_order FROM public.orders WHERE id = v_request.order_id;
    RETURN NEXT v_order;
    RETURN;
  END IF;
  IF p_order_type NOT IN ('takeaway', 'dinein') OR p_order_type IS NULL
     OR (p_order_type = 'dinein' AND (p_table_number IS NULL OR p_table_number < 1))
     OR (p_order_type = 'takeaway' AND p_table_number IS NOT NULL)
     OR (p_payment_method IS NOT NULL AND p_payment_method NOT IN ('Cash', 'Card', 'Online'))
     OR (p_order_type = 'takeaway' AND p_payment_method IS NULL)
     OR p_complete IS NULL OR (p_complete AND (p_order_id IS NULL OR p_payment_method IS NULL))
     OR p_discount IS NULL OR p_discount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_discount < 0 OR p_discount > 100 THEN
    RAISE EXCEPTION 'Invalid order details.';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) > 200
     OR (p_order_id IS NULL AND jsonb_array_length(p_items) = 0) THEN
    RAISE EXCEPTION 'Add between 1 and 200 items to a new order.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    v_price := (v_item->>'price')::numeric;
    IF v_product_id IS NULL OR v_product_id = ANY(v_seen)
       OR v_qty IS NULL OR v_qty <= 0
       OR v_price IS NULL OR v_price::text IN ('NaN', 'Infinity', '-Infinity') OR v_price < 0 THEN
      RAISE EXCEPTION 'Each item must have a unique product, positive quantity and valid price.';
    END IF;
    SELECT * INTO v_product FROM public.products
    WHERE id = v_product_id AND NOT coalesce(is_raw, false);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A selected product is no longer available to this branch.';
    END IF;
    v_seen := array_append(v_seen, v_product_id);
    v_subtotal := v_subtotal + v_qty * v_price;
  END LOOP;

  IF p_order_id IS NOT NULL THEN
    SELECT * INTO v_order FROM public.orders
    WHERE id = p_order_id AND coalesce(branch_type, 'main') = v_branch
      AND order_type = 'dinein' AND status = 'active' AND NOT pending_takeaway
    FOR UPDATE;
    IF NOT FOUND OR p_order_type <> 'dinein' THEN
      RAISE EXCEPTION 'This active dine-in order is no longer available.';
    END IF;
    IF p_expected_updated_at IS NULL OR v_order.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'This order changed on another device. Reload it before saving.';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.cashier_order_reservations
      WHERE order_id = p_order_id AND branch_type = v_branch
    ) THEN
      RAISE EXCEPTION 'This order was created before atomic stock tracking. Complete it using the previous cashier version before updating.';
    END IF;
  END IF;

  FOR v_product_id IN SELECT unnest(v_seen) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || v_product_id::text, 0));
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.stock_recipe_rows(v_branch) r
    WHERE r.trigger_product_id = ANY(v_seen) AND r.conflict
  ) THEN
    RAISE EXCEPTION 'A material is linked in both admin and cashier recipes. Remove the duplicate before selling.';
  END IF;

  WITH items AS (
    SELECT (value->>'product_id')::uuid AS product_id, (value->>'qty')::integer AS qty
    FROM jsonb_array_elements(p_items)
  ), effective AS (
    SELECT i.product_id, i.qty, r.raw_product_id, r.qty_per_unit
    FROM items i JOIN public.stock_recipe_rows(v_branch) r ON r.trigger_product_id = i.product_id
  ), requirements AS (
    SELECT raw_product_id AS product_id, qty * qty_per_unit AS quantity FROM effective
    UNION ALL
    SELECT i.product_id, i.qty::numeric FROM items i
    WHERE NOT EXISTS (SELECT 1 FROM effective e WHERE e.product_id = i.product_id)
  ), totals AS (
    SELECT product_id, sum(quantity) AS quantity FROM requirements GROUP BY product_id
  )
  SELECT coalesce(jsonb_object_agg(product_id::text, quantity), '{}'::jsonb)
  INTO v_required FROM totals;

  SELECT coalesce(jsonb_object_agg(product_id::text, quantity), '{}'::jsonb)
  INTO v_previous FROM public.cashier_order_reservation_items WHERE order_id = p_order_id;

  FOR v_stock_id IN
    SELECT key::uuid FROM (
      SELECT jsonb_object_keys(v_required) AS key
      UNION SELECT jsonb_object_keys(v_previous) AS key
    ) ids ORDER BY key::uuid
  LOOP
    INSERT INTO public.branch_stock (branch_type, product_id, qty)
    VALUES (v_branch, v_stock_id, 0) ON CONFLICT (branch_type, product_id) DO NOTHING;
    SELECT qty INTO STRICT v_stock FROM public.branch_stock
    WHERE branch_type = v_branch AND product_id = v_stock_id FOR UPDATE;
    v_old := coalesce((v_previous->>v_stock_id::text)::numeric, 0);
    v_new := coalesce((v_required->>v_stock_id::text)::numeric, 0);
    IF v_stock::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_new::text IN ('NaN', 'Infinity', '-Infinity') OR v_new < 0 THEN
      RAISE EXCEPTION 'Invalid stock or recipe quantity. Check the product configuration.';
    END IF;
    IF v_stock + v_old < v_new THEN
      SELECT name INTO v_name FROM public.products WHERE id = v_stock_id;
      RAISE EXCEPTION 'Not enough % in stock. Required %, available %.',
        v_name, v_new, v_stock + v_old;
    END IF;
  END LOOP;

  PERFORM set_config('app.atomic_cashier_order', 'on', true);
  IF p_order_id IS NULL THEN
    INSERT INTO public.orders (
      order_type, table_number, status, subtotal, discount, total,
      payment_method, cashier_id, branch_type, pending_takeaway
    ) VALUES (
      p_order_type, p_table_number, CASE WHEN p_order_type = 'dinein' THEN 'active' ELSE 'completed' END,
      v_subtotal, p_discount, v_subtotal * (1 - p_discount / 100),
      p_payment_method, auth.uid(), v_branch, false
    ) RETURNING * INTO v_order;
    INSERT INTO public.cashier_order_reservations (order_id, branch_type) VALUES (v_order.id, v_branch);
  ELSE
    UPDATE public.orders SET table_number = p_table_number, subtotal = v_subtotal,
      discount = p_discount, total = v_subtotal * (1 - p_discount / 100),
      payment_method = p_payment_method, status = CASE WHEN p_complete THEN 'completed' ELSE 'active' END,
      updated_at = clock_timestamp()
    WHERE id = p_order_id RETURNING * INTO v_order;
    DELETE FROM public.order_items WHERE order_id = p_order_id;
    DELETE FROM public.cashier_order_reservation_items WHERE order_id = p_order_id;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO STRICT v_product FROM public.products WHERE id = (v_item->>'product_id')::uuid;
    INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
    VALUES (v_order.id, v_product.id, v_product.name, (v_item->>'price')::numeric, (v_item->>'qty')::integer);
  END LOOP;

  FOR v_stock_id IN
    SELECT key::uuid FROM (
      SELECT jsonb_object_keys(v_required) AS key
      UNION SELECT jsonb_object_keys(v_previous) AS key
    ) ids ORDER BY key::uuid
  LOOP
    v_old := coalesce((v_previous->>v_stock_id::text)::numeric, 0);
    v_new := coalesce((v_required->>v_stock_id::text)::numeric, 0);
    v_delta := v_old - v_new;
    IF v_delta <> 0 THEN
      UPDATE public.branch_stock SET qty = qty + v_delta, updated_at = now()
      WHERE branch_type = v_branch AND product_id = v_stock_id RETURNING qty INTO STRICT v_stock;
      SELECT name INTO STRICT v_name FROM public.products WHERE id = v_stock_id;
      INSERT INTO public.stock_updates (branch_type, product_id, product_name, prev_qty, new_qty, delta, reason)
      VALUES (v_branch, v_stock_id, v_name, v_stock - v_delta, v_stock, v_delta, 'Cashier order stock');
      INSERT INTO public.stock_movements (product_id, product_name, from_location, to_location, qty, reason, reference)
      VALUES (v_stock_id, v_name, CASE WHEN v_delta < 0 THEN v_branch ELSE 'sale' END,
        CASE WHEN v_delta < 0 THEN 'sale' ELSE v_branch END,
        abs(v_delta), 'Cashier order stock', v_order.id::text);
    END IF;
    IF v_new > 0 THEN
      INSERT INTO public.cashier_order_reservation_items (order_id, product_id, quantity)
      VALUES (v_order.id, v_stock_id, v_new);
    END IF;
  END LOOP;

  INSERT INTO public.cashier_order_requests (request_id, cashier_id, branch_type, request_payload, order_id)
  VALUES (p_request_id, auth.uid(), v_branch, v_payload, v_order.id);
  RETURN NEXT v_order;
END;
$$;

CREATE OR REPLACE FUNCTION public.place_pending_takeaway(
  p_items jsonb,
  p_discount numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := public.current_cashier_branch();
  v_item jsonb;
  v_product public.products%ROWTYPE;
  v_product_id uuid;
  v_qty integer;
  v_price numeric;
  v_subtotal numeric := 0;
  v_order_id uuid;
  v_requirement record;
  v_available numeric;
  v_new_qty numeric;
BEGIN
  IF auth.uid() IS NULL OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Add between 1 and 200 items.';
  END IF;
  IF p_discount IS NULL OR p_discount < 0 OR p_discount > 100 THEN
    RAISE EXCEPTION 'Enter a discount between 0 and 100 percent.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    v_price := (v_item->>'price')::numeric;
    IF v_product_id IS NULL OR v_qty IS NULL OR v_qty <= 0
       OR v_price IS NULL OR v_price < 0 THEN
      RAISE EXCEPTION 'Every item must have a valid product, quantity and price.';
    END IF;
    SELECT * INTO v_product FROM public.products WHERE id = v_product_id;
    IF NOT FOUND OR coalesce(v_product.is_raw, false) THEN
      RAISE EXCEPTION 'A selected product is no longer available.';
    END IF;
    IF v_price IS DISTINCT FROM v_product.price THEN
      RAISE EXCEPTION 'The price of "%" has changed. Refresh POS data.', v_product.name;
    END IF;
    v_subtotal := v_subtotal + v_qty * v_price;
  END LOOP;

  FOR v_product_id IN
    SELECT DISTINCT (value->>'product_id')::uuid FROM jsonb_array_elements(p_items) ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || v_product_id::text, 0));
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.stock_recipe_rows(v_branch) r
    WHERE r.conflict AND r.trigger_product_id IN (
      SELECT (value->>'product_id')::uuid FROM jsonb_array_elements(p_items)
    )
  ) THEN
    RAISE EXCEPTION 'A material is linked in both admin and cashier recipes. Remove the duplicate before selling.';
  END IF;

  -- Lock every shared stock row in a stable order before inserting any items.
  FOR v_requirement IN
    WITH items AS (
      SELECT (value->>'product_id')::uuid AS product_id, (value->>'qty')::integer AS qty
      FROM jsonb_array_elements(p_items)
    ),
    effective_recipes AS (
      SELECT i.product_id, i.qty, r.raw_product_id, r.qty_per_unit
      FROM items AS i
      JOIN public.stock_recipe_rows(v_branch) AS r ON r.trigger_product_id = i.product_id
    ),
    requirements AS (
      SELECT raw_product_id AS product_id, qty * qty_per_unit AS qty
      FROM effective_recipes
      UNION ALL
      SELECT i.product_id, i.qty::numeric
      FROM items AS i
      WHERE NOT EXISTS (SELECT 1 FROM effective_recipes AS r WHERE r.product_id = i.product_id)
    )
    SELECT req.product_id, p.name, sum(req.qty) AS qty
    FROM requirements AS req
    JOIN public.products AS p ON p.id = req.product_id
    GROUP BY req.product_id, p.name
    ORDER BY req.product_id
  LOOP
    SELECT qty INTO v_available FROM public.branch_stock
    WHERE branch_type = v_branch AND product_id = v_requirement.product_id
    FOR UPDATE;
    IF NOT FOUND OR coalesce(v_available, 0) < v_requirement.qty THEN
      RAISE EXCEPTION 'Not enough % in stock. Required %, available %.',
        v_requirement.name, v_requirement.qty, coalesce(v_available, 0);
    END IF;
  END LOOP;

  INSERT INTO public.orders (
    order_type, table_number, status, subtotal, discount, total,
    payment_method, cashier_id, branch_type, pending_takeaway
  ) VALUES (
    'takeaway', NULL, 'active', v_subtotal, p_discount,
    round(v_subtotal * (1 - p_discount / 100), 2),
    'Cash', auth.uid(), v_branch, true
  ) RETURNING id INTO v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    SELECT * INTO STRICT v_product FROM public.products WHERE id = v_product_id;

    INSERT INTO public.order_items (order_id, product_id, product_name, price, qty)
    VALUES (v_order_id, v_product_id, v_product.name, (v_item->>'price')::numeric, v_qty);

    IF NOT EXISTS (
      SELECT 1 FROM public.stock_recipe_rows(v_branch) r
      WHERE r.trigger_product_id = v_product_id
    ) THEN
      UPDATE public.branch_stock SET qty = qty - v_qty, updated_at = now()
      WHERE branch_type = v_branch AND product_id = v_product_id
      RETURNING qty INTO v_new_qty;
      INSERT INTO public.stock_updates (branch_type, product_id, product_name, prev_qty, new_qty, delta, reason)
      VALUES (v_branch, v_product_id, v_product.name, v_new_qty + v_qty, v_new_qty, -v_qty, 'Pending takeaway');
      INSERT INTO public.stock_movements (product_id, product_name, from_location, to_location, qty, reason, reference)
      VALUES (v_product_id, v_product.name, v_branch, 'sale', v_qty, 'Pending takeaway', v_order_id::text);
    END IF;
  END LOOP;
  RETURN v_order_id;
END;
$$;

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

  PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || NEW.product_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.stock_recipe_rows(v_branch) r
    WHERE r.trigger_product_id = NEW.product_id AND r.conflict
  ) THEN
    RAISE EXCEPTION 'A material is linked in both admin and cashier recipes. Remove the duplicate before selling.';
  END IF;

  FOR v_ingredient IN
    SELECT r.raw_product_id, r.qty_per_unit, p.name
    FROM public.stock_recipe_rows(v_branch) AS r
    JOIN public.products AS p ON p.id = r.raw_product_id
    WHERE r.trigger_product_id = NEW.product_id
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

CREATE OR REPLACE FUNCTION public.submit_day_end_stock(
  p_request_id uuid,
  p_wastage jsonb,
  p_counts jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := public.current_cashier_branch();
  v_item jsonb;
  v_id uuid;
  v_qty numeric;
  v_product public.products%ROWTYPE;
  v_seen uuid[];
  v_req record;
  v_available numeric;
  v_new_qty numeric;
  v_start timestamptz;
  v_end timestamptz;
  v_sales numeric;
  v_cash_sales numeric;
  v_spent numeric;
  v_cash numeric;
  v_breakdown jsonb;
  v_wastage jsonb;
  v_snapshot jsonb;
  v_total_wastage numeric;
BEGIN
  IF auth.uid() IS NULL OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'An active cashier account and a request ID are required.';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('day_end:' || v_branch, 0));
  v_end := clock_timestamp();
  IF EXISTS (SELECT 1 FROM public.day_end WHERE id = p_request_id AND cashier_id = auth.uid() AND branch_type = v_branch) THEN
    RETURN p_request_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.orders WHERE branch_type = v_branch AND status = 'active' AND order_type = 'dinein') THEN
    RAISE EXCEPTION 'Complete all active dine-in orders before closing the day.';
  END IF;
  IF jsonb_typeof(p_wastage) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_counts) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_wastage) > 5000 OR jsonb_array_length(p_counts) > 5000 THEN
    RAISE EXCEPTION 'Invalid wastage or stock count list.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_wastage) LOOP
    v_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::numeric;
    IF v_id IS NULL OR v_qty IS NULL OR v_qty::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_qty <= 0 OR v_qty <> round(v_qty, 3) OR v_id = ANY(coalesce(v_seen, ARRAY[]::uuid[])) THEN
      RAISE EXCEPTION 'Wastage quantities must be positive, unique and have at most three decimal places.';
    END IF;
    SELECT * INTO v_product FROM public.products
    WHERE id = v_id AND coalesce(branch_type, 'main') IN ('main', v_branch);
    IF NOT FOUND THEN RAISE EXCEPTION 'A wastage product is no longer available to this branch.'; END IF;
    IF NOT v_product.is_raw AND v_qty <> trunc(v_qty) THEN
      RAISE EXCEPTION 'Wastage for % must be a whole number.', v_product.name;
    END IF;
    v_seen := array_append(v_seen, v_id);
  END LOOP;

  v_seen := ARRAY[]::uuid[];
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_counts) LOOP
    v_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'qty')::numeric;
    IF v_id IS NULL OR v_qty IS NULL OR v_qty::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_qty < 0 OR v_qty <> round(v_qty, 3) OR v_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Stock counts must be non-negative, unique and have at most three decimal places.';
    END IF;
    SELECT * INTO v_product FROM public.products
    WHERE id = v_id AND coalesce(branch_type, 'main') IN ('main', v_branch);
    IF NOT FOUND THEN RAISE EXCEPTION 'A counted product is no longer available to this branch.'; END IF;
    IF NOT v_product.is_raw AND v_qty <> trunc(v_qty) THEN
      RAISE EXCEPTION 'The count for % must be a whole number.', v_product.name;
    END IF;
    v_seen := array_append(v_seen, v_id);
  END LOOP;

  FOR v_id IN
    SELECT DISTINCT (value->>'product_id')::uuid FROM jsonb_array_elements(p_wastage) ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('stock_recipe:' || v_id::text, 0));
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM public.stock_recipe_rows(v_branch) r
    WHERE r.conflict AND r.trigger_product_id IN (
      SELECT (value->>'product_id')::uuid FROM jsonb_array_elements(p_wastage)
    )
  ) THEN
    RAISE EXCEPTION 'A material is linked in both admin and cashier recipes. Remove the duplicate before recording wastage.';
  END IF;
  PERFORM 1 FROM public.branch_stock WHERE branch_type = v_branch ORDER BY product_id FOR UPDATE;
  FOR v_req IN
    WITH items AS (
      SELECT (value->>'product_id')::uuid AS product_id, (value->>'qty')::numeric AS qty
      FROM jsonb_array_elements(p_wastage)
    ),
    effective AS (
      SELECT i.product_id, i.qty, r.raw_product_id, r.qty_per_unit
      FROM items i JOIN public.stock_recipe_rows(v_branch) r ON r.trigger_product_id = i.product_id
    ),
    requirements AS (
      SELECT raw_product_id AS product_id, qty * qty_per_unit AS qty FROM effective
      UNION ALL
      SELECT i.product_id, i.qty FROM items i WHERE NOT EXISTS (SELECT 1 FROM effective e WHERE e.product_id = i.product_id)
    )
    SELECT r.product_id, p.name, sum(r.qty) AS qty
    FROM requirements r JOIN public.products p ON p.id = r.product_id
    GROUP BY r.product_id, p.name ORDER BY r.product_id
  LOOP
    SELECT qty INTO v_available FROM public.branch_stock
    WHERE branch_type = v_branch AND product_id = v_req.product_id FOR UPDATE;
    IF NOT FOUND OR v_available < v_req.qty THEN
      RAISE EXCEPTION 'Not enough % for wastage: required %, available %.', v_req.name, v_req.qty, coalesce(v_available, 0);
    END IF;
    UPDATE public.branch_stock SET qty = qty - v_req.qty, updated_at = v_end
    WHERE branch_type = v_branch AND product_id = v_req.product_id RETURNING qty INTO v_new_qty;
    INSERT INTO public.stock_updates (branch_type, product_id, product_name, prev_qty, new_qty, delta, reason)
    VALUES (v_branch, v_req.product_id, v_req.name, v_available, v_new_qty, -v_req.qty, 'Day End wastage');
    INSERT INTO public.stock_movements (product_id, product_name, from_location, to_location, qty, reason, reference)
    VALUES (v_req.product_id, v_req.name, v_branch, 'wastage', v_req.qty, 'Day End wastage', p_request_id::text);
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', p.id, 'product_name', p.name, 'unit', p.unit, 'qty', (i.value->>'qty')::numeric)), '[]'::jsonb),
         coalesce(sum((i.value->>'qty')::numeric), 0)
  INTO v_wastage, v_total_wastage
  FROM jsonb_array_elements(p_wastage) i JOIN public.products p ON p.id = (i.value->>'product_id')::uuid;
  INSERT INTO public.wastage (branch_type, product_id, product_name, qty)
  SELECT v_branch, (item->>'product_id')::uuid, item->>'product_name', (item->>'qty')::numeric
  FROM jsonb_array_elements(v_wastage) item;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'product_id', p.id, 'item_name', p.name, 'unit', p.unit,
    'qty', c.qty, 'expected_qty', CASE WHEN recipe.conflict THEN NULL WHEN recipe.ingredient_count > 0 THEN recipe.available ELSE coalesce(s.qty, 0) END,
    'recipe_backed', recipe.ingredient_count > 0, 'recipe_conflict', recipe.conflict
  ) ORDER BY p.name, p.id), '[]'::jsonb)
  INTO v_snapshot
  FROM public.products p
  LEFT JOIN public.branch_stock s ON s.product_id = p.id AND s.branch_type = v_branch
  LEFT JOIN LATERAL (
    SELECT (value->>'qty')::numeric AS qty FROM jsonb_array_elements(p_counts)
    WHERE (value->>'product_id')::uuid = p.id
  ) c ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS ingredient_count, coalesce(bool_or(r.conflict), false) AS conflict,
      CASE WHEN bool_or(r.conflict) THEN 0 ELSE greatest(0, min(floor(coalesce(raw.qty, 0) / r.qty_per_unit))) END AS available
    FROM public.stock_recipe_rows(v_branch) r
    LEFT JOIN public.branch_stock raw ON raw.product_id = r.raw_product_id AND raw.branch_type = v_branch
    WHERE NOT p.is_raw AND r.trigger_product_id = p.id
  ) recipe ON true
  WHERE coalesce(p.branch_type, 'main') IN ('main', v_branch);

  SELECT coalesce(max(coalesce(period_end, created_at)),
    (((v_end AT TIME ZONE 'Asia/Colombo' - interval '15 hours')::date + time '15:00') AT TIME ZONE 'Asia/Colombo'))
  INTO v_start FROM public.day_end WHERE branch_type = v_branch;
  SELECT coalesce(sum(total), 0),
         coalesce(sum(total) FILTER (WHERE coalesce(payment_method, 'Cash') = 'Cash'), 0)
  INTO v_sales, v_cash_sales FROM public.orders
  WHERE branch_type = v_branch AND status <> 'cancelled'
    AND ((NOT pending_takeaway AND created_at > v_start AND created_at <= v_end)
      OR (pending_takeaway AND status = 'completed' AND updated_at > v_start AND updated_at <= v_end));
  SELECT coalesce(jsonb_object_agg(method, jsonb_build_object('count', n, 'amount', amount)), '{}'::jsonb)
  INTO v_breakdown FROM (
    SELECT coalesce(payment_method, 'Cash') AS method, count(*) AS n, sum(total) AS amount
    FROM public.orders WHERE branch_type = v_branch AND status <> 'cancelled'
      AND ((NOT pending_takeaway AND created_at > v_start AND created_at <= v_end)
        OR (pending_takeaway AND status = 'completed' AND updated_at > v_start AND updated_at <= v_end))
    GROUP BY coalesce(payment_method, 'Cash')
  ) totals;
  SELECT coalesce(sum(amount), 0) INTO v_spent FROM public.petty_cash_expenses
  WHERE branch_type = v_branch AND expense_type = 'petty_cash' AND created_at > v_start AND created_at <= v_end;
  SELECT coalesce((SELECT balance FROM public.petty_cash WHERE branch_type = v_branch LIMIT 1), 0) INTO v_cash;

  INSERT INTO public.day_end (id, branch_type, total_sales, total_wastage_qty, petty_cash_remaining, petty_cash_spent,
    cash_in_drawer, cashier_id, wastage_snapshot, manual_snapshot, sales_breakdown, petty_spent, period_start, period_end)
  VALUES (p_request_id, v_branch, v_sales, v_total_wastage, v_cash, v_spent,
    v_cash_sales - v_spent, auth.uid(), v_wastage, v_snapshot, v_breakdown, to_jsonb(v_spent), v_start, v_end);
  RETURN p_request_id;
END;
$$;

COMMIT;
