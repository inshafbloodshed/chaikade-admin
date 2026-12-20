CREATE SEQUENCE IF NOT EXISTS public.employee_code_seq;

CREATE TABLE IF NOT EXISTS public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code text NOT NULL UNIQUE,
  branch_type text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  phone text NOT NULL CHECK (length(btrim(phone)) > 0),
  daily_salary numeric(12, 2) NOT NULL CHECK (daily_salary > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.assign_employee_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.employee_code IS NULL OR btrim(NEW.employee_code) = '' THEN
    NEW.employee_code := 'EMP-' || lpad(nextval('public.employee_code_seq')::text, 6, '0');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS employees_assign_code ON public.employees;
CREATE TRIGGER employees_assign_code
  BEFORE INSERT ON public.employees
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_employee_code();

CREATE TABLE IF NOT EXISTS public.employee_salary_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  branch_type text NOT NULL,
  event_date date NOT NULL DEFAULT (
    ((now() AT TIME ZONE 'Asia/Colombo') - interval '15 hours')::date
  ),
  status text NOT NULL CHECK (status IN ('paid', 'avoided')),
  amount numeric(12, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  note text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_salary_records_one_per_day UNIQUE (employee_id, event_date),
  CONSTRAINT employee_salary_records_amount_matches_status CHECK (
    (status = 'paid' AND amount > 0)
    OR (status = 'avoided' AND amount = 0)
  )
);

CREATE TABLE IF NOT EXISTS public.other_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_type text NOT NULL,
  expense_date date NOT NULL DEFAULT (
    ((now() AT TIME ZONE 'Asia/Colombo') - interval '15 hours')::date
  ),
  description text NOT NULL CHECK (length(btrim(description)) > 0),
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS employees_branch_active_name_idx
  ON public.employees (branch_type, active, name);
CREATE INDEX IF NOT EXISTS employee_salary_records_branch_date_idx
  ON public.employee_salary_records (branch_type, event_date DESC);
CREATE INDEX IF NOT EXISTS other_expenses_branch_date_idx
  ON public.other_expenses (branch_type, expense_date DESC);

ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_salary_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.other_expenses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.employees,
  public.employee_salary_records,
  public.other_expenses
FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.employees TO authenticated;
GRANT SELECT, INSERT ON TABLE public.employee_salary_records TO authenticated;
GRANT SELECT, INSERT ON TABLE public.other_expenses TO authenticated;

DROP POLICY IF EXISTS employees_admin_all ON public.employees;
DROP POLICY IF EXISTS employees_franchise_all ON public.employees;
CREATE POLICY employees_admin_all ON public.employees
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY employees_franchise_all ON public.employees
  FOR ALL TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  )
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );

DROP POLICY IF EXISTS employee_salary_records_admin_all
  ON public.employee_salary_records;
DROP POLICY IF EXISTS employee_salary_records_franchise_read
  ON public.employee_salary_records;
DROP POLICY IF EXISTS employee_salary_records_franchise_insert
  ON public.employee_salary_records;
CREATE POLICY employee_salary_records_admin_all
  ON public.employee_salary_records
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY employee_salary_records_franchise_read
  ON public.employee_salary_records
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );
CREATE POLICY employee_salary_records_franchise_insert
  ON public.employee_salary_records
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
    AND created_by = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.employees AS employee
      WHERE employee.id = employee_salary_records.employee_id
        AND employee.branch_type = employee_salary_records.branch_type
        AND employee.active
    )
  );

DROP POLICY IF EXISTS other_expenses_admin_all ON public.other_expenses;
DROP POLICY IF EXISTS other_expenses_franchise_read
  ON public.other_expenses;
DROP POLICY IF EXISTS other_expenses_franchise_insert
  ON public.other_expenses;
CREATE POLICY other_expenses_admin_all ON public.other_expenses
  FOR ALL TO authenticated
  USING (public.current_cashier_role() = 'admin')
  WITH CHECK (public.current_cashier_role() = 'admin');
CREATE POLICY other_expenses_franchise_read ON public.other_expenses
  FOR SELECT TO authenticated
  USING (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
  );
CREATE POLICY other_expenses_franchise_insert ON public.other_expenses
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_cashier_role() = 'franchise_admin'
    AND branch_type = public.current_cashier_branch()
    AND created_by = auth.uid()
  );
