# Finance API

Finance officer operations, mounted at `/finance`. Access: `admin` and
`finance_officer` roles (session auth). Page routes render EJS views with the
finance layout; API-ish routes return JSON.

## Dashboard

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/dashboard` | Fiscal dashboard (live totals, recent activity) |

## Payments

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/payments/records` | Full payment ledger (filters: search, status, dates) |
| GET | `/finance/payments/pending` | Pending queue with verify actions |
| GET | `/finance/payments/verified` | Verified/completed payments |
| GET | `/finance/payments/overview` | Summary dashboard (totals, chart data, recent payments) |
| GET | `/finance/payments/reconciliation` | M-Pesa payments still `pending` without a receipt number (last 24h) |
| GET | `/finance/payments/manual-entry` | Manual payment form (`?student_id=N` prefills the student) |
| POST | `/finance/payments/manual-entry` | Records a manual payment (`student_id`, `fee_structure_id`, `amount`, `payment_method`, optional `receipt_number`, `notes`); receipt numbers are preserved in the description; stores as `completed` |
| POST | `/finance/payments/verify/:id` | Verifies a payment (`status` in body, normally `completed`); redirects back with flash |
| POST | `/finance/payments/bulk-verify` | Verifies multiple payments at once |
| GET | `/finance/students/search?q=` | Student autocomplete JSON — flat array `{id, name, student_id, email}`; queries under 2 characters return `[]` |

PDF receipts live on the global mount: `GET /payments/:paymentId/receipt`.

## Fee structures

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/fees` | Fee structure list (filters: academic year, semester) |
| GET/POST | `/finance/fees/create` | Create form / insert |
| GET/POST | `/finance/fees/edit/:id` | Edit form / update |
| POST | `/finance/fees/delete/:id` | Delete |

Fee fields: `name`, `description`, `amount`, `fee_type`
(`tuition|registration|library|laboratory|other`), `academic_year`,
`semester`, `due_date`, `is_active`.

## Student finance views

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/students/fee-statements` | Per-student fee statements |
| GET | `/finance/students/outstanding` | Outstanding balances |
| GET | `/finance/students/payment-history/:id` | One student's payment history |

## Invoices

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/invoices` | Invoice history (number, student, amount, status, due date) |
| GET | `/finance/invoices/generate` | Invoice builder (student select, fee structure, items, additional charges) |
| POST | `/finance/invoices/generate` | Creates the invoice. Body: `studentId`, `feeStructureId` (optional), `dueDate`, `notes`, `items[0][description|amount|quantity]`, `additionalCharges[n][description|amount|quantity]`, `action` (`save` = draft, `save_send` = sent). Numbering: `INV-<year>-<0001>` |
| GET | `/finance/invoices/:id` | Invoice document view (line items, totals, print, send) |
| POST | `/finance/invoices/:id/send` | Sends a draft invoice to the student (status `draft` → `sent`, creates a notification) |

Invoice statuses: `draft`, `sent`, `paid`, `void`.

## Reports

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/reports` | Report picker (types + fee-type filter) |
| GET | `/finance/reports/generate` | Generates a report. Query: `report_type` (`revenue_summary`, `fee_collection`, `outstanding_fees`, `payment_methods`), optional `format` (`csv`, `excel`, `pdf` — default HTML), plus filters `start_date`, `end_date`, `fee_type`, `department`, `academic_year`, `semester` |

## Profile

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/finance/profile` | Finance officer profile |