-- Pending takeaway stock reservation is atomic with creating the order.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pending_takeaway boolean NOT NULL DEFAULT false;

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

  -- Lock every shared stock row in a stable order before inserting any items.
  FOR v_requirement IN
    WITH items AS (
      SELECT (value->>'product_id')::uuid AS product_id, (value->>'qty')::integer AS qty
      FROM jsonb_array_elements(p_items)
    ),
    effective_recipes AS (
      SELECT i.product_id, i.qty, r.raw_product_id, r.qty_per_unit
      FROM items AS i
      JOIN public.product_recipes AS r ON r.trigger_product_id = i.product_id
        AND r.branch_type = CASE WHEN EXISTS (
          SELECT 1 FROM public.product_recipes AS b
          WHERE b.trigger_product_id = i.product_id AND b.branch_type = v_branch
        ) THEN v_branch ELSE '*' END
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
      SELECT 1 FROM public.product_recipes
      WHERE trigger_product_id = v_product_id AND branch_type IN ('*', v_branch)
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

CREATE OR REPLACE FUNCTION public.complete_pending_takeaway(
  p_order_id uuid,
  p_payment_method text,
  p_cash_received numeric DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch text := public.current_cashier_branch();
  v_order public.orders%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;
  IF p_payment_method NOT IN ('Cash', 'Card', 'Online') OR p_payment_method IS NULL THEN
    RAISE EXCEPTION 'Choose a valid payment method.';
  END IF;
  SELECT * INTO v_order FROM public.orders
  WHERE id = p_order_id AND order_type = 'takeaway' AND status = 'active'
    AND pending_takeaway = true
    AND coalesce(branch_type, 'main') = v_branch
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This pending order is no longer available.';
  END IF;
  IF p_payment_method = 'Cash' AND (p_cash_received IS NULL OR p_cash_received < v_order.total) THEN
    RAISE EXCEPTION 'Cash received must cover the bill total.';
  END IF;
  UPDATE public.orders SET status = 'completed', payment_method = p_payment_method,
    updated_at = now()
  WHERE id = p_order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.place_pending_takeaway(jsonb, numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_pending_takeaway(uuid, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.place_pending_takeaway(jsonb, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_pending_takeaway(uuid, text, numeric) TO authenticated;
