# Wallet-Only Repository Cleanup Plan

## Summary

Convert `uniride` into a focused wallet and scan-to-pay repository without changing financial behavior.

The cleanup will proceed by first separating wallet code from shared ride infrastructure, proving wallet parity, and only then deleting ride code. Supabase, the ride-oriented student web app, legacy subscription billing, ride workers, maps, scheduling, and ride documentation will be removed.

The separate `digicamp-admin-console` repository will not be modified. Its obsolete ride-efficiency and scheduled-ride panels will become unsupported; its wallet APIs remain unchanged.

## 1. Protect the Wallet Before Deleting Anything

- Preserve the existing uncommitted change in `rider_wallet_screen.dart`; record its diff before cleanup and verify it is unchanged afterward.
- Add characterization tests around the current wallet contracts:
  - QR generation and driver-profile resolution.
  - ₦10 scan-to-pay service charge and existing payment limits.
  - PIN verification, lockout clearing, and idempotent recovery.
  - Atomic student debit, driver credit, ledgers, accounting journal, activity projection, and receipt.
  - Deposits, withdrawals, reconciliation, pending-withdrawal recovery, and manual payouts.
  - Driver balance/activity listeners and transaction popup acknowledgements.
- Record the current wallet route inventory and Firestore collection/index configuration.
- Explicitly freeze these behaviors during cleanup:
  - Financial calculations and money units.
  - Firestore financial document IDs and collection names.
  - QR payload formats.
  - Idempotency and retry semantics.
  - Authentication/authorization rules.
  - Existing wallet listener, cache, and activity-feed behavior.
- Make no financial-data backfill or destructive migration.

## 2. Mobile App Cleanup

### Retain

- Firebase Authentication, Firestore, Functions, Remote Config, and environment selection.
- Student and driver wallet screens.
- Scan-to-pay, QR generation/scanning, receipts, transaction history, deposits, withdrawals, wallet PINs, and account settings.
- Driver approval and wallet provisioning.
- Internal `student` and `rider` roles to avoid an authentication migration.
- Driver plate number and `plateNumberLast4`, because they help the payer verify the scanned recipient.
- Wallet-focused onboarding artwork, app-update handling, support links, and deposit deep links.
- Generic FCM/native notification capability for future wallet alerts.

### Refactor

- Reduce the student navigation to:
  - Home
  - Scan to Pay
  - Settings
- Remove the Ride tab and the ride-scheduling quick action from the student wallet.
- Rename the payment presentation layer from `PayRide`/`pay_ride` to scan-to-pay terminology without changing payment requests or responses beyond the explicitly deprecated fields below.
- Rebuild app bootstrap around only:
  - Local storage and connectivity.
  - Firebase/authentication.
  - Wallet and payment services.
  - Driver wallet startup coordination.
  - App updates.
  - Generic notification registration.
- Remove ride recovery, Supabase authentication, map initialization, pickup synchronization, ride configuration, and ride scheduling from cold start.
- Remove obsolete driver-availability state and local ride cache keys from active application state.
- Keep notification registration outside the payment and priority startup paths. Do not show a ride-era permission prompt; only reuse an existing permission or an explicit wallet notification opt-in.
- Refactor FCM message handling to be wallet-neutral. Remove ride navigation payloads, scheduled-ride channels, driver-offer channels, and campaign behavior.

### Delete

- All ride request, matching, accepted-ride, scheduled-ride, no-show, location, pickup, map, realtime, ride session, and ride recovery screens/models/services/widgets/tests.
- Supabase mobile clients and authentication bridge.
- Offline map databases, destination/pickup data, ride-only banners, and the old ride-code archive.
- Ride-only dependencies:
  - Supabase Flutter
  - Flutter Map and MBTiles
  - Geolocator and LatLng
  - SQLite
  - Hive if no retained wallet use remains
  - `path` and `path_provider` if no retained use remains
- Android coarse/fine-location permissions and iOS location usage descriptions.
- Preserve camera permission, barcode scanner configuration, wallet deep links, and remote-notification capability.

## 3. Backend, Worker, Firebase, and Deployment Cleanup

### Firestore-only API

- Remove the generic Supabase/SQLite store factory from API startup.
- Construct wallet, manual-payout, notification-token, and account-deletion stores directly from Firestore.
- Retain unchanged wallet-facing routes for:
  - Wallet balance and activity.
  - Deposits and Flutterwave wallet webhooks.
  - Scan-to-pay and driver QR profiles.
  - PIN management.
  - Bank accounts and withdrawals.
  - Wallet administration, reconciliation, and manual payouts.
  - Account deletion.
  - FCM token registration.
  - Health checks.
- Remove ride, pickup, location, matching, scheduled-ride, ride-admin, and test-notification routes.
- Remove the dormant subscription billing webhook/return routes and Flutterwave subscription methods. Flutterwave remains for wallet deposits and withdrawals.
- Delete ride controllers, matching/realtime services, Supabase and SQLite stores, campaign code, ride scripts, ride load tests, and their dependencies.

### Wallet-only worker

- Keep the existing worker command but replace its internals with a wallet-only runtime.
- Run these jobs independently with non-overlapping execution, bounded backoff, failure isolation, and graceful shutdown:
  - Deposit reconciliation.
  - Payment reconciliation.
  - Withdrawal reconciliation.
  - Wallet activity projection repair.
  - Asynchronous withdrawal dispatch.
  - Incomplete account-deletion reconciliation.
- Remove outbox dispatch, ride search expansion, scheduled dispatch, ride lifecycle, ride FCM, realtime broadcasts, hybrid flags, and Supabase worker reporting.
- Add per-instance Firestore runtime documents under `wallet_worker_runtime/{workerId}` containing status, release environment, heartbeat, last reconciliation, safe summary/error information, and TTL expiry.
- Preserve `withdrawal_runtime/dispatcher` for withdrawal readiness.

### Health and notification foundation

- Keep `/health` as a lightweight process liveness endpoint.
- Change `/health/deep` to report:
  - Firestore reachability.
  - Wallet worker heartbeat/freshness.
  - Withdrawal dispatcher readiness.
  - Existing API write/latency observability.
- Preserve the existing `apiHealth` response portion so the external wallet observability screen continues to work.
- Keep `/fcm-tokens` POST/DELETE contracts, but store tokens in a server-only Firestore subcollection keyed by a SHA-256 token hash. Enforce a per-user device limit, timestamps, idempotent registration, token refresh replacement, and account-deletion cleanup.
- Remove legacy FCM arrays from the allowed client-editable user-profile schema after server storage is active.

### Account deletion hardening

Implement deletion as an idempotent, retryable saga:

1. In a Firestore transaction, read the wallet and reject deletion with HTTP `409` and code `WALLET_ACCOUNT_NOT_EMPTY` if:
   - `availableBalance != 0`
   - `pendingBalance != 0`
   - `pendingWithdrawalBalance != 0`
   - An active withdrawal pointer exists
   - A pending deposit checkout can still settle
2. Create/update a backend-only deletion request.
3. Disable and anonymize the driver payment profile so old QR codes cannot receive funds or expose presentation data.
4. Remove reusable driver bank-account records, notification tokens, and the wallet PIN credential.
5. Delete the Firebase Auth account, treating “already absent” as success.
6. Anonymize the user profile and mark the deletion complete.
7. Retain immutable wallet transactions, ledgers, accounting entries, withdrawals, and payment receipts for financial audit.
8. Let the wallet worker retry any partially completed deletion safely.

### Payment schema cleanup

- Stop writing and returning:
  - `hasActiveRide`
  - `activeRideId`
  - `activeRideStatus`
- Remove them from Flutter receipt/result models and new payment documents.
- Continue accepting older documents containing those fields; do not rewrite or delete historical financial records.
- Keep pricing policy, service charge, idempotency, journal, and receipt semantics unchanged.

### Infrastructure removal

- Delete `student-web`, its CI workflow, and its Render service.
- Delete the campaign worker and its Render service.
- Remove Supabase migrations, tests, root CLI dependency, CI workflow, environment variables, and Render configuration.
- Remove ride/hybrid environment variables from the API and worker.
- Retain the API, wallet worker, Firebase Functions, Flutter app, and payout gateway.
- Securely remove the ignored student-web environment file and rotate its former admin/session secrets if they were ever deployed.
- Export the Supabase schema/configuration once for disaster recovery, deploy and validate the Firestore-only stack, then decommission the Supabase project after a seven-day observation window.

## 4. Documentation and Repository Hygiene

- Delete ride-only archives and documentation, relying on Git history:
  - Scheduled/shared ride documents.
  - Driver tracking and location documents.
  - Hybrid/Supabase migration documents.
  - Offline maps.
  - Student web.
  - Ride notification and matching plans.
- Retain or rewrite only wallet-relevant documentation:
  - Wallet activity rollout.
  - Driver approval and wallet provisioning.
  - Deposit, payment, withdrawal, payout, and reconciliation runbooks.
  - Firebase and mobile release procedures.
- Update the README, package description, architecture overview, environment examples, and test commands to describe a wallet/scan-to-pay product.
- Replace `To-Dos/repo-cleanup.md` with the wallet-only testing-to-production rollout plan:
  - Firebase staging and production.
  - Render API and wallet worker.
  - Flutter staging and production builds.
  - Payout gateway.
  - Wallet smoke, integration, load, and promotion gates.
  - No Supabase, student-web, ride workers, or campaign services.
- Add CI reference gates that fail if Supabase, ride routes, map/location packages, ride workers, or deleted student-web paths reappear outside an explicit compatibility allow-list.
- Allow-list wallet-relevant terminology such as the internal `rider` role, driver IDs, driver QR profiles, and plate suffixes.

## 5. Verification and Rollout

### Automated tests

- Flutter:
  - Analyze and run all retained tests.
  - Test three-tab student navigation and unchanged driver navigation.
  - Test deposit → scan → verify driver → PIN → payment → receipt.
  - Test idempotent recovery and poor-network retry.
  - Test driver balance/activity listener and popup behavior.
  - Test notification registration remains optional and outside startup/payment latency.
- Backend:
  - Run all wallet, payment, deposit, withdrawal, reconciliation, manual-payout, authentication, authorization, webhook, and accounting tests.
  - Add API route allow-list tests proving ride routes are absent and wallet routes remain.
  - Add worker scheduling, non-overlap, backoff, shutdown, and heartbeat tests.
  - Add notification token and account-deletion saga tests.
- Firebase:
  - Run Functions tests for claims, profiles, driver approval, and wallet provisioning.
  - Run Firestore emulator rules tests for wallet activity and new server-only collections.
- Payout gateway:
  - Run its complete test suite unchanged.
- Build:
  - Android staging build.
  - iOS staging build on macOS CI.
  - Dependency audit proving Supabase/map/location/SQLite packages are gone.

### End-to-end acceptance

- No Supabase initialization, ride API call, location permission, map load, or ride worker runs during app cold start.
- A student can authenticate, fund a wallet, scan a driver QR, pay exactly once, recover an uncertain response, and see the receipt/history.
- A driver sees the balance and activity update through the existing listeners and can withdraw safely.
- Wallet admin endpoints, payout operations, reconciliation, and API observability remain functional.
- Account deletion cannot strand money or leave a payable driver QR.
- Existing wallet Firestore records remain readable.
- Staging runs without any Supabase variables or services.
- Wallet load tests meet the previously defined payment-confirmation and driver-confirmation targets before production promotion.

## Assumptions and Locked Decisions

- There are no real users or production financial records requiring ride/Supabase data migration.
- Only the `uniride` repository is modified; `digicamp-admin-console` remains untouched.
- Obsolete admin ride panels are intentionally unsupported after backend retirement.
- Internal `student`/`rider` claims and plate-based driver verification remain.
- Generic FCM infrastructure remains, but there are no current wallet push campaigns.
- Ride material is deleted from the repository and recoverable only through Git history.
- Supabase and legacy subscription billing are fully retired.
- The existing uncommitted wallet-screen work is preserved.
