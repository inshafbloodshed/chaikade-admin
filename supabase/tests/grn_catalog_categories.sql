-- Run after the GRN catalog categories migration; all test data is rolled back.
BEGIN;

DO $test$
DECLARE
  v_suffix text := gen_random_uuid()::text;
  v_product uuid;
  v_purchase uuid;
  v_category text;
  v_constraint text;
BEGIN
  INSERT INTO public.products (category, name, price)
  VALUES ('Test GRN category', 'Test GRN product ' || v_suffix, 1)
  RETURNING id INTO v_product;

  INSERT INTO public.purchases (
    grn_number, supplier_name, purchase_date, branch_type, total_amount, status
  )
  VALUES ('Test GRN ' || v_suffix, 'Test supplier', current_date, 'warehouse', 3, 'received')
  RETURNING id INTO v_purchase;

  FOREACH v_category IN ARRAY ARRAY['Shorteats', 'Raw Materials', 'Test GRN category']
  LOOP
    INSERT INTO public.grn_items (category, name, unit, price)
    VALUES (v_category, 'Test GRN product ' || v_suffix, 'pcs', 1);

    INSERT INTO public.purchase_items (
      purchase_id, product_id, item_name, category, unit, qty, unit_price, line_total
    )
    VALUES (
      v_purchase, v_product, 'Test GRN product ' || v_suffix, v_category, 'pcs', 1, 1, 1
    );
  END LOOP;

  BEGIN
    INSERT INTO public.purchase_items (
      purchase_id, product_id, item_name, category, unit, qty, unit_price, line_total
    )
    VALUES (
      v_purchase, v_product, 'Test GRN product ' || v_suffix, 'Test GRN category', 'pcs', 0, 1, 0
    );
    RAISE EXCEPTION 'A zero purchase quantity should be rejected';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'purchase_items_qty_check' THEN
      RAISE EXCEPTION 'Unexpected constraint rejected zero quantity: %', v_constraint;
    END IF;
  END;
END
$test$;

ROLLBACK;
