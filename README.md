# React + Vite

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

The migration `20261218040000_cashier_grn_material_expenses.sql` enables
cashier GRNs and labels material expenses separately from petty-cash expenses.
Cashier GRNs add received quantities to branch stock in one database
transaction. The admin Profit & Loss report shows the calculation as total
sales minus total expenses (cost of goods sold, petty cash, material expenses,
and wastage) equals profit.

The migration `20261218050000_cashier_itemized_expenses.sql` adds item
quantities, units, and unit prices to cashier expenses. It also lets a cashier
record multiple petty-cash items in one transaction, deduct the combined total,
and increase branch stock for selected products.
