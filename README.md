# React + Vite

## Transaction reset review

`supabase/reset_transactions_review.sql` is a rollback-only review script for
all branches. It clears known transaction records, saved report opening balances,
and dine-in ticket counters, and zeroes stock quantities and petty-cash balances.
Products, prices, recipes, accounts, branches, employees, and settings are kept.
The GRN catalog and its last-used metadata are also kept.

The original database schema is not in this repository, so review the live schema
for additional history tables and custom triggers. Back up the database, stop all
app writes, and test the script on a restored copy before considering a live
reset. Run it as a database owner after applying all migrations; it ends with
`ROLLBACK` and makes no permanent changes unless deliberately changed to
`COMMIT`. It does not reset identity sequences or data outside the database.

## Live dashboard

Apply `supabase/migrations/20261224040000_dashboard_realtime.sql` to enable
live dashboard updates, and `supabase/migrations/20261224050000_report_realtime.sql`
to include report purchases, expenses, and day-end changes. The dashboard and
report also refresh every 15 seconds when realtime is unavailable. The report
offers a manual refresh and displays the time of its last successful update.
Sales and billing history
default to the open period since each branch's latest day-end. The Profit &
Loss report defaults to the same period; choosing dates shows historical data.
If a branch has no day-end, the current business date is used. Inventory and
cash balances are not reset. The dashboard's all-branches view uses each
branch's own day-end.

Business dates begin at 3 PM in Sri Lanka. Business normally runs until 3 AM;
transactions between 3 AM and the next 3 PM remain on the previous business date.
In the open-period report, purchases and other expenses are included according
to when they were recorded; historical filters use their selected dates.

## Recipe-backed stock

Products linked through cashier Manage Materials show availability calculated
from their cashier-managed materials. Admin Product Recipes alone do not change
the displayed product quantity or prevent a sale when their material stock is
empty. Each recipe list's branch-specific recipes independently override its
all-branches recipes. Product stock and raw-material stock are managed
separately.

Apply `supabase/migrations/20270102030000_cashier_shared_material_stock.sql`
after pausing sales and completing all active dine-in orders. Update the
cashier app on every device before resuming sales. Products with cashier
material links require and deduct those materials, not separate product stock.
Products with only admin recipes still require product stock; admin materials
continue to deduct only what is available. Pending takeaways created before
the migration retain their original stock reservations.

Apply `supabase/migrations/20270102020000_cashier_material_availability.sql` to
make new day-end snapshots follow the same display rules. Install the matching
admin and cashier app versions.

Apply `supabase/migrations/20270102010000_product_and_material_stock.sql` before
deploying this admin app. Pause sales and complete all active dine-in orders
first; existing pending takeaways retain their original reservations. This
earlier migration deducts both product and material stock; the later
shared-material migration above changes this for cashier-linked products.
A missing branch stock row counts as zero, regardless of legacy product quantity.

Day-end reports compare physical counts with system stock captured at
submission. Older reports without captured stock compare against current stock.
Recipe-product wastage deducts the recipe ingredients, not separate product
stock. Apply `supabase/migrations/20261223030000_day_end_product_stock.sql`
before deploying the updated cashier day-end workflow.

Normal cashier order saves can use the atomic stock workflow in
`supabase/migrations/20270101010000_atomic_cashier_orders.sql`. Complete all
active dine-in orders and pause sales before applying it, then update every
cashier device to the matching cashier app before resuming sales. Old cashier
versions cannot place or edit normal orders after this migration. Pending
takeaway orders continue to use their existing atomic workflow.

Apply `supabase/migrations/20270101020000_combined_stock_recipes.sql` only after
pausing sales and completing active dine-in orders. Update and install the
matching cashier app on every device and deploy the matching admin app before
resuming. The same product may have recipes in both lists, but the same material
must not be present in both lists for the same product and branch. Existing
conflicts block affected sales and wastage until a duplicate is removed. Cashier
material edits require the updated app.

The `20270101030000_partial_admin_recipe_stock.sql` migration changes cashier
sales so admin recipe materials deduct at most the available branch stock.
Sales are allowed when those materials are unavailable; missing quantities are
not deducted later. Cashier-managed materials and products without recipes
still require sufficient stock. Recipe conflicts still block affected sales.
Complete active dine-in orders and pause sales before applying the migration,
then deploy the matching cashier app before resuming. Day-end wastage retains
its existing stock checks.

Apply `supabase/migrations/20261224010000_avoid_cashier_recipe_double_deduction.sql`
with the current cashier app: normal cashier orders and edits adjust recipe stock
in the app, while pending takeaway orders deduct it in the database. Older cashier
versions that rely on the database trigger for normal orders must be updated first.

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and Oxlint's TypeScript related rules in your project.

## Franchise owner accounts

Apply `supabase/migrations/20261218011500_franchise_owner_login.sql` to add the
first-login password and generated-username fields to `public.cashiers` (run it
in the Supabase SQL Editor or apply it with `supabase db push` after linking the
project).

Apply all pending migrations, including the server-role table grants required
by the Edge Functions, with `supabase db push --remote`.

Franchise creation and first-login password changes use Supabase Edge Functions
so the service-role key stays server-side. Link this repository to the Supabase
project, then deploy both functions:

```sh
supabase functions deploy create-franchise-owner
supabase functions deploy change-franchise-password
supabase functions deploy create-franchise-cashier
```

The functions use Supabase's `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
environment variables. Never add the service-role key to a `VITE_` variable or
browser code. The migration `20261218030000_scope_franchise_portal_data.sql`
adds branch-scoped database access for the franchise portal and cashier app.
Cashier self-registration is limited to the main branch; franchise admins
create branch cashiers from their portal. The cashier app accepts generated
usernames after its updated login page is deployed.
New franchise-owner and cashier credentials use a username formed from the
person's name and the final three phone digits at `@gmail.com`. The temporary
password is the phone number's digits after the first three digits; phone input
must therefore contain at least nine digits.

The migration `20261218040000_cashier_grn_material_expenses.sql` enables
cashier GRNs and labels material expenses separately from petty-cash expenses.
Cashier GRNs add received quantities to branch stock in one database
transaction. The admin Profit & Loss report shows the calculation as total
sales minus total expenses (cost of goods sold, petty cash, material expenses,
and wastage) equals profit.

The report treats the full total of each GRN in the selected period as cost of
goods. The admin report includes main-branch and warehouse GRNs; franchise users
see their own branch. Gross profit is sales minus GRN totals. Wastage remains a
separate estimated expense and may overlap with purchased stock. Product-level
profit is an estimate and does not reconcile to the GRN-based total. Estimated
cash available is opening cash plus total sales minus operating expenses, GRN
totals, card sales, and online sales. It excludes other drawer movements, and
treats all expenses and estimated wastage as drawer deductions; it is not a
physical cash count. Sales using other payment methods remain in the estimate.
The drawer calculation displays opening cash minus GRNs as remaining opening
cash, then adds sales minus operating expenses, card sales, and online sales.
Estimated wastage remains an operating expense and drawer deduction. The
drawer gross profit (sales after expenses) is before GRNs and is not the gross
profit in the profit and loss statement.

The separate recipe-based COGS estimate at the bottom of the report uses the
selected sales, current admin recipes and the latest GRN unit price dated on or
before the report end date. Main reports use main-branch and warehouse GRNs;
franchise reports use their branch GRNs. It is not a historical cost record and
does not affect profit or drawer calculations. Missing recipes, prices or
incompatible units make the estimate incomplete rather than zero.

Use **Download PDF** on the report to save the selected period and branch,
including the financial breakdowns and recipe-cost estimate. The button is
available after report data loads successfully.

Apply `supabase/migrations/20261227010000_report_opening_balances.sql` before
deploying this report. Main admins can save opening cash separately for each
exact date range or current open period. An open period is identified by its
latest day-end, or by its business date when there is no day-end. Balances are
not carried forward or shared between overlapping ranges; an unset balance is
shown and treated as zero. Opening cash changes estimated cash available, not
revenue, expenses, or profit. Franchise reports do not include opening cash.

The migration `20261218050000_cashier_itemized_expenses.sql` adds item
quantities, units, and unit prices to cashier expenses. It also lets a cashier
record multiple petty-cash items in one transaction and increase branch stock
for selected products.

Apply `20261224060000_sales_funded_petty_expenses.sql` before deploying the
updated admin and cashier apps. Petty-cash expenses are funded from sales and
included once in report operating expenses; recording them does not require or
change a separate petty-cash balance. Expenses can make the report's estimated
cash available negative. The admin app no longer offers top-ups, but retains
historical reimbursements for reference. Deploy the updated cashier app to every
device: older versions may still display the obsolete balance and misinterpret
the updated expense function's return value. Older admin versions may still offer
top-ups, so replace those deployments as well.

Apply `supabase/migrations/20261224020000_separate_admin_recipes.sql` before
deploying the updated admin app. It copies existing recipes into a separate admin
recipe set; existing cashier links stay unchanged. With the combined-stock
migration above, both lists control material stock deductions. Admin
recipes are editable in **Product Recipes** or via **Manage admin recipe** on a
product card. Both sets support branch-specific overrides of all-branches entries.
The saved recipes list shows the effective recipes for the selected scope; use
**Edit recipe** to load one into the editor without losing other drafts. Saved
recipes and individual materials can be removed from their own scope; removing a
branch override restores its all-branches recipe when one exists.

Admin ingredient usage is calculated from sales and the current admin recipes;
editing a recipe therefore recalculates past usage. Cancelled orders and unpaid
pending takeaways are excluded. Set each raw material's stock unit in Products &
Stock. Batch saves are applied one product at a time; if a save fails, the editor
reports which products were saved and retains the remaining drafts for correction
or retry.

In **Products & Stock**, select a saved category to see its existing products,
or choose **Add a new category** and enter a new product. Categories are saved
with products. **Purchases / GRN** lets users select only existing catalog
categories and products; manage their names in Products & Stock.
Apply `supabase/migrations/20261224030000_allow_catalog_categories_in_grns.sql`
to allow GRNs to save products from all catalog categories, not just Shorteats
and Raw Materials.

## Pending takeaway orders

Apply all prerequisite migrations, including the recipe stock-deduction fix
`supabase/migrations/20261220030000_fix_recipe_stock_deduction.sql`, then apply
`supabase/migrations/20261223010000_pending_takeaway_orders.sql` before deploying
the updated cashier and admin apps. Both Day End and Reports depend on the new
database column. Test the migration and stock flows in a staging database first.

In takeaway mode, **Place unpaid order** reserves stock immediately and opens an
unpaid receipt. Use **Pending orders** beside History to select the order and
collect payment; completing it does not deduct stock again. Unpaid orders are
excluded from sales until settlement. If a network error leaves the result
uncertain, check pending orders or History before retrying.

Apply `supabase/migrations/20261220040000_franchise_royalty_workflow.sql` to add
franchise royalty schedules and the payment approval workflow. Admins can set a
daily, weekly, or monthly payment frequency. Franchise admins can review sales and
dues for business-date ranges and submit payment records; dues are marked paid
only after an admin approves the request.

Apply `supabase/migrations/20261220050000_daily_expenses_and_employees.sql` to
enable expense records. The Expenses page records a description and amount for
the selected branch and date, and these expenses appear in Profit & Loss.
The employee salary workflow has been removed; existing employee and salary
records remain in the database but are excluded from expense history and reports.

The shop business day runs from 3:00 PM through 3:00 AM Sri Lanka time. The
opening date labels the business day; timestamped daily totals include the
3:00 PM–3:00 AM window (start inclusive, closing boundary exclusive). The migration
`supabase/migrations/20261220080000_business_day_window.sql` applies this date
logic to Day End records and date defaults.
