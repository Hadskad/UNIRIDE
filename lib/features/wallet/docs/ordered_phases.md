Set these on the Render API service:

FLW_SECRET_KEY=FLWSECK_TEST_OR_LIVE_KEY
FLW_SECRET_HASH=bjbsjnjbahsbhhajshsbhbnjsinainahbshbknajb
UNIRIDE_PUBLIC_API_BASE_URL=https://your-api-service-url
FLW_REDIRECT_URL=https://your-api-service-url/payments/flutterwave/redirect
MIN_DEPOSIT_NGN=100
MAX_DEPOSIT_NGN=20000
For Phase 4/checkout creation, the critical ones are:

FLW_SECRET_KEY
FLW_REDIRECT_URL
or, if you do not set FLW_REDIRECT_URL, then set:

UNIRIDE_PUBLIC_API_BASE_URL
because the backend derives:

/payments/flutterwave/redirect
from it.

Also make sure the Flutter app itself is built/run with the API base URL:



# Wallet Deposit Ordered Implementation Phases

This document breaks `implementation_plan.md` into implementation phases that should be followed in order. The goal is to make the wallet top-up/deposit button functional while preserving production-grade security, consistency, and auditability.

## Phase 0 - Flutterwave And Environment Preparation

Complete the manual setup required before writing live payment code.

### Tasks

- Complete Flutterwave business profile, KYC, settlement account, and live transaction approval.
- Copy Flutterwave test and live API keys from the dashboard.
- Keep `FLW_SECRET_KEY` backend-only. Do not put it in Flutter code.
- Configure Flutterwave webhook URL:
  - `https://api.uniride.app/webhooks/flutterwave`
- Configure a random Flutterwave webhook secret hash and store the same value in backend environment variables.
- Enable the first supported payment methods for UniRide Nigeria:
  - `card`
  - `banktransfer`
  - `ussd`
- Configure environment variables:
  - `NODE_ENV`
  - `FLW_SECRET_KEY`
  - `FLW_PUBLIC_KEY`
  - `FLW_WEBHOOK_SECRET_HASH`
  - `APP_BASE_URL`
  - `FLW_REDIRECT_URL`
  - `MIN_DEPOSIT_NGN`
  - `MAX_DEPOSIT_NGN`

### Exit Criteria

- Flutterwave test credentials are available to the backend.
- Webhook secret hash is configured in both Flutterwave and backend env.
- No Flutterwave secret exists in the Flutter app or repository.

## Phase 1 - Backend Wallet Foundation

Build the trusted backend foundation before connecting the Flutter UI.

### Tasks

- Set up the backend stack with Firebase Admin SDK and Firestore access.
- Add Firebase ID token authentication middleware.
- Create wallet-related Firestore collections:
  - `wallets/{userId}`
  - `wallet_transactions/{txId}`
  - `wallet_ledger/{ledgerId}`
- Define wallet fields:
  - `availableBalance`
  - `pendingBalance`
  - `totalDeposited`
  - `totalSpent`
  - `totalWithdrawn`
  - `currency`
  - `updatedAt`
- Define deposit transaction fields:
  - `type: deposit`
  - `direction: credit`
  - `amount`
  - `currency: NGN`
  - `status: pending`
  - `credited: false`
  - `provider: flutterwave`
  - `txRef`
  - `flutterwaveTransactionId`
  - `paymentLink`
  - timestamps and failure fields
- Add server-side Firestore security posture:
  - Flutter client may read its own wallet and wallet transaction data.
  - Flutter client must never write wallet balances, transactions, or ledger entries.

### Exit Criteria

- Backend can authenticate a Firebase user from an ID token.
- Wallet data model is available.
- Wallet balance writes are backend-only.

## Phase 2 - Deposit Initiation Endpoint

Implement the first functional backend API used by the deposit button.

### Tasks

- Add `POST /wallet/deposit/initiate`.
- Read the authenticated user ID from Firebase auth middleware, not from the request body.
- Accept only the requested amount from Flutter.
- Validate:
  - user is authenticated
  - amount is numeric
  - amount is at least `MIN_DEPOSIT_NGN`
  - amount is not greater than `MAX_DEPOSIT_NGN`
  - currency is `NGN`
  - user is allowed to deposit
- Add rate limiting for deposit initiation.
- Generate an idempotent, unique transaction reference:
  - `UNIRIDE_DEP_{userId}_{timestamp}_{random}`
- Create a `wallet_transactions` record with `status: pending` and `credited: false`.

### Exit Criteria

- Calling the initiate endpoint creates one pending deposit for the authenticated user.
- Invalid amounts and unauthenticated requests are rejected.
- Deposit transaction references are unique and traceable.

## Phase 3 - Flutterwave Hosted Checkout Creation

Connect the deposit initiation endpoint to Flutterwave Standard checkout.

### Tasks

- From `POST /wallet/deposit/initiate`, make a server-side request to Flutterwave to create a payment.
- Send Flutterwave:
  - `tx_ref`
  - `amount`
  - `currency: NGN`
  - backend redirect URL
  - customer email, name, and phone number when available
  - payment customizations for UniRide wallet funding
  - metadata with `userId` and `purpose: wallet_deposit`
- Restrict payment options initially to:
  - `card`
  - `banktransfer`
  - `ussd`
- Store the returned Flutterwave payment link on the pending transaction.
- Return to Flutter:
  - `success`
  - `txRef`
  - `paymentLink`

### Exit Criteria

- Initiating a valid deposit returns a Flutterwave hosted checkout link.
- The pending transaction stores the same `txRef` and payment link returned to Flutter.
- Flutterwave secret key is used only by the backend.

## Phase 4 - Flutter Deposit UI Flow

Wire the existing wallet top-up/deposit button to the backend and hosted checkout.

### Tasks

- Connect the wallet deposit button to a deposit amount input flow.
- Validate the amount in Flutter for immediate user feedback.
- Call `POST /wallet/deposit/initiate` with the amount.
- Open the returned `paymentLink` using `url_launcher` or an external browser/custom tab.
- Show clear UI states:
  - entering amount
  - creating checkout
  - opening payment
  - confirming deposit
  - pending
  - failed
  - funded
- Do not update the wallet balance locally after opening checkout.

### Exit Criteria

- User can tap Deposit, enter an amount, and open Flutterwave checkout.
- The Flutter app does not credit the wallet directly.
- UI handles checkout creation failures cleanly.

## Phase 5 - Redirect And Deep Link Handling

Return the user from Flutterwave to UniRide and start verification.

### Tasks

- Add backend redirect handler:
  - `GET /payments/flutterwave/redirect`
- Read Flutterwave redirect query params:
  - `status`
  - `tx_ref`
  - `transaction_id`
- Redirect to an app deep link or app link:
  - `uniride://deposit-result?...`
  - or `https://uniride.app/deposit-result?...`
- Configure Flutter deep link/app link handling.
- When Flutter receives the redirect result, call backend verification.
- Always verify with the backend even when redirect status is successful.

### Exit Criteria

- Flutterwave can redirect back after checkout.
- Flutter app receives `tx_ref` and `transaction_id`.
- Deposit confirmation begins from the app after redirect.

## Phase 6 - Central Deposit Confirmation Function

Create the shared, idempotent backend function that actually decides whether value can be given.

### Tasks

- Implement a central function similar to:
  - `confirmDeposit({ txRef, transactionId })`
- Load the pending deposit by `txRef`.
- Verify the payment with Flutterwave by `transactionId` when present, otherwise by `txRef`.
- Validate Flutterwave response:
  - status is `successful`
  - `tx_ref` matches the local deposit
  - currency is `NGN`
  - paid amount is at least the expected deposit amount
- Return `pending` or equivalent status when Flutterwave has not confirmed success.
- Mark mismatches as failed or `review_required`, depending on severity.

### Exit Criteria

- Both app verification and webhook processing can reuse the same confirmation logic.
- No wallet credit can happen without server-side Flutterwave verification.
- Wrong amount, wrong currency, or wrong transaction reference cannot credit a wallet.

## Phase 7 - Wallet Credit Transaction And Ledger

Make the successful deposit credit atomic and auditable.

### Tasks

- Inside `confirmDeposit`, use a Firestore transaction.
- Re-read the deposit document inside the Firestore transaction.
- Re-read or create the user wallet inside the same transaction.
- If `credited == true`, return safely without crediting again.
- Calculate:
  - `balanceBefore`
  - `balanceAfter`
- Update `wallets/{userId}`:
  - increment `availableBalance`
  - increment `totalDeposited`
  - update `updatedAt`
- Update the deposit transaction:
  - `status: successful`
  - `credited: true`
  - `flutterwaveTransactionId`
  - `verifiedAt`
  - `creditedAt`
- Create a `wallet_ledger` entry recording the balance movement.

### Exit Criteria

- Wallet credit, transaction status update, and ledger write succeed or fail together.
- Duplicate verification calls and duplicate webhooks do not double-credit.
- Successful deposits are auditable from transaction and ledger records.

## Phase 8 - Immediate Verification Endpoint

Expose deposit confirmation to the Flutter app after redirect.

### Tasks

- Add `POST /wallet/deposit/verify`.
- Authenticate the user.
- Accept:
  - `txRef`
  - `transactionId`
- Find the deposit by `txRef`.
- Confirm the deposit belongs to the authenticated user.
- Call `confirmDeposit({ txRef, transactionId })`.
- Return:
  - `success`
  - `status`
  - updated wallet balance when successful
  - pending message when still being confirmed

### Exit Criteria

- Flutter can verify a returned checkout payment.
- A user cannot verify or inspect another user's deposit.
- Wallet balance is only returned after backend confirmation.

## Phase 9 - Wallet Balance Read Model

Make the wallet screen show the backend-controlled balance.

### Tasks

- Use a real-time Firestore listener on:
  - `wallets/{uid}`
- Alternatively expose and consume `GET /wallet/me`.
- Display backend wallet values only.
- Keep pending and failed deposit states separate from the confirmed available balance.

### Exit Criteria

- When the backend credits a wallet, the wallet screen updates from backend data.
- The app never treats a client-side value as the source of truth for money.

## Phase 10 - Flutterwave Webhook Backup

Add webhook handling as the production safety net.

### Tasks

- Add `POST /webhooks/flutterwave`.
- Read the raw webhook request when needed for verification.
- Validate Flutterwave webhook secret hash.
- Extract `transaction_id` or `tx_ref`.
- Call `confirmDeposit({ txRef, transactionId })`.
- Return `200` for already-processed successful deposits.
- Do not trust the webhook payload alone; verify with Flutterwave before crediting.

### Exit Criteria

- Deposits still complete when the app closes after payment.
- Duplicate webhooks are harmless.
- Webhook requests without valid secret hash are rejected.

## Phase 11 - Error Handling And Pending States

Handle real payment edge cases without giving value incorrectly.

### Tasks

- If user pays but app closes, rely on webhook.
- If webhook is delayed, app verification handles it.
- If verification temporarily fails, show:
  - `Deposit pending. We'll update your wallet once confirmed.`
- If Flutterwave says failed, mark transaction failed.
- If Flutterwave says successful but validation fails, mark as `review_required`.
- Keep user-facing errors clear and avoid exposing provider secrets or raw internals.

### Exit Criteria

- Common payment interruptions resolve without manual balance edits.
- Failed, pending, successful, and review-required states are distinct.
- Users are never shown "wallet funded" before backend verification succeeds.

## Phase 12 - Production Reliability

Add the systems needed for scale and operational confidence.

### Tasks

- Add rate limits:
  - initiate deposit: about 5 per minute per user/IP
  - verify deposit: about 10 per minute per user/IP
  - webhook: validate signature instead of normal user rate limit
- Add structured logging for:
  - initiation
  - checkout creation
  - verification
  - webhook processing
  - crediting
  - validation mismatches
- Add monitoring and error alerts.
- Add a reconciliation job:
  - find pending deposits older than 2 minutes
  - verify with Flutterwave
  - credit successful deposits
  - mark failed or abandoned deposits later
- Queue slow optional work:
  - push notifications
  - emails
  - analytics
  - admin dashboard updates
- Add pending deposit cleanup policy.

### Exit Criteria

- Temporary provider/API failures can be recovered by reconciliation.
- Operational issues are visible through logs and alerts.
- Verification endpoints remain lightweight under load.

## Phase 13 - Admin And Financial Reconciliation

Build the internal money visibility needed before relying on wallet deposits in production.

### Tasks

- Add an admin view or report showing:
  - total wallet balances
  - total successful deposits
  - pending deposits
  - failed deposits
  - Flutterwave transaction ID
  - `tx_ref`
  - user
  - amount
  - date
  - status
  - `credited`
- Add daily reconciliation:
  - sum successful Flutterwave deposits
  - compare with credited wallet deposits
  - compare with Flutterwave collection balance and settlements
- Treat wallet balances as internal liabilities that must match collected funds.

### Exit Criteria

- Finance/admin users can inspect deposit status and wallet credit status.
- Daily reconciliation can detect mismatches between Flutterwave and UniRide wallet records.

## Phase 14 - Testing

Validate correctness, edge cases, and concurrency before live launch.

### Tasks

- Use Flutterwave test keys.
- Test:
  - successful card deposit
  - failed payment
  - cancelled payment
  - app closed after payment
  - webhook before app verify
  - app verify before webhook
  - duplicate webhook
  - duplicate verification calls
  - wrong amount
  - wrong currency
  - wrong `tx_ref`
  - expired pending transaction
  - multiple deposits at the same time
- Load test backend consistency:
  - 100 concurrent deposit initiations
  - 1000 wallet reads
  - webhook burst simulation

### Exit Criteria

- Duplicate callbacks do not double-credit.
- Invalid provider responses do not credit.
- Concurrent deposits produce correct final balances and ledger records.

## Phase 15 - Deployment And Live Readiness

Move from test mode to production only after backend, Flutterwave, and app checks pass.

### Tasks

- Backend:
  - HTTPS enabled
  - production env vars configured
  - Flutterwave live secret key added only to backend
  - webhook URL public and reachable
  - rate limiting enabled
  - request logging enabled
  - error tracking enabled
  - admin alerts enabled
- Flutterwave dashboard:
  - live mode approved
  - KYC completed
  - settlement bank or F4B wallet configured
  - live API keys copied to backend only
  - webhook URL configured
  - webhook secret hash configured
  - payment methods enabled
- Flutter app:
  - deposit screen complete
  - amount validation complete
  - payment link opens correctly
  - deep link/app link works
  - verify endpoint called after redirect
  - wallet balance stream updates
  - pending state handled
  - failed state handled
- Run test transactions.
- Run one small live transaction before broad release.

### Exit Criteria

- Test mode end-to-end deposit flow passes.
- Live small-value deposit flow passes.
- Monitoring, reconciliation, and support visibility are in place.

## Required Phase Order

Follow the phases in this exact order:

1. Phase 0 - Flutterwave And Environment Preparation
2. Phase 1 - Backend Wallet Foundation
3. Phase 2 - Deposit Initiation Endpoint
4. Phase 3 - Flutterwave Hosted Checkout Creation
5. Phase 4 - Flutter Deposit UI Flow
6. Phase 5 - Redirect And Deep Link Handling
7. Phase 6 - Central Deposit Confirmation Function
8. Phase 7 - Wallet Credit Transaction And Ledger
9. Phase 8 - Immediate Verification Endpoint
10. Phase 9 - Wallet Balance Read Model
11. Phase 10 - Flutterwave Webhook Backup
12. Phase 11 - Error Handling And Pending States
13. Phase 12 - Production Reliability
14. Phase 13 - Admin And Financial Reconciliation
15. Phase 14 - Testing
16. Phase 15 - Deployment And Live Readiness

## Non-Negotiable Production Rules

- Flutter must never credit the wallet.
- Flutterwave secret key must never be exposed to Flutter or committed to Git.
- Redirect status and webhook payloads must never be trusted without backend verification.
- Wallet crediting must be idempotent.
- Wallet crediting must happen in a Firestore transaction.
- Every successful balance movement must have a ledger entry.
- `tx_ref`, amount, currency, and status must be validated before value is given.
