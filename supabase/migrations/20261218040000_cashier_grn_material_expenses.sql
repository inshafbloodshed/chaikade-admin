ALTER TABLE public.petty_cash_expenses
  ADD COLUMN IF NOT EXISTS expense_type text NOT NULL DEFAULT 'petty_cash';

ALTER TABLE public.petty_cash_expenses
  ADD CONSTRAINT petty_cash_expenses_expense_type_check
  CHECK (expense_type IN ('petty_cash', 'material'));

CREATE POLICY purchases_cashier_read ON public.purchases
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'cashier'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY purchase_items_cashier_read ON public.purchase_items
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'cashier'
    AND EXISTS (
      SELECT 1
      FROM public.purchases AS p
      WHERE p.id = purchase_items.purchase_id
        AND p.branch_type = public.current_cashier_branch()
    )
  );

CREATE OR REPLACE FUNCTION public.record_cashier_grn(
  p_supplier_name text,
  p_invoice_no text,
  p_purchase_date date,
  p_notes text,
  p_items jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cashier_id uuid := auth.uid();
  v_branch text := public.current_cashier_branch();
  v_purchase_id uuid;
  v_item jsonb;
  v_name text;
  v_category text;
  v_unit text;
  v_qty integer;
  v_price numeric;
  v_line_total numeric;
  v_total numeric := 0;
  v_product_id uuid;
BEGIN
  IF v_cashier_id IS NULL
     OR public.current_cashier_role() IS DISTINCT FROM 'cashier'
     OR v_branch IS NULL THEN
    RAISE EXCEPTION 'An active cashier account is required.';
  END IF;

  IF nullif(btrim(p_supplier_name), '') IS NULL
     OR nullif(btrim(p_invoice_no), '') IS NULL
     OR p_purchase_date IS NULL THEN
    RAISE EXCEPTION 'Supplier, invoice number, and purchase date are required.';
  END IF;

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Purchase items must be provided as a list.';
  END IF;
  IF jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'Add between 1 and 200 purchase items.';
  END IF;

  INSERT INTO public.purchases (
    grn_number,
    invoice_no,
    supplier_name,
    purchase_date,
    branch_type,
    total_amount,
    notes,
    status
  )
  VALUES (
    btrim(p_invoice_no),
    btrim(p_invoice_no),
    btrim(p_supplier_name),
    p_purchase_date,
    v_branch,
    0,
    nullif(btrim(p_notes), ''),
    'received'
  )
  RETURNING id INTO v_purchase_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_name := nullif(btrim(v_item->>'name'), '');
    v_category := btrim(coalesce(v_item->>'category', ''));
    v_unit := coalesce(nullif(btrim(v_item->>'unit'), ''), 'pcs');
    v_qty := (v_item->>'qty')::integer;
    v_price := (v_item->>'price')::numeric;

    IF v_name IS NULL
       OR v_category NOT IN ('Shorteats', 'Raw Materials')
       OR v_qty IS NULL
       OR v_qty <= 0
       OR v_price IS NULL
       OR v_price < 0 THEN
      RAISE EXCEPTION 'Each item needs a name, valid category, positive whole-number quantity, and non-negative price.';
    END IF;

    SELECT p.id INTO v_product_id
    FROM public.products AS p
    WHERE lower(p.name) = lower(v_name)
    ORDER BY (p.branch_type = v_branch) DESC, p.created_at
    LIMIT 1;

    IF v_product_id IS NULL THEN
      INSERT INTO public.products (
        branch_type,
        category,
        name,
        price,
        qty,
        min_qty,
        is_raw
      )
      VALUES (
        v_branch,
        v_category,
        v_name,
        v_price,
        0,
        5,
        v_category = 'Raw Materials'
      )
      RETURNING id INTO v_product_id;
    END IF;

    v_line_total := v_qty * v_price;
    v_total := v_total + v_line_total;

    INSERT INTO public.purchase_items (
      purchase_id,
      product_id,
      item_name,
      category,
      unit,
      qty,
      unit_price,
      line_total
    )
    VALUES (
      v_purchase_id,
      v_product_id,
      v_name,
      v_category,
      v_unit,
      v_qty,
      v_price,
      v_line_total
    );

    INSERT INTO public.branch_stock (branch_type, product_id, qty)
    VALUES (v_branch, v_product_id, v_qty)
    ON CONFLICT (branch_type, product_id)
    DO UPDATE SET
      qty = public.branch_stock.qty + EXCLUDED.qty,
      updated_at = now();

    INSERT INTO public.stock_movements (
      product_id,
      product_name,
      from_location,
      to_location,
      qty,
      reason,
      reference
    )
    VALUES (
      v_product_id,
      v_name,
      'purchase',
      v_branch,
      v_qty,
      'Cashier GRN',
      btrim(p_invoice_no)
    );
  END LOOP;

  UPDATE public.purchases
  SET total_amount = v_total,
      updated_at = now()
  WHERE id = v_purchase_id;

  RETURN v_purchase_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_cashier_grn(text, text, date, text, jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_cashier_grn(text, text, date, text, jsonb)
  TO authenticated;
