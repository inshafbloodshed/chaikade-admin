CREATE OR REPLACE FUNCTION public.current_cashier_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.role
  FROM public.cashiers AS c
  WHERE c.id = auth.uid()
    AND c.active IS DISTINCT FROM false
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.current_cashier_branch()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(c.branch_type, 'main')
  FROM public.cashiers AS c
  WHERE c.id = auth.uid()
    AND c.active IS DISTINCT FROM false
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.current_cashier_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_cashier_branch() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_cashier_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_cashier_branch() TO authenticated, service_role;

DO $$
DECLARE
  policy_row record;
BEGIN
  FOR policy_row IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = ANY (ARRAY[
        'cashiers',
        'franchise_branches',
        'orders',
        'order_items',
        'products',
        'purchases',
        'purchase_items',
        'petty_cash',
        'petty_cash_expenses',
        'petty_cash_reimbursements',
        'wastage',
        'day_end',
        'manual_stock',
        'branch_stock',
        'warehouse_stock',
        'stock_movements',
        'stock_updates',
        'royalty_dues',
        'royalty_payments',
        'grn_items'
      ])
  LOOP
    EXECUTE format(
      'DROP POLICY %I ON %I.%I',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename
    );
  END LOOP;
END
$$;

ALTER TABLE public.cashiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.franchise_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.petty_cash ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.petty_cash_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.petty_cash_reimbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wastage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.day_end ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manual_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.royalty_dues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.royalty_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grn_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.cashiers,
  public.franchise_branches,
  public.orders,
  public.order_items,
  public.products,
  public.purchases,
  public.purchase_items,
  public.petty_cash,
  public.petty_cash_expenses,
  public.petty_cash_reimbursements,
  public.wastage,
  public.day_end,
  public.manual_stock,
  public.branch_stock,
  public.warehouse_stock,
  public.stock_movements,
  public.stock_updates,
  public.royalty_dues,
  public.royalty_payments,
  public.grn_items
FROM anon, PUBLIC;

GRANT SELECT ON TABLE
  public.cashiers,
  public.franchise_branches,
  public.orders,
  public.order_items,
  public.products,
  public.purchases,
  public.purchase_items,
  public.petty_cash,
  public.petty_cash_expenses,
  public.petty_cash_reimbursements,
  public.wastage,
  public.day_end,
  public.manual_stock,
  public.branch_stock,
  public.warehouse_stock,
  public.stock_movements,
  public.stock_updates,
  public.royalty_dues,
  public.royalty_payments,
  public.grn_items
TO authenticated;

GRANT INSERT, UPDATE, DELETE ON TABLE
  public.orders,
  public.order_items,
  public.products,
  public.purchases,
  public.purchase_items,
  public.petty_cash,
  public.petty_cash_expenses,
  public.petty_cash_reimbursements,
  public.wastage,
  public.day_end,
  public.manual_stock,
  public.branch_stock,
  public.warehouse_stock,
  public.stock_movements,
  public.stock_updates,
  public.royalty_dues,
  public.royalty_payments,
  public.grn_items
TO authenticated;

GRANT SELECT, INSERT ON TABLE public.cashiers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.franchise_branches TO authenticated;
GRANT SELECT ON TABLE public.franchise_branches TO anon;

CREATE POLICY cashiers_scoped_select ON public.cashiers
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.current_cashier_role() = 'admin'
    OR (
      public.current_cashier_role() = 'franchise_admin'
      AND role = 'cashier'
      AND branch_type = public.current_cashier_branch()
    )
  );
CREATE POLICY cashiers_self_register ON public.cashiers
  FOR INSERT TO authenticated
  WITH CHECK (
    id = auth.uid()
    AND role = 'cashier'
    AND COALESCE(branch_type, 'main') = 'main'
  );

CREATE POLICY franchise_branches_public_active_read ON public.franchise_branches
  FOR SELECT TO anon
  USING (active IS TRUE);
CREATE POLICY franchise_branches_admin_all ON public.franchise_branches
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY franchise_branches_franchise_read ON public.franchise_branches
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_key = public.current_cashier_branch()
  );

CREATE POLICY orders_admin_all ON public.orders
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY orders_branch_read ON public.orders
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND COALESCE(branch_type, 'main') = public.current_cashier_branch()
  );
CREATE POLICY orders_branch_insert ON public.orders
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND COALESCE(branch_type, 'main') = public.current_cashier_branch()
  );
CREATE POLICY orders_branch_update ON public.orders
  FOR UPDATE TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND COALESCE(branch_type, 'main') = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND COALESCE(branch_type, 'main') = public.current_cashier_branch()
  );

CREATE POLICY order_items_admin_all ON public.order_items
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY order_items_branch_access ON public.order_items
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND EXISTS (
      SELECT 1 FROM public.orders AS o
      WHERE o.id = order_items.order_id
        AND COALESCE(o.branch_type, 'main') = public.current_cashier_branch()
    )
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND EXISTS (
      SELECT 1 FROM public.orders AS o
      WHERE o.id = order_items.order_id
        AND COALESCE(o.branch_type, 'main') = public.current_cashier_branch()
    )
  );

CREATE POLICY products_authenticated_read ON public.products
  FOR SELECT TO authenticated USING (true);
CREATE POLICY products_admin_all ON public.products
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY products_franchise_insert ON public.products
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY purchases_admin_all ON public.purchases
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY purchases_franchise_all ON public.purchases
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY purchase_items_admin_all ON public.purchase_items
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY purchase_items_franchise_all ON public.purchase_items
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND EXISTS (
      SELECT 1 FROM public.purchases AS p
      WHERE p.id = purchase_items.purchase_id
        AND p.branch_type = public.current_cashier_branch()
    )
  )
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND EXISTS (
      SELECT 1 FROM public.purchases AS p
      WHERE p.id = purchase_items.purchase_id
        AND p.branch_type = public.current_cashier_branch()
    )
  );

CREATE POLICY petty_cash_admin_all ON public.petty_cash
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY petty_cash_branch_all ON public.petty_cash
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY petty_cash_expenses_admin_all ON public.petty_cash_expenses
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY petty_cash_expenses_branch_read ON public.petty_cash_expenses
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );
CREATE POLICY petty_cash_expenses_branch_insert ON public.petty_cash_expenses
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY petty_reimbursements_admin_all ON public.petty_cash_reimbursements
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY petty_reimbursements_franchise_access ON public.petty_cash_reimbursements
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY wastage_admin_all ON public.wastage
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY wastage_branch_access ON public.wastage
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY day_end_admin_all ON public.day_end
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY day_end_branch_access ON public.day_end
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY manual_stock_admin_all ON public.manual_stock
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY manual_stock_branch_read ON public.manual_stock
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );
CREATE POLICY manual_stock_branch_insert ON public.manual_stock
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY branch_stock_admin_all ON public.branch_stock
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY branch_stock_branch_access ON public.branch_stock
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY warehouse_stock_admin_all ON public.warehouse_stock
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');

CREATE POLICY stock_movements_admin_all ON public.stock_movements
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY stock_movements_branch_read ON public.stock_movements
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND (
      from_location = public.current_cashier_branch()
      OR to_location = public.current_cashier_branch()
    )
  );
CREATE POLICY stock_movements_branch_insert ON public.stock_movements
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND (
      from_location = public.current_cashier_branch()
      OR to_location = public.current_cashier_branch()
    )
  );

CREATE POLICY stock_updates_admin_all ON public.stock_updates
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY stock_updates_branch_access ON public.stock_updates
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() IN ('franchise_admin', 'cashier')
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY royalty_dues_admin_all ON public.royalty_dues
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY royalty_dues_franchise_read ON public.royalty_dues
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY royalty_payments_admin_all ON public.royalty_payments
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY royalty_payments_franchise_read ON public.royalty_payments
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

CREATE POLICY grn_items_authenticated_access ON public.grn_items
  FOR ALL TO authenticated
  USING (public.current_cashier_role() IN ('admin', 'franchise_admin'))
  WITH CHECK (public.current_cashier_role() IN ('admin', 'franchise_admin'));
