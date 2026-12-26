# Driver Withdrawal Implementation Phases

This plan implements `driver-withdrawal-flow.md` against Flutterwave's current payout guidance.

Verified Flutterwave behavior:

- Bank payouts are asynchronous and must be verified by webhook, callback, or status lookup.
- Current direct-transfer requests use an access token, `callback_url`, `reference`, `payment_instruction`, `X-Trace-Id`, and `X-Idempotency-Key`.
- Webhooks should be verified with `flutterwave-signature` HMAC-SHA256; legacy `verif-hash` is still supported by UniRide for older Flutterwave payloads.
- Nigerian bank account names are resolved through `/v3/accounts/resolve`.
- Nigerian bank lists are fetched through `/v3/banks/NG`.

Official docs consulted:

- https://developer.flutterwave.com/docs/bank-transfer
- https://developer.flutterwave.com/docs/making-a-transfer
- https://developer.flutterwave.com/docs/webhooks
- https://developer.flutterwave.com/v3.0.0/docs/bank-account-verification-1
- https://developer.flutterwave.com/v3.0/reference/get-all-banks

## Phase 0 - Flutterwave And Environment

- Configure backend-only environment variables:
  - `FLW_CLIENT_ID`
  - `FLW_CLIENT_SECRET`
  - `FLW_SECRET_KEY`
  - `FLW_WEBHOOK_SECRET_HASH`
  - `FLW_TRANSFER_CALLBACK_URL`
  - `FLW_TRANSFER_API_BASE_URL`
  - `FLW_IDP_BASE_URL`
  - `WALLET_BANK_ACCOUNT_ENCRYPTION_KEY`
  - `MIN_WITHDRAWAL_NGN=500`
  - `MAX_WITHDRAWAL_NGN=20000`
  - `DAILY_WITHDRAWAL_LIMIT_NGN=50000`
- Confirm Flutterwave payout access, sufficient payout balance, IP whitelist requirements, and webhook/callback URL.
- Keep all Flutterwave secrets and the bank-account encryption key out of Flutter code.

## Phase 1 - Backend Data Model

- Add `pendingWithdrawalBalance` to `wallets/{driverId}`.
- Add backend-owned collections:
  - `driver_bank_accounts/{bankAccountId}`
  - `withdrawals/{withdrawalId}`
  - `withdrawal_idempotency/{driverId_clientRequestId}`
  - `withdrawal_daily_limits/{driverId_YYYYMMDD}`
- Add withdrawal ledger records in `wallet_ledger/{ledgerId}` for `withdrawal_lock`, `withdrawal_success`, and `withdrawal_reversal`.
- Allow clients to read their own safe withdrawal and bank-account summary records; block all client writes.

## Phase 2 - Bank Account Setup

- Implement:
  - `GET /banks/ng`
  - `POST /drivers/bank-accounts/resolve`
  - `POST /drivers/bank-accounts`
  - `GET /drivers/bank-accounts`
  - `DELETE /drivers/bank-accounts/:id`
- Resolve account names through Flutterwave before save.
- Re-resolve account details during save and require the confirmed name to match.
- Store only encrypted full account numbers server-side; return bank name, bank code, account name, account last four, verification state, and default state.

## Phase 3 - Withdrawal Request And Lock

- Implement `POST /wallet/withdrawals/request` for authenticated rider/driver accounts.
- Validate:
  - active driver payment profile
  - verified bank account
  - wallet PIN
  - minimum, maximum, and daily limits
  - sufficient `availableBalance`
  - no negative balance
  - no duplicate `clientRequestId`
- In one Firestore transaction:
  - decrease `availableBalance`
  - increase `pendingWithdrawalBalance`
  - create a `processing` withdrawal
  - create a `withdrawal_lock` ledger entry
  - persist idempotency and daily limit state

## Phase 4 - Flutterwave Transfer Dispatch

- After the lock commits, request a Flutterwave access token and call direct transfer.
- Send `callback_url`, `reference`, `payment_instruction`, `X-Trace-Id`, and `X-Idempotency-Key`.
- Store provider transfer ID, provider status, send timestamp, callback URL, and safe provider metadata.
- Keep the withdrawal `processing` until a terminal provider status is verified.

## Phase 5 - Webhook And Callback Finalization

- Extend `POST /webhooks/flutterwave` to route transfer events separately from deposit events.
- Verify webhook signature before processing.
- Find withdrawal by Flutterwave reference.
- Confirm provider transfer ID, amount, currency, and reference.
- Finalize once only:
  - successful transfer releases pending balance and increments `totalWithdrawn`
  - failed transfer reverses pending balance back to available balance
  - mismatches move the withdrawal to `review_required`

## Phase 6 - Reconciliation And Admin

- Add a withdrawal reconciler to the worker loop.
- Poll stale `processing` withdrawals with Flutterwave transfer status lookup.
- Add admin endpoints:
  - `GET /admin/withdrawals`
  - `POST /admin/withdrawals/:id/mark-review`
  - `POST /admin/withdrawals/:id/reverify`
  - `POST /admin/withdrawals/:id/return-funds`
- Recover a lost create response at most twice using the immutable original payload,
  reference, and Flutterwave idempotency key. Use a transactional lease to prevent parallel
  recovery calls, and move mismatches or exhausted recovery to `review_required`.
- Disable retries that create a new payout attempt. A verified terminal failure returns the
  full reserved amount and requires the driver to create a new withdrawal.

## Phase 7 - Flutter Driver UI

- Add a driver withdrawal service.
- Add bank setup, withdrawal request, PIN confirmation, and recent withdrawal history to the rider wallet.
- Show only driver-facing statuses:
  - `Processing`
  - `Successful`
  - `Failed`
- Show pending copy: "Withdrawal processing. Most bank transfers complete shortly."

## Acceptance Tests

- Bank list, account resolution, verified save, masked list, and delete.
- Encrypted full account number is never returned to Flutter.
- Withdrawal request rejects invalid auth, role, PIN, amount, daily limit, unverified bank, insufficient balance, and duplicate conflicting idempotency.
- Lock transaction atomically moves available balance to pending withdrawal balance and writes a ledger entry.
- Flutterwave direct-transfer payload matches the current docs.
- Webhook success finalizes once; failure reverses once; duplicate webhooks do not move money twice.
- Reconciliation finalizes stale successful transfers, reverses failed transfers, and marks suspicious records for review.
- Flutter UI renders masked bank accounts, validates amount and PIN, displays processing immediately, and never shows success before confirmation.
