# Permanent Funding Account — Production Runbook

This runbook covers the Flutterwave V4 static NGN virtual-account integration. The existing Flutterwave V3 one-time funding path remains independent and is the rollback-safe fallback.

## Runtime architecture

1. The authenticated student submits name, email, explicit privacy consent, and an 11-digit NIN to the DigiCamp API over TLS.
2. The API creates a keyed, environment-scoped HMAC fingerprint of the NIN and atomically reserves it for one DigiCamp UID. It never stores or logs the raw NIN. It then creates a Flutterwave V4 customer and static NGN virtual account. BVN handling remains available only for compatibility with previously released clients and existing account lifecycles.
3. The mobile app stores only approved, non-secret account display details in its user-scoped device cache.
4. Flutterwave sends `charge.completed` to `/webhooks/flutterwave`. The API validates the HMAC-SHA256 signature over the raw body, writes a minimal idempotent inbox record, and acknowledges it.
5. The worker retrieves the charge from Flutterwave, validates success, NGN currency, bank-transfer method, customer ownership, and limits, then posts the wallet, ledger, accounting journal, provider claim, remainder, and counters in one Firestore transaction.
6. A closed-window charge scan recovers events that were not delivered. Lease tokens, global provider-transaction claims, and deterministic financial IDs make processing safe across retries and multiple worker instances.

Provisioning has a 20-second API request budget, a 25-second foreground UI budget, a 90-second safe-resume threshold, and a five-minute automated safety window. Network, timeout, and provider 5xx outcomes are retried only with the original idempotency key. The worker confirms virtual accounts by the original reference. At 25 seconds the app becomes non-blocking. At 90 seconds the user may re-enter the same NIN to resume the original reservation while the worker continues reconciling. At five minutes, an unresolved but non-conflicting request becomes `RETRY_REQUIRED` with `userAction=reenter_identity`; it does not enter manual review. The identity claim, reference, customer binding, and idempotency keys remain reserved throughout. `PROVISIONING_REVIEW` is reserved for concrete provider ownership or integrity contradictions. An uncertain request must never be converted to a fresh activation merely because it timed out. Records created by the previous API with a null recovery timestamp remain worker-recoverable after the legacy grace window, preventing both permanent stranding and rolling-deployment races.

Three provider configuration failures within one minute open the shared Firestore-backed activation circuit for one minute. The API and worker then stop attempting new provisioning calls and return a retryable service-unavailable outcome while deposit ingestion and reconciliation remain operational. A generic HTTP 409 is treated as uncertain until a reference lookup proves an exact match or an ownership mismatch.

A credit and a reviewed-deposit approval recheck customer ownership inside the wallet transaction. Customer and virtual account indexes bind the provider customer to one UID and account version. A late charge can use a historical binding after same-UID replacement. Conflicting or incomplete bindings stay in the webhook retry queue with `PFA_CUSTOMER_BINDING_CONFLICT`; investigate against provider evidence before releasing funds. Legacy current bindings can be checked against the current account and its virtual account index. An incomplete historical binding requires operator reconciliation before automatic credit.

Student profile completion atomically creates `users/{uid}` and the canonical zero-balance `wallets/{uid}` document. Permanent-funding activation fails closed with `PFA_WALLET_NOT_READY` when that wallet is absent, belongs to another UID, uses another currency, or has malformed core money fields. Account deletion also remains fail-closed for a missing wallet; neither path may manufacture an empty wallet over ambiguous financial history.

The provider contract follows Flutterwave's official [V4 bank-transfer guide](https://developer.flutterwave.com/v4.0.0/docs/pay-with-bank-transfer), [OAuth guidance](https://developer.flutterwave.com/v4.0.0/docs/authentication), [webhook requirements](https://developer.flutterwave.com/v4.0/docs/webhooks), [charge listing API](https://developer.flutterwave.com/v4/reference/charges_list), and [virtual-account lifecycle API](https://developer.flutterwave.com/v4.0/reference/virtual_accounts_put).

For new account creation, this control prevents one exact NIN from being linked to multiple DigiCamp UIDs. The retained backend compatibility also continues enforcing uniqueness for legacy BVN requests. It does not prove that the submitter owns the identity or establish that the entered display name matches it. Those remain explicit residual risks until an authoritative consent-based identity verification flow is introduced. Publish the `pfa-privacy-v2` notice at the app's linked privacy-policy URL before enabling production activation.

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
- `PFA_PROVISIONING_FOREGROUND_DEADLINE_MS=25000`
- `PFA_PROVISIONING_RECONCILIATION_DEADLINE_MS=300000`
- `PFA_PROVISIONING_RESUME_AFTER_MS=90000`
- `PFA_ACTIVATION_PROVIDER_TIMEOUT_MS=8000`
- `PFA_ACTIVATION_REQUEST_BUDGET_MS=20000`
- `PFA_RECONCILE_INTERVAL_MS=1000` (the permanent-account recovery loop; its charge-scan cursor remains five minutes, and `FUNDING_RECONCILE_INTERVAL_MS=5000` remains unchanged for one-time funding)
- `PERMANENT_FUNDING_PROCESSING_MODE=auto`
- `PERMANENT_FUNDING_CONSENT_VERSION=pfa-privacy-v2`
- `PFA_IDENTITY_HMAC_KEYRING_JSON={"current":"v1","keys":{"v1":"<base64-encoded-random-32-byte-or-longer-key>"}}`
- `RELEASE_ENV=staging` or `production` exactly; unrecognized or misspelled environments fail closed, and staging and production must use different HMAC keys

Keep `PERMANENT_FUNDING_ACTIVATION_ENABLED=false` until all staging gates pass. Activation fails closed if either aggregate limit is absent or invalid, the provisioning deadlines violate their supported ordering/ranges, the release environment is invalid, or the identity HMAC keyring is missing or invalid. Store the keyring only as a protected Render secret on both the API and worker. `PERMANENT_FUNDING_PROCESSING_MODE=hold_all` is the incident switch that keeps verified deposits in review without auto-crediting.

To rotate the HMAC key, add the new key without removing the old key, change `current`, and deploy both services. New reservations use the current key while every configured legacy key remains part of duplicate detection. Run `npm run audit:pfa-identity-claims` before and after rotation. Remove an old key only after every retained claim using it has been migrated or released; never rotate by replacing the sole key in one step.

### Mandatory Flutterwave API-version gate

This repository intentionally keeps the existing V3 one-time funding flow while the permanent-account path uses V4. Flutterwave's current public FAQ says an account cannot use V3 and V4 APIs at the same time. Before enabling permanent funding in either environment, obtain written Flutterwave confirmation for the exact DigiCamp account/credential arrangement. If coexistence is not supported, use separately approved Flutterwave accounts/credentials or complete a separately reviewed V3-to-V4 migration. Do not enable the feature merely because both credential sets are present.

### Account deletion and claim release

The approved policy is immediate claim release only after the deletion saga has deactivated the provider account, verified Flutterwave reports it inactive, scanned and reconciled successful charges, confirmed that no deposits remain unresolved, and atomically purged account-display PII. If a verified charge is discovered while deletion is active, its idempotent financial transaction atomically cancels deletion, removes the wallet deletion fence, restores the pre-deletion driver payment profile and any fractional-kobo remainder forfeited by that deletion attempt, and then applies the normal auto-credit or review controls. Authentication, PII, and the identity claim remain intact. Because Flutterwave has already disabled the old virtual account, a cancellation changes its local deactivation reason to `account_replacement`; after resolving the balance or review, the same user can create a replacement with the retained identity claim or request deletion again. A funds-received cancellation is terminal for that deletion attempt and must never be scheduled for retry. Suspension and account replacement retain the claim. A provider timeout never releases a claim. This policy deliberately has no additional quarantine window; monitor late settlements and revisit it if Flutterwave's settlement guarantees change.

The scan covers current and historical customer IDs. Incomplete provider pagination stops deletion for operator review. Purging funding PII sets the finalization boundary in the same transaction as claim release. Verified money discovered after that commit is held for operator review without reopening the account. Reconcile the original provider charge and document its disposition. Prove Flutterwave's late-settlement behavior in staging before enabling production activation.

### Legacy missing-wallet audit and backfill

Run `npm run audit:wallet-provisioning` from `server` before enabling permanent-funding activation. The command is audit-only and exits non-zero when it finds missing wallets. It marks only active Student profiles with no wallet and no recognized financial, payout, accounting, permanent-funding, Driver-registration, wallet-security, or account-deletion artifacts as eligible. Every other missing-wallet record requires manual financial review.

After reviewing and retaining the audit report, apply only the eligible repairs with `CONFIRM_WALLET_PROVISIONING_BACKFILL=1 npm run backfill:wallet-provisioning` (PowerShell: `$env:CONFIRM_WALLET_PROVISIONING_BACKFILL='1'; npm run backfill:wallet-provisioning`). The apply transaction re-reads the profile, wallet, and evidence queries before creating the canonical wallet, so concurrent changes fail closed. Re-run the audit afterward and investigate every remaining record; do not manually create a zero-balance wallet for a review-required UID.

## Deployment order

1. Deploy Firestore rules, indexes, and TTL policies.
2. Deploy the profile-completion Function that atomically provisions Student wallets.
3. Deploy the API with activation disabled. Confirm `/health/deep` reports permanent funding disabled rather than degraded.
4. Run the wallet-provisioning audit, review its output, apply only eligible repairs, and prove the follow-up audit has no unexplained records.
5. Deploy the worker and confirm fresh `wallet_worker_runtime` heartbeats for the `permanentFunding` job. Deploy worker support for resumable provisioning and evidence-only `PROVISIONING_REVIEW` before enabling the hardened API response fields.
6. Configure the Flutterwave staging webhook and enable webhook retries.
7. Deploy the mobile build.
8. Set approved daily/monthly limits, then enable staging activation.
9. Complete the staging gates below.
10. Repeat the same sequence in production. Enable production activation only after API, worker, webhook, and monitoring checks are green.

## Staging release gates

- Create an account with NIN and confirm the same account is returned after app restart. Confirm the app exposes no BVN selection or BVN input.
- Complete a new Student profile and verify its canonical wallet exists in the same committed lifecycle; verify a legitimate zero balance renders as zero while a deliberately missing wallet renders as setup-incomplete and does not permit permanent-funding activation.
- Race two UIDs using the same NIN and verify exactly one claim is reserved; the loser must receive `PFA_NIN_ALREADY_LINKED` with a direct recovery message but no name, email, phone number, UID, or identity digits from the winning account.
- Retain an automated backend compatibility test proving that legacy BVN requests remain isolated from NIN claims and continue enforcing exact-BVN uniqueness for older clients.
- Exercise terminal provider rejection on a first activation and verify the reserved claim is released. Repeat during account replacement and verify the previously linked claim remains owned by the same UID and is retryable. Exercise an ambiguous timeout and verify the claim remains reserved through reconciliation.
- Confirm the approved V3/V4 account and credential arrangement with Flutterwave, including that the V3 one-time flow remains operational while V4 static accounts are exercised.
- Confirm NIN does not appear in Firestore, logs, analytics, local cache, error reporting, or API responses. Apply the same check to the retained legacy BVN compatibility path.
- Exercise an ambiguous provider timeout and verify reconciliation finds the existing account without creating another.
- Verify the setup screen stops blocking at 25 seconds and continues with server-directed polling. At 90 seconds verify it offers a same-request NIN resume, retains the identity claim/reference/idempotency keys, and never creates a fresh reservation. Verify unresolved non-conflicting provisioning becomes resumable at five minutes, while an intentionally mismatched customer/reference enters manual review.
- Verify customer and virtual-account POST recovery reuses the exact original idempotency key, reference, and payload. Confirm a status-less internal exception is not classified as a provider retry.
- Verify Flutterwave validation messages are sanitized before display and that 401/403 results page operations without exposing credentials or raw provider bodies.
- Send successful deposits containing whole naira and fractional kobo; verify exact balance, carried remainder, ledger, journal balance, and duplicate-webhook idempotency.
- Confirm deposits above the per-transfer, daily, and monthly limits enter `review_required` and cannot be approved without an admin reason.
- Disable webhook delivery temporarily and confirm the charge scan recovers the payment.
- Suspend an account, verify provider status is inactive, and confirm the app hides its details. Exercise the audited replacement endpoint and create a new account version.
- Delete an account with a fractional remainder and verify explicit forfeiture consent, provider deactivation, late-charge reconciliation, and PII purge.
- During deletion, deliver a verified permanent-account charge and prove in one transaction that deletion becomes `cancelled`, the wallet fence is removed, any forfeited fractional remainder is restored, and the charge is credited exactly once or enters normal risk review. Confirm Firebase Auth, user PII, and the identity claim remain intact, the cancellation is not retried, and a new deletion attempt is rejected until the balance or review is resolved.
- Validate the approved late-settlement horizon with a transfer initiated immediately before deactivation; prove the deletion saga cannot purge PII before every such charge is durably queued or resolved.
- Run `npm test` in `server`, the Firestore emulator suites, `flutter analyze`, and `flutter test`.
- Run staged load and soak tests at expected peak and at least 5× peak while watching provider capacity, Firestore contention, worker lag, and API latency.

## Monitoring and alerts

Alert on:

- `/health/deep` degradation or stale wallet-worker heartbeat;
- permanent-funding deep-health failures, including missing OAuth configuration or a missing/failing `permanentFunding` worker job;
- oldest ready/retry webhook age, webhook retry growth, or expired processing leases;
- provisioning records stuck in `RECONCILING_CREATE`, resumable-request age/count, any `PROVISIONING_REVIEW` older than five additional minutes, or unexpected `ACTION_REQUIRED` growth;
- identity-claim audit failures, duplicate-conflict rate, and unusually old `reserved` claims;
- charge-scan cursor age and scan failures;
- provider 401/403, 429, timeout, or 5xx rates, and `permanent_funding_provider_activation_circuit_opened`;
- review queue age/count and approval audit failures;
- accounting imbalance, provider-claim conflict, or unexpected duplicate IDs;
- unusual deposit volume, velocity, fee variance, or daily/monthly limit pressure.

Logs must contain internal IDs and provider error codes only. Never log identity numbers, OAuth credentials, webhook secrets, full webhook payloads, or account numbers.

## Incident actions

- Provider instability: set `PERMANENT_FUNDING_ACTIVATION_ENABLED=false`; existing one-time funding remains available. Keep the worker running so already-created accounts and delayed payments reconcile.
- Verification or accounting concern: set `PERMANENT_FUNDING_PROCESSING_MODE=hold_all`. Do not stop webhook ingestion or charge scanning.
- Credential exposure: rotate the Flutterwave credentials and webhook secret, update both services, redeploy, then verify OAuth and signed webhook traffic.
- Identity HMAC key exposure: disable activation, retain the compromised key in the keyring for duplicate detection, add a new current key, deploy both services, run the identity-claim audit, and follow an approved migration before removing the old key.
- Stuck deposit: compare the Flutterwave charge with the customer index and deposit/claim records. Approve only through `POST /admin/permanent-funding/deposits/:chargeId/approve` with a 10–500 character reason.
- Stuck provisioning: first inspect `reasonCode` and `userAction`. A `reenter_identity` result is user-resumable and is not an admin review. For a proven ownership contradiction, page through `GET /admin/permanent-funding/accounts/provisioning-review?limit=50&pageToken=<nextPageToken>`, then use `POST /admin/permanent-funding/accounts/:uid/reconcile-provisioning`. Close only after an available authoritative provider check through `POST /admin/permanent-funding/accounts/:uid/close-provisioning-review` with a 10–500 character reason. Never manually assign an account or release its identity claim.
- Compromised/reassigned account: use `POST /admin/permanent-funding/accounts/:uid/suspend` with a reason. Use `/replace` only after review; it deactivates the provider account and permits a new account version.

Do not manually edit wallet balances, deposit claims, remainder documents, accounting journals, or limit counters.
