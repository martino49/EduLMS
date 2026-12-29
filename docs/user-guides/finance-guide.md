# Finance Officer Guide

Your walkthrough of the EduLMS finance portal. Sign in at `/auth/login` with
a finance officer account — you land on the fiscal dashboard. Admins can use
this portal too.

## Fiscal Dashboard

Live totals: revenue collected, pending amounts, transaction counts, and
recent activity.

## Payments

- **Payment Ledger** (`/finance/payments/records`) — every payment with
  filters (search, status, date range).
- **Pending Payments** (`/finance/payments/pending`) — queue of unverified
  payments; verify individually or in bulk.
- **Verified** (`/finance/payments/verified`) — completed/verified history.
- **Overview** (`/finance/payments/overview`) — summary stats, six-month
  revenue chart, recent payments.
- **Manual Entry** (`/finance/payments/manual-entry`) — record offline
  payments (cash, bank transfer, card). Student autocomplete searches as you
  type (min. 2 characters); optional receipt numbers are stored in the
  payment description. Manual entries are recorded as `completed`.
- **Reconciliation** (`/finance/payments/reconciliation`) — M-Pesa payments
  still `pending` without a receipt number (last 24 hours) that never
  received their STK callback.
- Every payment has a **PDF receipt** (`/payments/:id/receipt`).

## Fee Structures

`/finance/fees` — create, edit, and delete fee structures: name, amount,
type (tuition, registration, library, laboratory, other), academic year,
semester, due date, active flag. Students see active fees when paying.

## Students

- **Fee statements** (`/finance/students/fee-statements`)
- **Outstanding balances** (`/finance/students/outstanding`)
- **Payment history** (`/finance/students/payment-history/:id`)
- Student search API for tooling: `/finance/students/search?q=` (JSON).

## Invoices

- **Generate** (`/finance/invoices/generate`) — pick a student and fee
  structure, adjust line items, add additional charges, set a due date, then
  **Save draft** or **Save & Send**. Invoice numbers are automatic
  (`INV-<year>-<sequence>`).
- **History** (`/finance/invoices`) — all invoices with status
  (draft/sent/paid/void), amounts, due dates.
- **Invoice view** (`/finance/invoices/:id`) — printable document with line
  items and totals; drafts can be **sent** to the student (they receive a
  notification).

## Reports

`/finance/reports` — four report types (revenue summary, fee collection,
outstanding fees, payment methods) with date/fee-type/department/year/
semester filters. Export as **HTML, CSV, Excel, or PDF** via the `format`
parameter.

## Profile

`/finance/profile` — your finance officer profile.

## Tips

- Verify M-Pesa payments only after the callback marks them completed, or use
  reconciliation to chase stuck ones.
- Deleting a fee structure referenced by payments is blocked with a friendly
  error — deactivate instead.
- Invoices in `sent` status notify the student automatically.