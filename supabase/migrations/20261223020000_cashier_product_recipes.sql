CREATE POLICY product_recipes_cashier_read ON public.product_recipes
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'cashier'
    AND branch_type IN ('*', public.current_cashier_branch())
  );

CREATE POLICY product_recipes_cashier_insert ON public.product_recipes
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() = 'cashier'
    AND branch_type = public.current_cashier_branch()
    AND EXISTS (
      SELECT 1 FROM public.products
      WHERE id = trigger_product_id AND NOT coalesce(is_raw, false)
        AND coalesce(branch_type, 'main') IN ('main', public.current_cashier_branch())
    )
    AND EXISTS (
      SELECT 1 FROM public.products
      WHERE id = raw_product_id AND is_raw IS TRUE
        AND coalesce(branch_type, 'main') IN ('main', public.current_cashier_branch())
    )
  );

CREATE POLICY product_recipes_cashier_delete ON public.product_recipes
  FOR DELETE TO authenticated
  USING (
    public.current_cashier_role() = 'cashier'
    AND branch_type = public.current_cashier_branch()
  );
