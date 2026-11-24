# Wallet Test Guide

Automated tests are necessary but do not replace staging checks against real Firebase, Flutterwave test-mode, notification, camera, and weak-network behavior.

## Automated gate

Run these checks for every pull request:

```powershell
flutter analyze
flutter test

Set-Location server
npm ci
npm run check:wallet-only
npm audit --omit=dev --audit-level=high
npm test

Set-Location ../functions
npm ci
npm test

Set-Location ../payout-gateway
npm ci
npm test
```

Run Firestore rules tests with the emulator before deploying rules:

```powershell
Set-Location server
npm run test:wallet-activity-rules
```

## Staging test identities

Use dedicated staging accounts and test funds only:

- one approved driver with a QR profile and payout account;
- one student with a provisioned wallet;
- one unapproved/disabled driver;
- one account with a locked or near-lockout PIN state;
- an operator identity for wallet administration.

Never reuse production credentials, Firebase service accounts, provider secrets, or real customer records.

## Required wallet scenarios

### Authentication and provisioning

1. Sign in as a new student and verify the wallet is provisioned once.
2. Create a Driver account in the mobile app; verify the rider claim, wallet, payment receipt, and withdrawal access are available immediately after registration returns.
3. Sign out and switch accounts; verify cached wallet, activity, QR, and popup acknowledgement state never crosses users.

### Deposit

1. Start a test-mode deposit and complete the provider flow.
2. Confirm one wallet credit, one ledger/journal result, and one activity item.
3. Repeat the redirect/webhook and verify the balance is not credited twice.
4. Close the app during provider checkout, reopen it, and verify recovery reaches the authoritative result.
5. Exercise provider failure and pending/unknown results; the UI must never claim success before server confirmation.

### Scan-to-pay

1. Load a valid QR profile and verify driver name and plate suffix.
2. Pay the minimum, normal, and maximum allowed amount; verify the server-authoritative ₦10 service charge.
3. Enter a wrong PIN until lockout, then test expiry/reset behavior.
4. Interrupt the response after submission and retry with the same payment intent ID; confirm exactly one debit/credit and the stored receipt is returned.
5. Attempt self-payment, disabled-driver payment, invalid QR/payment code, insufficient funds, and out-of-range amounts.
6. Confirm both student and driver activity views show the correct counterparty snapshot, amount, time, and transaction ID.

### Driver confirmation and activity

1. Cold-open the driver app after a payment and verify the shared balance and unified activity listeners start immediately.
2. Confirm cached values render as non-authoritative until the first server-confirmed snapshot.
3. Confirm the latest-transaction popup uses the same activity stream as history.
4. Dismiss the popup, remount Home, and verify acknowledged rows do not reappear while newer rows do.
5. Add a payment during dismissal and verify it remains unread for the next popup.
6. Disable/re-enable connectivity and verify listeners converge without duplicate subscriptions.

### Withdrawal

1. Create/update the encrypted payout account and request a valid withdrawal.
2. Verify wallet locking, asynchronous dispatch, provider callback, terminal state, balance, and activity projection.
3. Interrupt each stage and verify pending-withdrawal recovery retries with bounded backoff and only one in-flight recovery.
4. Repeat a request with the same idempotency key and verify no duplicate debit or provider transfer.
5. Test insufficient balance, daily limits, disabled withdrawals, gateway unavailability, provider rejection, and funds return.

### Account deletion and FCM

1. Verify deletion returns `WALLET_ACCOUNT_NOT_EMPTY` while any balance, active withdrawal, or pending deposit checkout exists.
2. With an empty wallet, verify the QR profile is disabled, reusable payout details, notification tokens, and wallet PIN credentials are removed, Auth is deleted, and immutable financial records remain.
3. Interrupt the deletion saga and verify the worker resumes it idempotently.
4. Register the same FCM token repeatedly, rotate it, exceed the device limit, and delete it; verify no raw token is used as a document ID.
5. Deny notification permission and confirm login, cold start, scanning, payment, and withdrawal still work.

## Weak-network and lifecycle tests

Repeat deposit recovery, QR payment, driver confirmation, and withdrawal recovery under high latency, packet loss, offline/online transitions, app background/resume, and process restart. Verify:

- no double money movement;
- no false success screen;
- committed HTTP receipts update the UI immediately;
- cache is clearly reconciled by server-confirmed listeners;
- retries are bounded and do not create request storms;
- only one balance listener and one activity listener exist per signed-in user.

## Load and promotion gate

Run payment and driver-confirmation load tests against staging with production-like indexes and service sizing. Measure at least p50, p95, p99, error rate, Firestore contention/retries, API saturation, worker lag, and provider-gateway errors. Include a burst profile, not only a daily average.

Do not promote if any financial invariant fails, an idempotency mismatch occurs, the worker heartbeat is stale, the deep health endpoint is degraded, or agreed latency/error targets are missed.

# SMS-verified Driver authentication

Driver registration tests must run at three levels:

- `flutter analyze` and `flutter test` cover client ordering, callback handling, OTP validation, consent, fail-closed password recovery, and resumable setup.
- `cd functions && npm test` covers build gating, signed attempts, exact linked-phone/provider admission, atomic wallet/payment/profile provisioning, claims retries, recovery eligibility, and cancellation fencing.
- Staging physical-device tests cover Play Integrity/reCAPTCHA, Android auto-retrieval, iOS APNs/reCAPTCHA, resend/throttling, interruption recovery, and the full financial regression matrix in `project_docs/driver-registration-rollout.md`.

Use only Firebase Console fictional phone numbers for automated/staging SMS cases. Never commit a number/code pair. The Authentication emulator does not send SMS; configure the app/test harness to use the emulator before any Auth instance is used, and supply the emulator code documented by Firebase. App Check remains monitor-only.

Run the checked-in cross-emulator registration test from the repository root:

```bash
firebase emulators:exec --only auth,firestore \
  --project demo-uniride-phone-auth \
  "npm --prefix functions run test:emulator"
```

It creates the alias/password user, retrieves the emulator-generated SMS code, links the phone credential to the same UID, and runs the real registration core against Firestore/Auth emulators. The assertions cover the rider profile, zero wallet, payment profile, schema-v2 identity, active operation, and rider claim.
