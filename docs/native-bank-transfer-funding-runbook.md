# Native bank-transfer funding runbook

## Scope and safety model

Phase 1 is Student-only, one-time NGN bank-transfer funding through Flutterwave Direct Charge. The public amount model remains whole naira. DigiCamp absorbs provider fees, so bank instructions are shown only when Flutterwave's `transfer_amount` exactly equals the requested amount.

Wallet credit is never based on the app callback or webhook payload. The worker verifies the transaction with Flutterwave, validates `tx_ref` and `NGN`, and credits the verified `data.amount`. `charged_amount` is retained only as provider audit data. One Flutterwave transaction ID can credit only one deposit.

## Required configuration

API and wallet worker:

- `FLW_SECRET_KEY`: Flutterwave v3 secret key.
- `FLW_SECRET_HASH`: webhook secret hash.
- `FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES=60`: explicit WAT offset for Flutterwave timestamps that omit a zone.
- `MIN_DEPOSIT_NGN=110` and `MAX_DEPOSIT_NGN=20000`, if overriding defaults.

API only:

- `DIRECT_BANK_TRANSFER_ENABLED=false` by default. This is the release kill switch.

Do not enable the flag until the Firestore indexes/rules and the API and worker releases are all healthy.

## Deployment order

1. Deploy Firestore rules and indexes. Wait until both new composite indexes report ready.
2. Deploy the wallet worker and confirm `/health/deep` reports a fresh worker whose `funding` job is healthy.
3. Deploy the API with `DIRECT_BANK_TRANSFER_ENABLED=false`.
4. Release the Flutter app. With the flag off, the native flow fails closed and the user can choose the existing hosted-checkout fallback.
5. In staging, enable the flag and run the acceptance matrix below.
6. Enable production for a small monitored window. Disable the flag immediately if instruction creation or provider verification is unhealthy; existing intents will continue reconciling in the worker.

## Acceptance matrix

- Exact amount: create instructions, transfer once, receive a webhook, verify, credit exactly once, and show the new balance.
- Lost app response: terminate the app after submitting; reopening must recover the same request and never create a second local request identity.
- Deterministic initiation rejection: a complete non-2xx API response clears the matching local draft so a corrected amount can be submitted; transport ambiguity retains it for safe recovery.
- Duplicate submit and duplicate webhook: only one intent, deposit, ledger credit, and provider-transaction claim.
- Poor network: cached bank details remain visible; an open funding screen automatically refreshes after offline-to-online reconnect.
- Initiation crash recovery: an intent whose server creation lease expires becomes `REVIEW_REQUIRED` without creating a second provider charge; a late verified payment can still settle it.
- Fee mismatch: if provider payable amount differs from requested amount, expose no usable instructions and set `REVIEW_REQUIRED`.
- Wrong transfer amount: credit the verified positive whole-NGN principal when it is within the maximum; retain requested and settled amounts for audit.
- Invalid provider identity, currency, or reference: no credit and `REVIEW_REQUIRED`.
- Expired account: app warns not to transfer; reconciliation continues for late provider confirmation.
- Unresolved after 48 hours: `REVIEW_REQUIRED`, never an automatic failure.
- Student without a real Firebase email: reject native funding and keep hosted checkout available.
- Shared webhook endpoint: a validly signed event for another merchant product is acknowledged and ignored rather than retained in the funding inbox.
- Account deletion: unresolved native deposits continue to fence deletion.

Run the transaction and security-rule acceptance suite against an isolated Firestore emulator before each release:

```powershell
cd server
npm run test:firestore-emulator
```

The command starts and stops its own emulator and must report both the rules suite and funding transaction integration suite passing.

## Monitoring and operations

Watch structured events:

- `funding_bank_transfer_instructions_created`
- `funding_bank_transfer_initiation_failed`
- `funding_webhook_processing_failed`
- `funding_reconcile_completed`
- `wallet_deposit_review_required`
- `wallet_deposit_credited`

Alert on a stale/failed `funding` worker job, repeated webhook retries, any provider-transaction conflict, and growth in `REVIEW_REQUIRED`. The admin deposit detail shows funding intent, method, requested/payable amount, expiry, provider ID, wallet impact, and ledger state. Reverify through the admin action; it uses the same idempotent server verification and settlement path.

Webhook inbox rows expire after 90 days through Firestore TTL. Funding intents, wallet transactions, provider transaction claims, and ledger entries are retained as financial audit records.

## Incident actions

- Instruction creation incident: set `DIRECT_BANK_TRANSFER_ENABLED=false`. Do not stop the worker.
- Worker incident: keep the API flag off until the worker is healthy. Webhooks return success only after durable inbox persistence, so queued events remain recoverable.
- Suspected duplicate credit: keep the feature off, inspect the provider transaction claim and the matching ledger/deposit, and do not issue a second manual credit.
- Provider amount/reference mismatch: leave the request in review and compare the Flutterwave verification result with the local intent and deposit before any manual accounting action.

