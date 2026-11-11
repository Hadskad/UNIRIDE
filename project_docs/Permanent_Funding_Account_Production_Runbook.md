# Permanent Funding Account — Production Runbook

This runbook covers the Flutterwave V4 static NGN virtual-account integration. The existing Flutterwave V3 one-time funding path remains independent and is the rollback-safe fallback.

## Runtime architecture

1. The authenticated student submits name, email, explicit privacy consent, and an 11-digit NIN or BVN to the DigiCamp API over TLS.
2. The API stores the provisioning identity and consent record, but never stores or logs the raw NIN/BVN. It creates a Flutterwave V4 customer, then a static NGN virtual account with `amount: 0`, `bank_code: 090567`, and an idempotency key.
3. The mobile app stores only approved account display details in platform encrypted storage.
4. Flutterwave sends `charge.completed` to `/webhooks/flutterwave`. The API validates the HMAC-SHA256 signature over the raw body, writes a minimal idempotent inbox record, and acknowledges it.
5. The worker retrieves the charge from Flutterwave, validates success, NGN currency, bank-transfer method, customer ownership, and limits, then posts the wallet, ledger, accounting journal, provider claim, remainder, and counters in one Firestore transaction.
6. A closed-window charge scan recovers events that were not delivered. Lease tokens, global provider-transaction claims, and deterministic financial IDs make processing safe across retries and multiple worker instances.

The provider contract follows Flutterwave's official [V4 bank-transfer guide](https://developer.flutterwave.com/v4.0.0/docs/pay-with-bank-transfer), [OAuth guidance](https://developer.flutterwave.com/v4.0.0/docs/authentication), [webhook requirements](https://developer.flutterwave.com/v4.0/docs/webhooks), [charge listing API](https://developer.flutterwave.com/v4/reference/charges_list), and [virtual-account lifecycle API](https://developer.flutterwave.com/v4.0/reference/virtual_accounts_put).

## Required configuration

Configure both API and worker with environment-matched credentials:

- `FLW_CLIENT_ID` and `FLW_CLIENT_SECRET`
- `FLW_IDP_BASE_URL=https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect`
- `FLW_V4_API_BASE_URL=https://developersandbox-api.flutterwave.com` in staging
- `FLW_V4_API_BASE_URL=https://f4bexperience.flutterwave.com` in production
- `FLW_WEBHOOK_SECRET_HASH` matching the Flutterwave dashboard secret
- `PFA_AUTO_CREDIT_MAX_NGN=20000`
- `PFA_DAILY_AUTO_CREDIT_MAX_NGN` set to the approved risk limit
- `PFA_MONTHLY_AUTO_CREDIT_MAX_NGN` set to the approved risk limit and not lower than the daily limit
- `PFA_PROVIDER_REQUESTS_PER_MINUTE=400`
- `PERMANENT_FUNDING_PROCESSING_MODE=auto`
- `PERMANENT_FUNDING_CONSENT_VERSION=pfa-privacy-v1`

Keep `PERMANENT_FUNDING_ACTIVATION_ENABLED=false` until all staging gates pass. Activation fails closed if either aggregate limit is absent or invalid. `PERMANENT_FUNDING_PROCESSING_MODE=hold_all` is the incident switch that keeps verified deposits in review without auto-crediting.

### Mandatory Flutterwave API-version gate

This repository intentionally keeps the existing V3 one-time funding flow while the permanent-account path uses V4. Flutterwave's current public FAQ says an account cannot use V3 and V4 APIs at the same time. Before enabling permanent funding in either environment, obtain written Flutterwave confirmation for the exact DigiCamp account/credential arrangement. If coexistence is not supported, use separately approved Flutterwave accounts/credentials or complete a separately reviewed V3-to-V4 migration. Do not enable the feature merely because both credential sets are present.

### Mandatory late-settlement deletion gate

Obtain Flutterwave's written maximum settlement horizon for a transfer initiated before a virtual account becomes inactive. The deletion saga currently deactivates the account, verifies that Flutterwave reports it inactive, scans and reconciles its successful charges, then purges account-display PII. Before production activation, either obtain confirmation that no additional charge can settle after that scan or approve and implement a delayed-purge quiet period based on Flutterwave's stated horizon. Keep activation disabled until this decision is closed; silently choosing a retention delay would affect both financial correctness and the user-facing deletion promise.

## Deployment order

1. Deploy Firestore rules, indexes, and TTL policies.
2. Deploy the API with activation disabled. Confirm `/health/deep` reports permanent funding disabled rather than degraded.
3. Deploy the worker and confirm fresh `wallet_worker_runtime` heartbeats for the `permanentFunding` job.
4. Configure the Flutterwave staging webhook and enable webhook retries.
5. Deploy the mobile build.
6. Set approved daily/monthly limits, then enable staging activation.
7. Complete the staging gates below.
8. Repeat the same sequence in production. Enable production activation only after API, worker, webhook, and monitoring checks are green.

## Staging release gates

- Create accounts with both NIN and BVN and confirm the same account is returned after app restart.
- Confirm the approved V3/V4 account and credential arrangement with Flutterwave, including that the V3 one-time flow remains operational while V4 static accounts are exercised.
- Confirm NIN/BVN does not appear in Firestore, logs, analytics, secure cache, error reporting, or API responses.
- Exercise an ambiguous provider timeout and verify reconciliation finds the existing account without creating another.
- Send successful deposits containing whole naira and fractional kobo; verify exact balance, carried remainder, ledger, journal balance, and duplicate-webhook idempotency.
- Confirm deposits above the per-transfer, daily, and monthly limits enter `review_required` and cannot be approved without an admin reason.
- Disable webhook delivery temporarily and confirm the charge scan recovers the payment.
- Suspend an account, verify provider status is inactive, and confirm the app hides its details. Exercise the audited replacement endpoint and create a new account version.
- Delete an account with a fractional remainder and verify explicit forfeiture consent, provider deactivation, late-charge reconciliation, and PII purge.
- Validate the approved late-settlement horizon with a transfer initiated immediately before deactivation; prove the deletion saga cannot purge PII before every such charge is durably queued or resolved.
- Run `npm test` in `server`, the Firestore emulator suites, `flutter analyze`, and `flutter test`.
- Run staged load and soak tests at expected peak and at least 5× peak while watching provider capacity, Firestore contention, worker lag, and API latency.

## Monitoring and alerts

Alert on:

- `/health/deep` degradation or stale wallet-worker heartbeat;
- permanent-funding deep-health failures, including missing OAuth configuration or a missing/failing `permanentFunding` worker job;
- oldest ready/retry webhook age, webhook retry growth, or expired processing leases;
- provisioning records stuck in `RECONCILING_CREATE` or `ACTION_REQUIRED` growth;
- charge-scan cursor age and scan failures;
- provider 401/403, 429, timeout, or 5xx rates;
- review queue age/count and approval audit failures;
- accounting imbalance, provider-claim conflict, or unexpected duplicate IDs;
- unusual deposit volume, velocity, fee variance, or daily/monthly limit pressure.

Logs must contain internal IDs and provider error codes only. Never log identity numbers, OAuth credentials, webhook secrets, full webhook payloads, or account numbers.

## Incident actions

- Provider instability: set `PERMANENT_FUNDING_ACTIVATION_ENABLED=false`; existing one-time funding remains available. Keep the worker running so already-created accounts and delayed payments reconcile.
- Verification or accounting concern: set `PERMANENT_FUNDING_PROCESSING_MODE=hold_all`. Do not stop webhook ingestion or charge scanning.
- Credential exposure: rotate the Flutterwave credentials and webhook secret, update both services, redeploy, then verify OAuth and signed webhook traffic.
- Stuck deposit: compare the Flutterwave charge with the customer index and deposit/claim records. Approve only through `POST /admin/permanent-funding/deposits/:chargeId/approve` with a 10–500 character reason.
- Compromised/reassigned account: use `POST /admin/permanent-funding/accounts/:uid/suspend` with a reason. Use `/replace` only after review; it deactivates the provider account and permits a new account version.

Do not manually edit wallet balances, deposit claims, remainder documents, accounting journals, or limit counters.
