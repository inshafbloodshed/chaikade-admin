BEGIN;

LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.orders WHERE order_type = 'dinein' AND status = 'active') THEN
    RAISE EXCEPTION 'Complete all active dine-in orders before enabling atomic cashier orders.';
  END IF;
END;
$$;

CREATE TABLE public.cashier_order_reservations (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  branch_type text NOT NULL
);

CREATE TABLE public.cashier_order_reservation_items (
  order_id uuid NOT NULL REFERENCES public.cashier_order_reservations(order_id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  quantity numeric NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE public.cashier_order_requests (
  request_id uuid PRIMARY KEY,
  cashier_id uuid NOT NULL,
  branch_type text NOT NULL,
  request_payload jsonb NOT NULL,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE
);

REVOKE ALL ON public.cashier_order_reservations, public.cashier_order_reservation_items, public.cashier_order_requests
FROM PUBLIC, anon, authenticated;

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

  WITH items AS (
    SELECT (value->>'product_id')::uuid AS product_id, (value->>'qty')::integer AS qty
    FROM jsonb_array_elements(p_items)
  ), effective AS (
    SELECT i.product_id, i.qty, r.raw_product_id, r.qty_per_unit
    FROM items i JOIN public.product_recipes r ON r.trigger_product_id = i.product_id
      AND r.branch_type = CASE WHEN EXISTS (
        SELECT 1 FROM public.product_recipes b
        WHERE b.trigger_product_id = i.product_id AND b.branch_type = v_branch
      ) THEN v_branch ELSE '*' END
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

CREATE FUNCTION public.require_atomic_cashier_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pending boolean;
  v_order_id uuid;
BEGIN
  IF public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR current_setting('app.atomic_cashier_order', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_TABLE_NAME = 'orders' THEN
    IF TG_OP = 'INSERT' AND NOT NEW.pending_takeaway THEN
      RAISE EXCEPTION 'Update the cashier app before placing normal orders.';
    ELSIF TG_OP = 'UPDATE' AND NOT OLD.pending_takeaway
       AND (NEW.subtotal IS DISTINCT FROM OLD.subtotal
         OR NEW.discount IS DISTINCT FROM OLD.discount
         OR NEW.total IS DISTINCT FROM OLD.total
         OR NEW.table_number IS DISTINCT FROM OLD.table_number
         OR NEW.status IS DISTINCT FROM OLD.status
         OR NEW.payment_method IS DISTINCT FROM OLD.payment_method) THEN
      RAISE EXCEPTION 'Update the cashier app before editing orders.';
    END IF;
  ELSE
    v_order_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
    SELECT pending_takeaway INTO v_pending FROM public.orders WHERE id = v_order_id;
    IF v_pending IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Update the cashier app before changing normal order items.';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER require_atomic_cashier_order_header
BEFORE INSERT OR UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.require_atomic_cashier_order();

CREATE TRIGGER require_atomic_cashier_order_items
BEFORE INSERT OR UPDATE OR DELETE ON public.order_items
FOR EACH ROW EXECUTE FUNCTION public.require_atomic_cashier_order();

REVOKE ALL ON FUNCTION public.save_cashier_order(uuid, uuid, timestamptz, text, integer, text, numeric, boolean, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_cashier_order(uuid, uuid, timestamptz, text, integer, text, numeric, boolean, jsonb) TO authenticated;

COMMIT;
