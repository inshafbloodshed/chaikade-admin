BEGIN;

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
    'qty', c.qty, 'expected_qty', CASE WHEN recipe.cashier_count > 0 THEN recipe.cashier_available ELSE coalesce(s.qty, 0) END,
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
      count(*) FILTER (WHERE r.source = 'cashier') AS cashier_count,
      greatest(0, min(floor(coalesce(raw.qty, 0) / r.qty_per_unit)) FILTER (WHERE r.source = 'cashier')) AS cashier_available,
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
