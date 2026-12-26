# Native bank-transfer funding runbook

## Scope and safety model

Phase 1 is Student-only, one-time NGN bank-transfer funding through Flutterwave Direct Charge. The public amount model remains whole naira. The app shows Flutterwave's exact payable `transfer_amount` and, when it differs, separately shows the requested wallet top-up. A payable/requested difference is not itself a review trigger.

Wallet credit is never based on the app callback or webhook payload. The worker verifies the transaction with Flutterwave, validates `tx_ref` and `NGN`, and credits the verified `data.amount`. `charged_amount` is retained only as provider audit data. One Flutterwave transaction ID can credit only one deposit.

## Required configuration

API and wallet worker:

- `FLW_SECRET_KEY`: Flutterwave v3 secret key.
- `FLW_SECRET_HASH`: webhook secret hash.
- `FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES=60`: explicit WAT offset for Flutterwave timestamps that omit a zone.
- `MIN_DEPOSIT_NGN=110` and `MAX_DEPOSIT_NGN=20000`, if overriding defaults.

API only:

- `DIRECT_BANK_TRANSFER_ENABLED=false` by default. This is the release kill switch.

Wallet worker only:

- `FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED=false` by default. Enable only after the app release that understands the version-1 notification payload has reached the staging test cohort.

Do not enable the flag until the Firestore indexes/rules and the API and worker releases are all healthy.

## Deployment order

1. Deploy Firestore rules and indexes. Wait until the funding-intent and notification-outbox composite indexes report ready and both TTL policies are enabled.
2. Run `npm run redact:legacy-funding-reviews` in dry-run mode with staging credentials. Review the counts, then run `npm run redact:legacy-funding-reviews -- --apply`. This removes old raw wallet-activity failure text; legacy review intents remain suppressed from automatic presentation.
3. Deploy the wallet worker with `FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED=false` and confirm `/health/deep` reports fresh, healthy `funding` and `fundingNotifications` jobs.
4. Deploy the API with `DIRECT_BANK_TRANSFER_ENABLED=false`.
5. Release the Flutter app. With the flag off, the native flow fails closed and the user can choose the existing hosted-checkout fallback.
6. In staging, enable `DIRECT_BANK_TRANSFER_ENABLED`, run the acceptance matrix, then enable `FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED` and repeat the review-resolution cases on foreground, background, and terminated apps.
7. Enable production for a small monitored window. Enable resolution notifications only after the compatible app rollout is sufficient. Disable the API flag immediately if instruction creation or provider verification is unhealthy; existing intents continue reconciling in the worker.

All API, worker, rules/indexes, and Flutter builds for one release must come from the same reviewed Git commit.

## Review lifecycle

- An active `INITIATING`, `AWAITING_PAYMENT`, or `VERIFYING` intent always wins recovery priority.
- A new version-1 review is shown only while it is unacknowledged. Legacy reviews are never auto-opened.
- A later successful top-up suppresses an older review from automatic presentation. The older record remains available in wallet activity and to support.
- Closing or using system Back does not acknowledge a review. `Start another top-up` and `Other payment methods` persist an explicit acknowledgement before leaving the review.
- A request that never produced bank details enters the pre-instruction recovery screen only after approximately one minute of ambiguous provider state. It uses safe customer wording, not raw provider diagnostics.
- A request for which bank details were shown remains recoverable for 48 hours before it can enter post-instruction review.
- Review codes and the support reference are customer-safe. Provider payloads, internal errors, and admin resolution notes remain server-side only.
- Support must freshly reverify Flutterwave before closing a review. `NO_PAYMENT_FOUND` is allowed only after the 48-hour cooldown and only when no deposit, ledger, or provider-claim evidence exists. It never creates a manual credit.
- Review resolution writes an immutable audit record and an idempotent notification-outbox event. The app opens a safe activity detail sheet when a supported notification is selected.

## Acceptance matrix

- Exact amount: create instructions, transfer once, receive a webhook, verify, credit exactly once, and show the new balance.
- Lost app response: terminate the app after submitting; reopening must recover the same request and never create a second local request identity.
- Deterministic initiation rejection: a complete non-2xx API response clears the matching local draft so a corrected amount can be submitted; transport ambiguity retains it for safe recovery.
- Duplicate submit and duplicate webhook: only one intent, deposit, ledger credit, and provider-transaction claim.
- Poor network: cached bank details remain visible; an open funding screen automatically refreshes after offline-to-online reconnect.
- Initiation crash recovery: an expired server creation lease becomes an `UNKNOWN` initiation and is reverified; after about one minute without provider evidence it becomes a safe pre-instruction review. A late verified payment can still settle it.
- Provider-adjusted payable amount: show the exact transfer amount and requested wallet credit separately; do not send the request to review solely because they differ.
- Wrong transfer amount: credit the verified positive whole-NGN principal when it is within the maximum; retain requested and settled amounts for audit.
- Invalid provider identity, currency, or reference: no credit and `REVIEW_REQUIRED`.
- Expired account: app warns not to transfer; reconciliation continues for late provider confirmation.
- Unresolved after 48 hours: `REVIEW_REQUIRED`, never an automatic failure.
- Review recovery priority: an older review cannot replace a newer active or credited top-up, and acknowledging a review prevents it from auto-opening again.
- Legacy review suppression: an old cached/server review without presentation version 1 opens the amount-entry screen and never exposes raw diagnostics.
- Review resolution: provider success credits through the normal idempotent settlement path; provider not-found can close only through the audited cooldown path; any financial evidence blocks closure.
- Resolution notifications: foreground, background, and cold-start taps open one safe detail sheet once; malformed/future-schema payloads are ignored; invalid FCM tokens are pruned.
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
- `funding_notification_dispatch_completed`
- `funding_notification_dispatch_failed`
- `wallet_deposit_review_required`
- `wallet_deposit_credited`

Alert on a stale/failed `funding` or `fundingNotifications` worker job, dead notification-outbox events, repeated webhook retries, any provider-transaction conflict, and growth in `REVIEW_REQUIRED`. The admin deposit detail shows funding intent, method, requested/payable amount, expiry, provider ID, wallet impact, and ledger state. Reverify through `POST /admin/deposits/:id/reverify`. Audited no-payment closure uses `POST /admin/deposits/:id/resolve-review` with exactly `resolution`, `reason`, and a unique `requestId`; never call it before fresh provider verification and the cooldown enforced by the server.

Webhook inbox and delivered notification-outbox rows expire after 90 days through Firestore TTL. Funding intents, review-audit records, wallet transactions, provider transaction claims, and ledger entries are retained as financial audit records.

## Incident actions

- Instruction creation incident: set `DIRECT_BANK_TRANSFER_ENABLED=false`. Do not stop the worker.
- Worker incident: keep the API flag off until the worker is healthy. Webhooks return success only after durable inbox persistence, so queued events remain recoverable.
- Suspected duplicate credit: keep the feature off, inspect the provider transaction claim and the matching ledger/deposit, and do not issue a second manual credit.
- Provider amount/reference mismatch: leave the request in review and compare the Flutterwave verification result with the local intent and deposit before any manual accounting action.
- Notification incident: set `FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED=false`. Resolution and wallet accounting continue; users can still inspect wallet activity.
- Rollback: disable both flags first. Roll back API, worker, and app to the last mutually compatible commit, but do not roll back Firestore rules, indexes, TTL, audit records, or schema fields. Keep the reconciliation worker running unless it is itself the incident source.

