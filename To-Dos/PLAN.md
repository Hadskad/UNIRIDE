# Unified Driver Wallet Activity Architecture

## Summary

The proposal is feasible and production-sensible with one correction: one query listener still reads every returned document. It reduces listener setup, round trips, and initial documents; it does not turn six transaction documents into one read. Firestore listeners can render cached results immediately and then reconcile with the server. [Realtime listener behavior](https://firebase.google.com/docs/firestore/query-data/listen) [listener billing](https://firebase.google.com/docs/firestore/pricing)

Today, the driver eventually opens three six-item activity queries—payments, deposits, and withdrawals—then merges them locally. The new cold path will be:

1. Start the wallet-document listener.
2. Immediately start one unified six-item transaction listener without awaiting the first listener.
3. Render either source independently as cache/server snapshots arrive.
4. Use that same transaction stream for Home, Receive receipts, the popup, and the first history page.

This reduces the potential initial activity result set from 18 documents to 6 and the driver’s persistent Firestore listeners to two. It should materially improve complete Home loading under poor connectivity. Latest-payment confirmation should improve modestly rather than dramatically because its current critical query already returns six payments.

## Backend and Firestore Changes

- Normalize existing `wallet_transactions` with:
  - `activityOwnerId`: driver UID for received QR payments and wallet owner UID for deposits.
  - `activitySchemaVersion: 1`.
  - Existing `createdAt`, `updatedAt`, type, direction, status, amount, fee, counterparty, and currency fields remain compatible.
- QR payment and deposit writes add these fields to their existing document write; no extra payment document or synchronous payment-path write is introduced.
- Represent withdrawals with deterministic projection documents such as `withdrawal_activity_<withdrawalId>` inside `wallet_transactions`, containing only safe presentation fields and `activityOwnerId`.
- Keep `withdrawals` and the accounting ledgers authoritative. Activity projections must never authorize withdrawals, move money, or drive reconciliation balances.
- Create/update the withdrawal projection within the same server transaction as every authoritative withdrawal state change. Centralize this in a shared projection helper used by ordinary and manual withdrawal paths.
- Add a scheduled idempotent reconciler to repair missing or stale withdrawal projections. Projection versions and source `updatedAt` prevent older state from replacing newer state.
- Add the composite index:
  - `activityOwnerId ASC`
  - `createdAt DESC`
  - document ID as the stable pagination tie-breaker.
- Exempt `wallet_transactions.createdAt` from automatic single-field indexing while retaining the required composite indexes. This reduces global sequential-index fan-out; Firestore identifies index fan-out as a primary write-latency factor. [Firestore best practices](https://firebase.google.com/docs/firestore/best-practices)
- Update rules so the new query is permitted only when `activityOwnerId == request.auth.uid`; preserve legacy ownership rules for old clients and deny all client writes. Emulator tests must prove the query itself guarantees ownership because Firestore rules are not result filters. [Secure Firestore queries](https://firebase.google.com/docs/firestore/security/rules-query)

## Client, History, and Popup

- Replace payment/deposit/withdrawal streams with:
  - `watchDriverBalance(driverId)`.
  - `watchDriverActivity(driverId, limit: 6)`.
- Start both listeners back-to-back during the existing early driver bootstrap. Neither waits for the other’s server response.
- Replace coordinator source state with `balance` and `activity`, each carrying cache/server freshness, pending-write metadata, and independent errors.
- Add listener epochs and awaited replacement cancellation so refresh, reconnection, logout, and user switching cannot leave duplicate listeners or accept stale callbacks.
- Derive from the unified six-item activity snapshot:
  - Home’s transaction list.
  - QR receipts for Receive.
  - The transaction popup.
  - Payment freshness from activity freshness.
- Receive shows only QR payments present within the shared latest six. It may therefore show fewer than six receipts when newer deposits or withdrawals occupy the window.
- Full history becomes one cursor-paginated query over `activityOwnerId`, `createdAt`, and document ID. It remains a bounded one-shot pagination flow, not an unbounded live listener.
- Remove reliance on a withdrawal collection listener:
  - Extend the wallet balance model with `activeWithdrawalId` and `activeWithdrawalStartedAt`.
  - Disable new withdrawals whenever the authoritative wallet has an active pointer, pending withdrawal balance, or recovery uncertainty.
  - Trigger existing pending-withdrawal HTTP recovery from fresh wallet revisions, connectivity return, and resume.
  - Treat withdrawal activity rows as presentation only.

### Unread popup

- Add a user-scoped local acknowledgement store containing:
  - schema version;
  - first-use baseline flag;
  - a bounded set of acknowledged transaction IDs.
- On first rollout/use, silently baseline the first server-confirmed latest-six snapshot. Existing historical transactions do not generate surprise popups.
- On later sessions, trusted cached unread transactions may open the popup immediately, clearly labelled as previously loaded/offline. Server-confirmed updates reconcile through the same stream.
- Popup eligibility occurs:
  - whenever Home becomes visible, including tab returns and foreground resume;
  - whenever a genuinely new transaction ID arrives while Home remains visible.
- Only one popup may exist at once. It is non-dismissible except through `OK`.
- While open, append newly arriving unread transaction IDs to the same scrollable popup, deduplicated. Retain overflow in an in-memory queue without another Firestore read.
- `OK` acknowledges exactly the transaction IDs displayed at press time. Status changes to an already acknowledged ID do not make it unread again.
- Update acknowledgement state in memory immediately, persist asynchronously, and retry failed local persistence. Logout clears in-memory state but retains the UID-scoped local acknowledgement record.
- If no unread items exist, no popup appears. Items older than the shared latest-six window remain available in full history but do not generate popup reads.

## Migration and Rollout

1. Deploy additive writer fields, withdrawal projections, rules, and indexes while existing clients continue unchanged.
2. Run resumable, checkpointed backfills:
   - deposits: `activityOwnerId = userId`;
   - received QR payments: `activityOwnerId = toUserId`;
   - withdrawals: create deterministic projections.
3. Validate malformed/missing timestamps separately; do not fabricate financial events.
4. Shadow-compare unified latest-six results against the current merged queries for sampled users and verify ordering, amounts, statuses, and completeness.
5. Release the new client path behind a default-off Remote Config flag, then ramp through internal, small production, and full cohorts.
6. Retain old query code, indexes, and rules for at least one supported-client rollback window.
7. After parity and rollback gates pass, remove the three driver activity listeners and their obsolete composite indexes.

Monitor P50/P95/P99 cache render, server-confirmed activity latency, listener errors/reconnects, active listener count, initial documents returned, withdrawal projection lag, and popup acknowledgement failures without logging IDs or personal data.

## Test and Acceptance Criteria

- Exactly two persistent Firestore listeners exist per authenticated driver session.
- Cold startup returns at most one wallet document plus six activity documents for the priority surface.
- Cache, server confirmation, offline/error-with-cache, reconnect, refresh, logout, and driver-switch transitions remain correct.
- New QR payments appear directly from their committed transaction document without waiting for an asynchronous projection.
- Deposits and every withdrawal status render correctly in unified order.
- Withdrawal authorization and recovery remain safe when projections are delayed or missing.
- Receive uses no additional payment listener and correctly filters the shared six-item feed.
- Popup tests cover first-use baseline, trusted cache, tab returns, resume, live arrivals, arrivals while open, duplicate snapshots, status-only updates, persistence failure, logout, and rapid navigation.
- Security-rule tests cover owner queries, cross-user denial, signed-out denial, old-client queries, and client-write denial.
- Backfill tests cover restart, duplicate execution, malformed records, partial failure, and parity reporting.
- Load testing must validate the unified composite index and listener at projected peak—not daily average—before full rollout.

## Assumptions

- The unified live window remains six transactions.
- Local read state intentionally does not sync across devices and resets after app-data removal.
- Home activation and live arrivals both trigger the popup when unread items exist.
- Cached popup rows are never labelled as newly server-confirmed.
- Student wallet architecture remains unchanged in this migration.
