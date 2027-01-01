# Payments API

Payment processing and retrieval. Two surfaces: the global `/payments`
JSON mount (used by pages, the student portal and Daraja) and the finance
officer operations on the `/finance` mount (documented in
[Finance API](finance.md)).

## Payment record fields

`id`, `student_id`, `fee_structure_id`, `amount` (decimal),
`payment_method` (`M-Pesa`, `cash`, `bank_transfer`, `card`),
`status` (`pending`, `completed`, `failed`, `cancelled`),
`transaction_reference`, `mpesa_receipt`, `checkout_request_id`,
`description` (manual entries keep the receipt number here),
`verified_by`, `verified_at`, `payment_date`, `created_at`.

## `/payments` mount (JSON API)

| Method | Path | Roles | Behavior |
| --- | --- | --- | --- |
| POST | `/payments/process-mpesa` | student | Initiates an STK Push for a fee structure; creates a `pending` payment row |
| POST | `/payments/mpesa-callback` | (Daraja) | Receives the STK result callback; `ResultCode 0` marks the payment `completed` and stores `mpesa_receipt` |
| GET | `/payments/history` | authenticated | Payment history JSON |
| GET | `/payments/stats` | admin, finance | Aggregated payment statistics |
| GET | `/payments/:paymentId/verify` | admin, finance | Verification endpoint (manual verification is normally done via `POST /finance/payments/verify/:id`) |
| GET | `/payments/:paymentId/receipt` | authenticated | **PDF receipt** download (PDFKit) |
| GET | `/payments/:id` | authenticated | Single payment as JSON |

Route ordering note: literal paths (`/history`, `/stats`) are registered
before the `/:id` catch-all so they are never shadowed. Student payment lists
live in the student portal (`/student/payments`, `/student/payments/outstanding`).

## Callback contract (Daraja)

`POST /payments/mpesa-callback` receives the standard Daraja body:

```json
{
  "Body": {
    "stkCallback": {
      "MerchantRequestID": "...",
      "CheckoutRequestID": "...",
      "ResultCode": 0,
      "ResultDesc": "The service request is processed successfully.",
      "CallbackMetadata": { "Item": [ { "Name": "MpesaReceiptNumber", "Value": "..." }, ... ] }
    }
  }
}
```

`mpesaService.handleCallback()` matches on `CheckoutRequestID`, updates the
payment, and logs raw callbacks to `mpesa_callbacks` (failures also to
`mpesa_errors`).

## Student payment flow

1. `/student/payments` — fee balances and payment history.
2. `/student/payments/make` — choose fee structure, enter M-Pesa phone.
3. `POST /student/payments/pay` → STK push (see
   [M-Pesa Integration](../mpesa-integration.md)).
4. `/student/payments/success` — confirmation page.
5. `/student/payments/invoice/:paymentId` — printable payment invoice.
6. `/student/payments/fee-statement` — full fee statement.

## Finance operations (summary)

Full details in [Finance API](finance.md): payment ledger
(`/finance/payments/records`), pending/verified queues, overview dashboard
(`overview`), manual entry (GET/POST), individual and bulk verification, and
the M-Pesa reconciliation page.