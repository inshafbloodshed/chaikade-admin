ALTER TABLE public.grn_items
  DROP CONSTRAINT IF EXISTS grn_items_category_check;

ALTER TABLE public.purchase_items
  DROP CONSTRAINT IF EXISTS purchase_items_category_check;
