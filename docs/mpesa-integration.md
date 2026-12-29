# M-Pesa Integration

EduLMS collects fees through the Safaricom Daraja **STK Push** (Customer
Business Online Payments). The integration lives in `app/services/mpesaService.js`
with HTTP entry points on the `/payments` and `/student/payments` mounts.

## 1. Daraja credentials

Create a Daraja app (LMS API product) at the Safaricom developer portal and
fill in `.env`:

| Variable | Meaning |
| --- | --- |
| `MPESA_CONSUMER_KEY` | App consumer key |
| `MPESA_CONSUMER_SECRET` | App consumer secret |
| `MPESA_BUSINESS_SHORTCODE` | Paybill/Till number (PartyB) |
| `MPESA_PASSKEY` | Lipa Na M-Pesa Online passkey |
| `MPESA_ENVIRONMENT` | `sandbox` (default) or `production` |
| `MPESA_CALLBACK_URL` | Public URL Daraja POSTs results to |

Base URLs: sandbox `https://sandbox.safaricom.co.ke`, production
`https://api.safaricom.co.ke`. Access tokens are obtained from the consumer
key/secret and cached by the service.

### Callback URL gotcha

The default in `.env.example` (`.../api/payment/mpesa/callback`) does **not**
match the real route. Set:

```
MPESA_CALLBACK_URL=https://your-domain.example/payments/mpesa-callback
```

In development, Daraja cannot reach `localhost` — tunnel it (e.g. ngrok) and
use the tunnel URL.

## 2. Payment flow

1. A student opens **Payments → Make a Payment** (`/student/payments/make`),
   picks a fee structure and enters their M-Pesa phone number.
2. The page POSTs to `/student/payments/pay`, which calls
   `mpesaService.initiateSTKPush(phone, amount, accountReference, description)`.
3. The service POSTs to `{baseURL}/mpesa/stkpush/v1/processrequest` with:
   - `BusinessShortCode` — the shortcode
   - `Password` — Base64 of `{shortcode}{passkey}{timestamp}`
   - `TransactionType` — `CustomerPayBillOnline`
   - `Amount`, `PartyA` (student phone), `PartyB` (shortcode), `PhoneNumber`
   - `CallBackURL` — `MPESA_CALLBACK_URL`
   - `AccountReference` — truncated to 12 characters (Daraja limit)
4. The student's phone receives an STK prompt; they enter their M-Pesa PIN.
5. A `payments` row is created with status `pending` and the
   `CheckoutRequestID` for correlation.
6. Daraja POSTs the result to the callback URL → `POST /payments/mpesa-callback`
   → `mpesaService.handleCallback()`:
   - `stkCallback.ResultCode == 0` → payment marked `completed`, M-Pesa
     receipt number stored, confirmation shown at
     `/student/payments/success`.
   - Non-zero `ResultCode` → payment marked `failed`; raw callbacks are kept
     in `mpesa_callbacks` and failures in `mpesa_errors` for debugging.

## 3. Manual and bank payments

Not every payment arrives through STK. Finance officers can:

- Record off-platform payments via **Payments → Manual Entry**
  (`/finance/payments/manual-entry`): student autocomplete (backed by
  `/finance/students/search?q=`), amount, method (`cash`, `bank_transfer`,
  `card`), optional receipt number. Receipt numbers are preserved in the
  payment description. Manual entries are stored as `completed`.
- Verify pending payments individually
  (`POST /finance/payments/verify/:id`) or in bulk (`bulk-verify`).
- Reconcile STK payments that never called back via
  **Payments → Reconciliation** (`/finance/payments/reconciliation`), which
  lists M-Pesa payments still `pending` without a receipt number.

Every payment can produce a PDF receipt at `GET /payments/:paymentId/receipt`.

## 4. Testing

- Sandbox: use Daraja test credentials and test phone numbers from the
  portal; amounts and prompts behave like production but no real money moves.
- Without any M-Pesa configuration the app still runs; STK initiation will
  fail with a clear error and manual entry remains available.
- Environment variables are read once at service construction — restart the
  server after changing `.env`.

## 5. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| STK prompt never arrives | Wrong shortcode/passkey, unreachable callback URL, or sandbox credentials against production (check `MPESA_ENVIRONMENT`) |
| Callbacks 404 | `MPESA_CALLBACK_URL` path wrong (must be `/payments/mpesa-callback`) or not publicly reachable |
| Payment stuck `pending` | Callback missed — reconcile from the Reconciliation page |
| `400 Invalid OAuth` | Consumer key/secret mismatch with the environment |