# Driver payment confirmation production-readiness plan

Status: implementation plan only. No runtime behavior is changed by this document.

## Objective

Make driver payment confirmation correct under refresh, logout, poor connectivity, background/resume, and route changes, while preparing the wallet read and write paths for millions of daily payments without weakening financial invariants.

The work is deliberately split into independently releasable stages. Client correctness and confirmation semantics must ship before the deeper read-model and balance-write migrations.

## Non-negotiable invariants

- A payment remains idempotent by its existing deterministic payment operation/client request identity.
- Student debit, driver credit, payment journal, and required ledger records remain one atomic server-side commit.
- Cached data may improve rendering but must never authorize a withdrawal or be described as a newly confirmed payment.
- The immutable financial journal remains authoritative. `wallet_activity` is a disposable, rebuildable read model.
- No client gains permission to write balances, journal records, or activity records.
- Existing deposits, withdrawals, transaction history, idempotent recovery, PIN handling, and admin audit remain functional throughout migration.
- Every schema change is additive first. Old readers and old documents remain supported until the new path is proven and rollback is no longer needed.
- No user ID, transaction ID, name, phone number, QR value, or other identifying value is emitted to performance telemetry.

## Confirmed current state

- `DriverWalletStartupCoordinator.refreshPriority()` and `refreshActivity()` start replacement listeners before asynchronous cancellation is guaranteed to finish. Session generation protects logout/session replacement, but it does not distinguish two listener instances within the same session.

- Secondary activity demand currently means only that the Home tab is selected. The root already observes application lifecycle, so this signal can be forwarded rather than introducing a second lifecycle observer.
- Opening full transaction history pushes a new page while Home remains mounted. The history page then performs three source queries per page while the Home deposit and withdrawal listeners remain active.

- QR validation is coalesced but effectively happens only once per driver session after success.
- Trust-marker persistence marks a source as persisted before the asynchronous storage write succeeds.



- A payment transaction still reads the driver wallet and writes computed `balanceBefore`/`balanceAfter` values into the driver ledger.

- `wallet_transactions.createdAt` remains automatically single-field indexed and is also present in several composite indexes.
- There is no production client performance/error instrumentation for this flow.
- Current Flutter baseline: 245 tests pass and 21 fail. The focused wallet/startup selection has one pre-existing withdrawal-copy failure. This is not an acceptable release baseline even where failures are unrelated to this work.

## Decisions requiring product/owner confirmation

The recommended choices are used by the plan below but must be confirmed before implementation.

1. **Cached receipt presentation — recommended:** keep cached receipts visible for poor-network usability, place a prominent `Checking for new payments…` or offline banner above them, label them as previously loaded, and reserve `Confirmed` for a server-confirmed payment snapshot. The stricter alternative is hiding every receipt until a server snapshot arrives.
2. **QR validation policy — recommended:** use a five-minute validation TTL. Show the locally cached permanent QR immediately, revalidate without blocking when Receive is opened or the app resumes after the TTL, and keep showing the QR with a warning if revalidation fails. A server `disabled` or `missing` response removes it immediately.
3. **Driver credit audit format — recommended:** allow new driver credit ledger rows to store the immutable credit delta and payment reference without `balanceBefore`/`balanceAfter`. This enables an atomic increment without first reading the driver wallet. Legacy rows retain their balance snapshots, and admin audit/reconciliation supports both schemas.
4. **Derived activity delivery — recommended:** build the read model asynchronously from authoritative Firestore source commits using idempotent, at-least-once event handling plus a reconciler. It must never delay the payment response. Synchronous dual-writing is simpler to reason about but adds payment-path writes and latency.
5. **Client observability — recommended:** add Firebase Performance Monitoring for PII-free custom traces and Crashlytics (or the project's chosen equivalent) for non-fatal listener/recovery failures. No equivalent provider is currently configured.

If concentrated-driver load tests fail after the no-read credit change, stop and consult the owner before choosing an ordered per-driver queue or moving monetary balances to a database designed for high-contention account processing. Do not shard withdrawable balance blindly.

## Stage 1 — make listener replacement race-free

### Design

- Add independent monotonically increasing epochs for the priority listener pair and activity listener pair. Keep the existing session generation for authentication/driver identity changes.
- Invalidate the relevant epoch **before** detaching the old subscriptions. Every data and error callback captures and verifies session generation, user ID, and listener epoch.
- Implement replacement as an asynchronous, latest-request-wins operation:
  1. Increment the listener epoch and detach the stored subscription references.
  2. Mark retained values cached/stale as appropriate.
  3. Await cancellation of the detached subscriptions.
  4. Subscribe only if the captured session and epoch are still current.
- The epoch check remains mandatory even with awaited cancellation because overlapping refreshes can otherwise interleave.
- Session reset/logout increments both epochs before starting cancellation. Late data and late errors must become no-ops.
- Coalesce repeated refresh taps while a replacement for the same epoch is pending. Public UI callbacks may use `unawaited`, but replacement failures must be converted into coordinator error state rather than unhandled futures.
- Keep balance and payment callbacks independent so either priority source can render first.

### Tests

- Old balance data emitted while cancellation is delayed cannot replace new data.
- Old payment, deposit, and withdrawal errors cannot poison a replacement listener.
- Ten rapid refreshes leave exactly one active subscription per source.
- Logout, driver switch, and dispose reject all late callbacks.
- A visibility change during cancellation produces the correct final subscribed/unsubscribed state.
- Cancellation failure is reported/recorded and does not create duplicate live listeners.

## Stage 2 — make payment confirmation unambiguous

### State contract

- Expose payment-source status independently from QR and balance: `loading`, `cached`, `serverConfirmed`, or `errorWithCache/errorWithoutCache`.
- Track the payment source's last server-confirmed time separately from the combined wallet timestamp.
- Treat a server-backed query snapshot as confirmation of the query result. Never infer confirmation from QR freshness, balance freshness, a local trust marker, or the presence of a row in cache.
- Preserve the last usable rows when the listener fails, but downgrade their presentation to cached/offline.

### Receive UI

- Pass payment freshness and payment errors into `_QrReadyView` separately from QR verification.
- Render a list-level state above recent payments:
  - `Checking for new payments…` before the first server snapshot.
  - `Offline — showing previously loaded payments` when cached rows remain after an error.
  - A retry action only when it can safely replace the payment listener through Stage 1.
- Each payment row displays:
  - payer snapshot name, falling back to `Student`;
  - amount received;
  - localized date/time;
  - a short, non-secret reference derived from the transaction ID;
  - `Confirmed` only while the current payment query is server-confirmed, otherwise `Previously loaded`.
- Use transaction ID as the stable row key. Two equal amounts from different students must be distinguishable.
- When no rows exist, distinguish loading, confirmed-empty, and offline-without-cache states.
- Do not start another payment listener from the Receive tab; consume the shared priority stream.

### Balance/receipt convergence

- Parse the wallet `updatedAt` timestamp and compare it with the newest confirmed payment `createdAt`.
- If the receipt is confirmed but the observed wallet snapshot has not caught up, show `Payment confirmed — updating balance…` rather than implying failure.
- Never delay or hide the confirmed receipt while waiting for balance convergence. The payment transaction is atomic on the backend; this state represents independent listener delivery only.

### Tests

- Cache → server, cache → error, empty cache → server, and empty cache → error transitions.
- Two same-value payments with different payer/reference/time values.
- Missing/long payer names, missing timestamps, localization, text scaling, and accessibility semantics.
- A confirmed receipt with a temporarily older balance.
- QR server confirmation never changes payment confirmation status.

## Stage 3 — make activity subscriptions reflect real visibility

### Visibility inputs

Replace the single UI boolean with explicit coordinator inputs:

- wallet tab selected;
- app foreground/resumed;
- Rider Home route current/uncovered.

`activityDemanded` is true only when all three are true. Priority balance and recent-payment listeners remain session-scoped; only secondary activity listeners follow this demand.

### Wiring

- Forward initial lifecycle state and subsequent changes from `UnirideRoot`, which already owns the application lifecycle observer.
- Add one app-level `RouteObserver<PageRoute<dynamic>>` to the existing `MaterialApp` navigator observers.
- Make `RiderHome` route-aware. Set route-current on `didPush`, `didPopNext`, `didPushNext`, and dispose/unsubscribe correctly.
- Page routes such as full transaction history suspend secondary Home activity. Modal deposit/withdrawal sheets remain part of the wallet flow and do not automatically suspend it.
- Reconcile subscription demand in one coordinator method; UI widgets must not directly create or cancel Firestore subscriptions.
- Use immediate attach and a short, cancellable detach grace period to avoid repeated query bootstraps during accidental rapid tab changes. App logout/session reset always detaches immediately. The exact grace period should be measured; start with two seconds and expose it for tests.

### Tests

- Home → Receive → Home, rapid repeated tab changes, background/resume, history push/pop, logout while covered, and driver switch.
- Full history owns its one-shot queries while Home secondary listeners are stopped.
- Priority payment confirmation continues while secondary activity is stopped.
- Listener counts never exceed the documented maximum.

## Stage 4 — harden QR cache, trust markers, and withdrawal recovery

### QR revalidation

- Add `qrLastServerConfirmedAt` and inject the clock for deterministic tests.
- Replace the session-wide success latch with `refreshQrIfStale(reason)` using the approved TTL.
- Coalesce concurrent refresh requests and fence results by session generation/user ID.
- Trigger non-blocking revalidation when Receive is opened and on foreground resume if stale. Do not refresh merely because Home painted.
- Retain cached QR on transient failure with a visible warning. Remove it on authoritative disabled/missing.
- Persist only the minimum QR presentation fields already considered safe for local display.

### Trust-marker persistence

- Separate `trusted in this process`, `persistence in flight`, and `persisted` sets.
- Add a source to `persisted` only after `LocalStorage.setJsonMap` succeeds.
- Retry a failed local write with a small bounded backoff or on the next server snapshot; never block UI or network listeners.
- Keep accepting the legacy v1 marker during migration. Delete it only after all required v2 source markers have been written successfully for that user.

### Withdrawal recovery

- Replace `_withdrawalRecoveryStarted` with a user-keyed recovery state machine: idle, running, succeeded/no-pending, retryable failure, and terminal failure.
- Permit only one recovery call at a time.
- Start recovery only from authoritative wallet/withdrawal state. Cached activity never enables it.
- Retry transient transport/service failures with bounded exponential backoff and jitter, then wait for resume, connectivity recovery, a new authoritative snapshot, or manual retry.
- Do not automatically retry authentication, authorization, or data-integrity failures.
- Cancel timers and invalidate results on logout, user change, route hide, and dispose.

### Tests

- TTL boundary, clock changes, concurrent QR requests, resume, offline failure, and authoritative revocation.
- Local marker write fails once/always and later succeeds without affecting financial behavior.
- Withdrawal recovery transient failure, successful retry, permanent failure, session switch, and late completion.

## Stage 5 — introduce the derived wallet activity read model

### Schema

Use per-user subcollections to distribute writes and make ownership rules simple:

`wallet_activity/{userId}/items/{activityId}`

Each immutable/rebuildable item contains only presentation data:

- `schemaVersion`;
- `sourceCollection` and `sourceId`;
- `type`, `direction`, `status`, and currency;
- amount and fee fields required by current UI;
- counterparty display snapshot and safe bank suffix fields where applicable;
- authoritative `occurredAt` and source `updatedAt`;
- projection metadata such as `projectedAt`.

Use deterministic IDs such as `payment_<transactionId>`, `deposit_<transactionId>`, and `withdrawal_<withdrawalId>` so at-least-once delivery is idempotent. Withdrawal status updates replace the same projection item.

### Projection pipeline

- Generate activity from committed `wallet_transactions` and `withdrawals`, never from a client request or HTTP response.
- Run projection asynchronously so payment response latency is unchanged.
- Make handlers safe for duplicate and out-of-order delivery. Reject an older source version/update time from replacing a newer projection.
- Add a periodic reconciler that detects and repairs missing/stale activity items and reports projection lag/backlog.
- Add an idempotent, checkpointed, throttled backfill using server-side bulk writes. It must be resumable and safe to run more than once.
- Record projection version so the feed can be rebuilt during future schema changes.

### Client migration

1. Deploy rules and projection infrastructure first.
2. Backfill and run shadow comparisons against existing merged source queries.
3. Add a feature-flagged driver activity reader ordered by `occurredAt`, document ID as tie-breaker, with cursor pagination.
4. Keep the authoritative recent-payment listener as the immediate confirmation path during this migration.
5. Switch driver Home and full history to the unified feed only after completeness/order/lag gates pass.
6. Remove the deposit and withdrawal Home listeners after rollout. Do not delete the old query code until rollback and old-client support windows close.

Withdrawal authorization must use authoritative wallet/withdrawal state, never `wallet_activity`. Extend the wallet read model with the existing active-withdrawal pointer/status fields needed for safe gating before removing the withdrawal listener.

### Expected read effect

- Priority cold path remains at most one wallet document plus six payment documents.
- Eventual Home path becomes priority plus one six-item activity query instead of separate six-item deposit and withdrawal queries.
- Full driver history becomes one paginated query instead of fetching up to three source pages and merging them client-side.
- The projection adds asynchronous writes, so actual cost must be measured against the removed read amplification.

### Rules and tests

- Owner-only reads under `/wallet_activity/{userId}/items/{activityId}`; all client writes denied.
- Emulator tests for owner, other authenticated user, signed-out user, query shape, and legacy source-rule regression.
- Projection unit/integration tests for duplicate delivery, out-of-order withdrawal status, partial failure, replay, and backfill resume.

## Stage 6 — remove the ordinary driver-wallet read from payment credit

This stage depends on approval of the delta-based driver ledger format.

### Preconditions

- Guarantee wallet provisioning before a driver becomes payment-eligible.
- Audit/backfill every active payment profile and fail deployment if any eligible driver lacks a valid NGN wallet.
- Keep provisioning idempotent at driver approval/account creation.
- During rollout, a missing driver wallet fails closed and emits a high-severity operational event; the payment path must not silently create a partial wallet.

### Payment transaction

- Keep reading the student wallet because sufficient funds are a financial invariant.
- Keep the idempotency/payment-operation read and all existing conflict checks.
- Replace the driver wallet read/absolute balance write with atomic transforms for `availableBalance` and `totalReceived`, plus server `updatedAt`.
- Keep driver credit, student debit, payment journal, ledgers, payment operation, and conditional PIN-state clearing in the same transaction.
- Write a new driver-ledger schema containing the immutable credit delta, transaction reference, currency, counterparty snapshot, and source. Omit balance-before/after for this transform-based credit.
- Update serializers, admin payment health checks, backfills, and reconciliation to support both legacy snapshot rows and new delta rows.
- Reconciliation verifies journal balance and recomputes expected wallet totals from ledger deltas; it does not invent balance snapshots for new rows.

Atomic increment removes the read conflict but not the single-document write hotspot. It is therefore followed by a concentrated-driver load gate rather than treated as unlimited scaling.

### Tests

- New and legacy driver-ledger schema validation.
- Missing/corrupt driver wallet fails without student debit.
- Duplicate/recovered request applies the increment once.
- Concurrent payments produce the exact driver total, exact student debits, and one balanced journal pair each.
- Conditional PIN clearing and all existing failure/recovery paths remain unchanged.
- Admin payment audit and wallet reconciliation correctly handle mixed schema versions.

## Stage 7 — index and write-scale validation

- Inventory every production and admin query that uses `wallet_transactions.createdAt` before changing indexes.
- Add an explicit single-field exemption for `wallet_transactions.createdAt` if no required query depends on that automatic index. Deploy and validate this before traffic migration.
- Retain only documented composite indexes used by deployed queries. Remove unused indexes separately after usage validation to reduce fanout safely.
- Measure collection writes/second, transaction retries/aborts, and p95/p99 latency in a staging project with production-equivalent region and indexes. The emulator is not a performance substitute.
- Ramp load using Firebase's 500/50/5 guidance and test both distributed users and deliberately skewed traffic to one driver.
- If the forecast or staging test approaches the sequential-index limit, introduce a versioned timestamp-sharding design for affected global/admin queries, fan out those queries across shards, merge deterministically, and migrate behind a flag. Do not add shards speculatively to per-user mobile queries.
- If one driver wallet still exceeds latency/error SLOs, pause and choose between ordered per-driver processing and a monetary-store migration. Sharding a withdrawable balance is not part of this plan because it complicates exact withdrawals and reconciliation.

## Stage 8 — production observability

### Client

- Replace debug-only milestones with an injected telemetry interface while retaining debug output locally.
- Record PII-free traces for:
  - driver Home first paint;
  - cached balance/payment display;
  - balance and payment server confirmation;
  - receipt confirmation render;
  - QR validation;
  - secondary activity attach/first server snapshot;
  - withdrawal recovery.
- Record bounded attributes only: app version, platform, cache/server outcome, connectivity class, success/error category, and feature-flag cohort.
- Report non-fatal listener cancellation, replacement, projection, QR, marker, and recovery errors without document data.

### Backend

- Measure payment transaction duration, retries, contention/aborts, idempotent recoveries, error code counts, and hot-driver skew without exposing user identifiers in general telemetry.
- Measure activity projection lag, duplicate deliveries, stale-event rejection, backlog, and reconciliation repairs.
- Measure wallet reconciliation discrepancies and missing-wallet failures as release-blocking alerts.
- Dashboard p50/p95/p99 by app version and deployment region and define alert thresholds before rollout.

### Provisional SLOs to validate with real regional measurements

- Zero duplicate debit/credit and zero unresolved journal/ledger imbalance.
- Cached priority data paints without waiting for network.
- Connected payment receipt confirmation: p95 under 2 seconds and p99 under 5 seconds after backend commit.
- Activity projection lag: p95 under 2 seconds and p99 under 10 seconds; it does not gate confirmation.
- Listener replacement leaves one active listener per source and zero accepted stale callbacks.
- Payment contention/abort terminal failure remains below 0.1% at approved peak and skew.

## Stage 9 — validation and release gates

### Automated validation

- Formatter and targeted static analysis for every touched Dart/Node file.
- Coordinator and widget unit tests covering all state transitions listed above.
- Backend payment, admin-audit, reconciliation, projection, and migration tests.
- Firebase Emulator Suite integration tests for authentication and Firestore rules. Use a deployed staging project to validate composite indexes and performance characteristics.
- Network-conditioned device tests: high latency, packet loss, offline launch, disconnect after payment commit, reconnect, background/resume, and process death.
- Accessibility, localization, and small-screen tests for receipt status presentation.

### Existing red suite

- Triage all 21 current failures into intentional product changes, stale tests, or real regressions.
- Correct implementation defects where behavior is unintended; update tests only where the intended contract is explicitly confirmed.
- Release requires the complete Flutter suite, relevant Node suites, rules tests, and migration checks to be green. No unrelated failure is waived merely because it predates this work.

### Load/soak matrix

- Distributed payments at expected average, projected peak, and at least 2× projected peak.
- Concentrated payments to one driver with idempotent retries and injected transaction conflicts.
- Concurrent payment and withdrawal attempts for the same driver.
- Listener fan-out with representative concurrent online drivers.
- Activity handler duplicate/out-of-order events and worker interruption/restart.
- Backfill running concurrently with live writes under configured throttling.
- Reconciliation after every run must show exact wallet/journal/ledger totals.

### Deployment order

1. Telemetry interfaces and dashboards.
2. Listener epochs and payment-freshness UI behind a client flag.
3. Lifecycle/route visibility, QR TTL, marker retry, and recovery state machine.
4. Activity rules/schema/projector/reconciler, then backfill and shadow comparison.
5. Feature-flagged activity-feed reads: internal → 1% → 10% → 50% → 100%.
6. Wallet-provisioning audit and mixed-ledger admin compatibility.
7. Feature-flagged no-read driver credit: internal → staged skew test → gradual production rollout.
8. Index exemptions or sharding only after query inventory and staging validation.

At each percentage, observe at least one complete peak period and stop automatically on confirmation latency, projection lag, listener duplication, payment abort, missing-wallet, or reconciliation thresholds.

### Rollback

- Client flag restores legacy source queries without changing authoritative data.
- Projection can be disabled and rebuilt because it is non-authoritative.
- Backend flag restores read/absolute-write driver credit while both ledger schemas remain readable.
- Do not delete legacy indexes, queries, marker support, or ledger handling until the rollback window and minimum supported app-version window have closed.

## Definition of done

- Every decision above is explicitly approved and recorded.
- All race, freshness, lifecycle, retry, rules, and compatibility tests pass.
- The full existing test suite has no unexplained failures.
- Staging index validation and distributed/hot-driver load tests pass agreed SLOs.
- Dashboards and alerts work before production rollout.
- Reconciliation finds no discrepancies during soak and canary stages.
- Firestore and backend deployment locations are documented and measured against the primary Nigerian user base; compute is co-located with Firestore wherever the architecture permits.
- Rollback is exercised, not merely documented.

## Primary implementation surfaces

- `lib/services/driver_wallet_startup_coordinator.dart`
- `lib/services/wallet_read_model_service.dart`
- `lib/features/pay-receive/receive_payment/rider_receive_payment_screen.dart`
- `lib/features/rider/rider_home.dart`
- `lib/features/wallet/rider_wallet_screen.dart`
- `lib/features/wallet/widgets/wallet_transactions_section.dart`
- `lib/app/uniride_root.dart`
- `lib/app/uniride_bootstrap.dart`
- `server/walletStore.js`
- `server/walletController.js`
- `firestore.rules`
- `firestore.indexes.json`
- existing Flutter and Node wallet tests, plus new emulator and load-test suites

## Reference guidance

- Firestore best practices: https://firebase.google.com/docs/firestore/best-practices
- Reads and writes at scale: https://firebase.google.com/docs/firestore/understand-reads-writes-scale
- Real-time queries at scale: https://firebase.google.com/docs/firestore/enterprise/real-time-queries-at-scale
- Sharded timestamps: https://firebase.google.com/docs/firestore/solutions/shard-timestamp
- Firestore rules testing: https://firebase.google.com/docs/firestore/security/test-rules-emulator
- Firebase Performance custom traces: https://firebase.google.com/docs/perf-mon/custom-code-traces?platform=flutter
 Nigerian user base. Firebase real-time queries at scale.