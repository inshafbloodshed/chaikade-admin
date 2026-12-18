ALTER TABLE public.petty_cash_expenses
  ADD COLUMN quantity numeric,
  ADD COLUMN unit text,
  ADD COLUMN unit_price numeric,
  ADD COLUMN product_id uuid REFERENCES public.products(id) ON DELETE SET NULL;

UPDATE public.petty_cash_expenses
SET quantity = 1,
    unit = 'pcs',
    unit_price = amount
WHERE quantity IS NULL
   OR unit IS NULL
   OR unit_price IS NULL;

ALTER TABLE public.petty_cash_expenses
  ALTER COLUMN quantity SET DEFAULT 1,
  ALTER COLUMN quantity SET NOT NULL,
  ALTER COLUMN unit SET DEFAULT 'pcs',
  ALTER COLUMN unit SET NOT NULL,
  ALTER COLUMN unit_price SET DEFAULT 0,
  ALTER COLUMN unit_price SET NOT NULL,
  ADD CONSTRAINT petty_cash_expenses_quantity_check CHECK (quantity > 0),
  ADD CONSTRAINT petty_cash_expenses_unit_check
    CHECK (unit IN ('pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml')),
  ADD CONSTRAINT petty_cash_expenses_unit_price_check CHECK (unit_price >= 0);

ALTER TABLE public.branch_stock
  ALTER COLUMN qty TYPE numeric USING qty::numeric;
ALTER TABLE public.stock_movements
  ALTER COLUMN qty TYPE numeric USING qty::numeric;
ALTER TABLE public.stock_updates
  ALTER COLUMN prev_qty TYPE numeric USING prev_qty::numeric,
  ALTER COLUMN new_qty TYPE numeric USING new_qty::numeric,
  ALTER COLUMN delta TYPE numeric USING delta::numeric;

CREATE OR REPLACE FUNCTION public.record_cashier_petty_cash_expenses(p_items jsonb)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cashier_id uuid := auth.uid();
  v_branch text := public.current_cashier_branch();
  v_cash_id uuid;
  v_balance numeric;
  v_total numeric := 0;
  v_item jsonb;
  v_name text;
  v_unit text;
  v_quantity numeric;
  v_unit_price numeric;
  v_product_id uuid;
  v_product_name text;
  v_previous_qty numeric;
  v_new_qty numeric;
BEGIN
  IF v_cashier_id IS NULL
     OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Expense items must be provided as a list.';
  END IF;
  IF jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'Add between 1 and 200 expense items.';
  END IF;

  SELECT pc.id, pc.balance
  INTO v_cash_id, v_balance
  FROM public.petty_cash AS pc
  WHERE pc.branch_type = v_branch
  FOR UPDATE;
  IF v_cash_id IS NULL THEN
    RAISE EXCEPTION 'No petty cash balance is set for this branch.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_name := nullif(btrim(v_item->>'name'), '');
    v_unit := btrim(coalesce(v_item->>'unit', ''));
    v_quantity := (v_item->>'quantity')::numeric;
    v_unit_price := (v_item->>'unit_price')::numeric;
    IF v_name IS NULL
       OR v_unit NOT IN ('pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml')
       OR v_quantity IS NULL
       OR v_quantity <= 0
       OR v_quantity <> round(v_quantity, 3)
       OR v_unit_price IS NULL
       OR v_unit_price <= 0
       OR v_unit_price <> round(v_unit_price, 2)
       OR round(v_quantity * v_unit_price, 2) <= 0 THEN
      RAISE EXCEPTION 'Each expense needs a name, valid unit, positive quantity, and positive unit price.';
    END IF;
    v_total := v_total + round(v_quantity * v_unit_price, 2);
  END LOOP;

  IF v_total > v_balance THEN
    RAISE EXCEPTION 'Expense total exceeds the petty cash balance.';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_name := btrim(v_item->>'name');
    v_unit := btrim(v_item->>'unit');
    v_quantity := (v_item->>'quantity')::numeric;
    v_unit_price := (v_item->>'unit_price')::numeric;
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    v_product_name := v_name;

    IF v_product_id IS NOT NULL THEN
      SELECT p.name
      INTO v_product_name
      FROM public.products AS p
      WHERE p.id = v_product_id;
      IF v_product_name IS NULL THEN
        RAISE EXCEPTION 'A selected product no longer exists.';
      END IF;
    END IF;

    INSERT INTO public.petty_cash_expenses (
      branch_type,
      description,
      amount,
      cashier_id,
      expense_type,
      quantity,
      unit,
      unit_price,
      product_id
    )
    VALUES (
      v_branch,
      v_product_name,
      round(v_quantity * v_unit_price, 2),
      v_cashier_id,
      'petty_cash',
      v_quantity,
      v_unit,
      v_unit_price,
      v_product_id
    );

    IF v_product_id IS NOT NULL THEN
      INSERT INTO public.branch_stock (branch_type, product_id, qty)
      VALUES (v_branch, v_product_id, v_quantity)
      ON CONFLICT (branch_type, product_id)
      DO UPDATE SET
        qty = public.branch_stock.qty + EXCLUDED.qty,
        updated_at = now()
      RETURNING qty INTO v_new_qty;
      v_previous_qty := v_new_qty - v_quantity;

      INSERT INTO public.stock_updates (
        branch_type,
        product_id,
        product_name,
        prev_qty,
        new_qty,
        delta,
        reason
      )
      VALUES (
        v_branch,
        v_product_id,
        v_product_name,
        v_previous_qty,
        v_new_qty,
        v_quantity,
        'Petty cash purchase'
      );

      INSERT INTO public.stock_movements (
        product_id,
        product_name,
        from_location,
        to_location,
        qty,
        reason
      )
      VALUES (
        v_product_id,
        v_product_name,
        'supplier',
        v_branch,
        v_quantity,
        'Petty cash purchase'
      );
    END IF;
  END LOOP;

  UPDATE public.petty_cash
  SET balance = balance - v_total,
      updated_at = now()
  WHERE id = v_cash_id;

  RETURN v_balance - v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.record_cashier_petty_cash_expenses(jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_cashier_petty_cash_expenses(jsonb)
  TO authenticated;
