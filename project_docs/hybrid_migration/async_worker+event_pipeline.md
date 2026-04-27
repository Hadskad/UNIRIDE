# Phase 3: Async Worker And Event Pipeline

This document finalizes phase 3 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the async worker and event pipeline required to move UniRide's hot matching, notification, and realtime delivery work out of the web request path.

It is intentionally aligned to the current repo implementation:

- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js) currently starts the ride notification sweep inside the API process
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js) currently triggers initial ride-request fanout off the HTTP request path
- [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js) currently triggers driver catch-up fanout off the location endpoint
- [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js) and [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js) currently send student ride-status pushes inline
- [server/notificationService.js](/C:/Users/HP/flutter_projects/uniride/server/notificationService.js) currently mixes matching, sweep scheduling, FCM transport, and dedupe logic
- [server/test/notification-service.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/notification-service.test.js) already captures important behavior that phase 3 must preserve

## Goal

Phase 3 moves all ride-request fanout, search expansion, driver catch-up, and ride-state delivery side effects onto a dedicated worker while preserving the current product behavior.

At the end of phase 3:

- the web API writes source-of-truth rows and enqueues outbox work only
- a separate worker consumes the outbox and performs side effects
- no sweep runs inside the web process
- no request handler performs ride fanout or catch-up search inline
- current FCM behavior remains functionally unchanged
- realtime Broadcast emits from the worker after durable state is written

## Official Guardrails

This phase follows these external platform constraints:

- Render background workers are the correct place for long-running async processing, not the web service.
- Supabase RPC and database functions remain the atomic boundary for multi-row state transitions and outbox claiming.
- Supabase Broadcast remains the realtime publish path.
- External delivery is inherently at-least-once, so handlers must be idempotent and replay-safe.

Official references:

- Render background workers: https://render.com/docs/background-workers
- Render service types: https://render.com/docs/service-types
- Supabase database functions: https://supabase.com/docs/guides/database/functions
- Supabase RPC: https://supabase.com/docs/client/rpc
- Supabase Broadcast: https://supabase.com/docs/guides/realtime/broadcast

## Current Repo Baseline

### What the API process does today

The web service currently owns background behavior that should not stay in the request tier:

- `main()` in [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js) starts `startRideRequestNotificationSweep(...)`
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js) schedules initial ride-request notifications after writing the ride
- [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js) triggers availability catch-up fanout after location upserts
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js) sends student accepted, cancelled, and completed pushes inline
- [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js) sends student status pushes inline for admin-triggered ride updates

This makes the API process heavier than it should be, and it becomes unsafe if the web service is ever scaled to multiple instances because each instance could run its own sweep.

### Matching and notification behavior that must be preserved

The worker must preserve the semantics already encoded in:

- [server/matchingService.js](/C:/Users/HP/flutter_projects/uniride/server/matchingService.js)
- [server/notificationService.js](/C:/Users/HP/flutter_projects/uniride/server/notificationService.js)
- [server/test/notification-service.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/notification-service.test.js)

Behavior that must remain as-is:

- search radius grows by ride age using `MATCH_STEP_METERS`, `MATCH_MAX_METERS`, and `MATCH_STEP_INTERVAL_MS`
- a new ride initially notifies only drivers within the current first-step radius
- later search expansion reaches wider radii over time
- a driver is not re-notified for the same ride once already notified
- stale drivers are excluded using `DRIVER_STALE_MS`
- keepalive freshness still allows stationary drivers to remain discoverable
- a newly available driver can still receive catch-up notification for matching waiting rides
- student push copy, notification channel IDs, tags, and sounds remain unchanged

### Current storage and runtime shape

Important repo facts:

- storage is effectively Supabase-first in production through [server/storage/index.js](/C:/Users/HP/flutter_projects/uniride/server/storage/index.js)
- the server is CommonJS, not TypeScript
- there is no queue framework in the repo today
- current tests already rely on SQLite mirrors through [server/test-support/helpers.js](/C:/Users/HP/flutter_projects/uniride/server/test-support/helpers.js)

That means phase 3 should:

- use the phase 2 Postgres outbox as the queue
- keep the worker as a plain Node and CommonJS process
- extend the SQLite test mirror instead of introducing a second testing stack

## Locked Phase 3 Decisions

These decisions are locked for phase 3:

- The worker will be a separate Render Background Worker service, not a thread inside the API process.
- Initial deployment uses one worker instance for simplicity and lower rollout risk.
- Outbox work is claimed through backend-only RPC functions, not by ad hoc row updates from Node.
- The worker will use bounded polling with jitter and reconciliation, not in-memory ride timers.
- Driver offer persistence happens before FCM and Broadcast delivery.
- The worker will dual-write legacy `public.ride_notifications` compatibility marks until phase 5 cutover removes that dependency.
- Current FCM behavior remains functionally unchanged. Only the trigger path changes.
- Side effects are treated as at-least-once; database state must be exactly-once or effectively exactly-once.

## Target Runtime Topology

### API service

Responsibilities:

- validate and authorize requests
- execute phase 2 RPC and database functions
- return authoritative HTTP snapshots
- never run ride sweeps or ride fanout work

### Worker service

Responsibilities:

- claim outbox work
- execute event handlers
- update `internal.driver_offers`
- update `internal.ride_search_state`
- update compatibility `public.ride_notifications` while still needed
- send FCM
- publish Supabase Broadcast messages
- reconcile missing `search.expansion_due` events

### Supabase

Responsibilities:

- source-of-truth storage
- outbox storage
- RPC boundaries
- durable search scheduling state
- Broadcast publish plane

## Target Module Layout

Phase 3 should introduce this server-side module structure:

- `server/worker.js`
  - worker entrypoint
- `server/worker/loop.js`
  - polling loop
  - claim, process, fail, and complete orchestration
  - graceful shutdown
- `server/worker/handlers/rideRequested.js`
- `server/worker/handlers/searchExpansionDue.js`
- `server/worker/handlers/driverAvailabilityRefreshed.js`
- `server/worker/handlers/rideAccepted.js`
- `server/worker/handlers/rideRequeued.js`
- `server/worker/handlers/rideCancelled.js`
- `server/worker/handlers/rideCompleted.js`
- `server/worker/handlers/rideStatusChanged.js`
- `server/worker/dispatcher.js`
  - event-type-to-handler routing
- `server/services/fcmService.js`
  - current FCM send helpers moved out of `notificationService`
- `server/services/realtimePublisher.js`
  - Supabase Broadcast helpers
- `server/services/matchingPlanner.js`
  - age-based radius logic and eligible-driver lookup wrappers
- `server/services/searchReconciler.js`
  - ensures due expansions are enqueued after restarts or failures

Existing files to refactor:

- [server/notificationService.js](/C:/Users/HP/flutter_projects/uniride/server/notificationService.js)
  - keep only reusable transport and payload helpers during migration
  - retire sweep orchestration ownership
- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
  - remove `startRideRequestNotificationSweep(...)` once cutover is complete
- [server/rideController.js](/C:/Users/HP/flutter_projects/uniride/server/rideController.js)
  - remove initial fanout side effects
  - remove inline student push side effects after cutover
- [server/driverController.js](/C:/Users/HP/flutter_projects/uniride/server/driverController.js)
  - remove inline availability catch-up side effects
- [server/adminController.js](/C:/Users/HP/flutter_projects/uniride/server/adminController.js)
  - remove inline student push side effects after cutover

## Storage And RPC Additions

Phase 3 depends on the phase 2 schema and RPC foundation and adds worker-facing store wrappers.

### New store responsibilities in `supabaseStores`

Add RPC and store wrappers for:

- `api.claim_outbox_batch`
- `api.complete_outbox_event`
- `api.fail_outbox_event`
- read and write helpers for `internal.driver_offers`
- read and write helpers for `internal.ride_search_state`
- compatibility helpers for `public.ride_notifications`
- optional helper to enqueue `search.expansion_due` if reconciliation finds a missing due event

### New store responsibilities in `sqliteStores`

SQLite should mirror just enough worker behavior to keep server tests fast:

- internal tables for `driver_offers`, `ride_search_state`, and `outbox_events`
- claim, fail, and complete helpers that mimic Supabase RPC behavior
- compatibility `ride_notifications` writes

### Important compatibility rule

Until `/ride-status/:rideId` is switched to `internal.ride_search_state`, the worker must continue updating `public.ride_notifications` compatibility rows so current search-progress responses remain correct.

This matters because the current API still reads `searchProgress` from `ride_notifications`.

## Worker Loop Contract

### Worker process behavior

The worker loop should:

- start with a unique `workerId`
- claim a bounded batch of ready events
- dispatch each event by `event_type`
- mark each event `processed` or `failed`
- sleep with jitter when no work is available
- run reconciliation on a fixed cadence
- stop accepting new work on `SIGTERM` or `SIGINT`
- finish or fail in-flight work before exiting

### Initial worker environment variables

Add explicit worker env controls:

- `WORKER_BATCH_SIZE`
- `WORKER_IDLE_SLEEP_MS`
- `WORKER_ERROR_BACKOFF_MS`
- `WORKER_RECONCILE_INTERVAL_MS`
- `WORKER_MAX_EVENT_CONCURRENCY`
- `WORKER_FCM_CONCURRENCY`
- `WORKER_BROADCAST_CONCURRENCY`

Recommended initial posture:

- one worker instance
- low to moderate concurrency
- prioritize correctness and observability over raw throughput

### Claiming and completion rules

- events are claimed only through `api.claim_outbox_batch`
- `processed` or `failed` is written only by the worker that owns `locked_by`
- `failed` events re-enter the queue through `available_at`
- the loop must never mutate `internal.outbox_events` directly outside the RPC boundary

## Matching And Delivery Semantics

Phase 3 must preserve current repo semantics exactly unless later product changes are explicitly approved.

### Matching rules to preserve

- ride age determines current search step and radius
- the current step is derived from `rides.created_at`, not from event retry count
- newly created rides notify nearby drivers immediately at the current first-step radius
- later expansion reaches more distant drivers over time
- a driver is notified at most once for a given ride in current product behavior

### Driver offer rules to preserve

- no time-based expiry for offers
- a driver can still accept later while the ride is still valid
- offers disappear only when:
  - the driver accepts
  - the driver dismisses
  - another driver accepts
  - the ride is cancelled
  - the ride completes
  - the ride is explicitly requeued or recalculated in a way that withdraws old offers

### Notification rules to preserve

Worker FCM payloads must preserve:

- notification title and body
- channel IDs
- tags
- sound behavior

These should be moved intact from `notificationService` into `fcmService`, not rewritten ad hoc.

## Event Handler Contracts

### `ride.requested`

Input source:

- produced by `api.create_ride_request`

Handler responsibilities:

- verify ride still exists and is still `waiting`
- compute the current step and radius from ride age
- find eligible available drivers using the same freshness and bounding logic used today
- create `pending` `driver_offers` rows for newly targeted drivers only
- update `internal.ride_search_state`
- write compatibility `ride_notifications` marks for newly notified drivers
- send the current ride-request FCM notification to the targeted drivers
- publish `offer.created`
- publish `ride.search_progress`
- ensure the next search expansion is representable via `next_expansion_at`

Behavior parity note:

- this handler replaces `notifyNearbyRidersNewRequest(...)`

### `search.expansion_due`

Input source:

- produced by reconciliation when a ride is due for the next age-based expansion

Handler responsibilities:

- verify ride still exists and is still `waiting`
- verify search state is still `searching`
- recompute the current age-based step
- ignore stale events that are behind the current state
- find newly eligible drivers not previously notified for that ride
- create `pending` `driver_offers` for those drivers only
- update `ride_search_state`
- write compatibility `ride_notifications`
- send the same ride-request FCM payload to new drivers
- publish `offer.created`
- publish updated `ride.search_progress`
- advance `next_expansion_at` if more expansion remains

Behavior parity note:

- this replaces the current interval sweep in `notificationService`

### `driver.availability.refreshed`

Input source:

- produced after `POST /driver-location` makes a driver newly eligible for catch-up search

Handler responsibilities:

- verify the driver is still fresh and available
- find rides whose current search radius includes this driver
- skip rides where the driver was already notified for that ride
- create `pending` `driver_offers` only where appropriate
- update affected `ride_search_state`
- write compatibility `ride_notifications`
- send the same ride-request FCM payload
- publish `offer.created`
- publish updated `ride.search_progress` where counts change

Behavior parity note:

- this replaces `notifyDriverAvailabilityCatchUp(...)`

### `ride.accepted`

Input source:

- produced by `api.claim_ride_acceptance`

Handler responsibilities:

- send the current student "ride accepted" push
- publish `ride.accepted`
- publish `offer.accepted_elsewhere` to sibling drivers whose offers were withdrawn

### `ride.requeued`

Input source:

- produced by `api.requeue_accepted_ride`

Handler responsibilities:

- publish `ride.waiting`
- immediately re-run current-step offer generation for the requeued ride
- publish new `offer.created`
- update compatibility `ride_notifications`

### `ride.cancelled`

Input source:

- produced by `api.cancel_waiting_or_accepted_ride`

Handler responsibilities:

- send the current student "ride cancelled" push
- publish `ride.cancelled`
- publish `offer.withdrawn` to affected drivers

### `ride.completed`

Input source:

- produced by `api.complete_active_ride`

Handler responsibilities:

- send the current student "ride completed" push
- publish `ride.completed`

### `ride.status_changed`

Input source:

- produced by `api.update_active_ride_progress`

Handler responsibilities:

- publish `ride.status_changed`

## Reconciliation Strategy

The worker must not depend on per-ride in-memory timers.

Instead:

- `ride_search_state.next_expansion_at` is the durable schedule source of truth
- reconciliation runs every `WORKER_RECONCILE_INTERVAL_MS`
- reconciliation finds rides where:
  - `status = 'searching'`
  - `next_expansion_at <= now`
- reconciliation ensures a matching `search.expansion_due` event exists

This makes the system restart-safe and avoids duplicating the current fragile global interval sweep.

## Delivery Ordering And Idempotency

### Required ordering inside handlers

Handlers should follow this order:

1. verify current authoritative state
2. persist internal state changes
3. write compatibility state if still required
4. perform external side effects:
   - FCM
   - Broadcast
5. mark the outbox event processed

### Idempotency expectations

- internal state must be safe to reapply
- `driver_offers` active uniqueness prevents duplicate pending offers
- compatibility `ride_notifications` upserts remain replay-safe
- FCM and Broadcast are treated as at-least-once
- clients must be able to tolerate duplicate offer and state events by stable identifiers

## Observability

Phase 3 should add structured logs for:

- worker startup and shutdown
- outbox batch claims
- event handler start and finish
- event retries and failures
- FCM send results
- Broadcast publish results
- reconciliation runs
- shadow-mode mismatch detection if both old and new paths are temporarily active

Recommended log fields:

- `workerId`
- `eventId`
- `eventType`
- `aggregateType`
- `aggregateId`
- `attemptCount`
- `elapsedMs`

## Rollout Slices

The implementation should be broken into slices that can be tested before moving forward.

### Slice 1: Worker bootstrap and outbox plumbing

Deliverables:

- add `server/worker.js`
- add `server/worker/loop.js`
- add outbox claim, fail, and complete wrappers in `supabaseStores` and `sqliteStores`
- add worker `npm` scripts
- no business handlers yet

Test before moving on:

- worker boots and shuts down cleanly
- worker claims events through the RPC boundary
- worker marks events processed or failed correctly
- two concurrent workers do not claim the same event

Files expected:

- `server/worker.js`
- `server/worker/loop.js`
- `server/package.json`
- `server/storage/supabaseStores.js`
- `server/storage/sqliteStores.js`
- `server/test/worker-loop.test.js`

### Slice 2: Extract transport helpers without changing behavior

Deliverables:

- move FCM send helpers and payload builders out of `notificationService`
- keep behavior unchanged
- keep existing tests green

Test before moving on:

- current ride-request, ride-accepted, ride-cancelled, and ride-completed FCM payloads are unchanged
- `notification-service` tests still pass

Files expected:

- `server/services/fcmService.js`
- `server/notificationService.js`
- targeted tests for payload parity

### Slice 3: `ride.requested` handler in shadow mode

Deliverables:

- implement `ride.requested` handler
- worker writes `driver_offers`, `ride_search_state`, and compatibility `ride_notifications`
- worker sends initial ride-request FCM notifications
- API can keep legacy direct initial fanout temporarily during comparison if needed

Test before moving on:

- only first-step drivers are notified
- no duplicate `pending` offers are created on retry
- compatibility `ride_notifications` matches expected notified drivers
- current request response shape does not change

Files expected:

- `server/worker/handlers/rideRequested.js`
- `server/services/matchingPlanner.js`
- `server/test/worker-handlers.test.js`

### Slice 4: `search.expansion_due` and reconciliation

Deliverables:

- implement due-expansion reconciliation
- implement `search.expansion_due` handler
- shadow current interval sweep behavior

Test before moving on:

- wider-step drivers are notified when the ride ages into the next step
- already-notified drivers are not notified again
- restart does not lose due expansions
- reconciliation does not enqueue duplicate due events

Files expected:

- `server/services/searchReconciler.js`
- `server/worker/handlers/searchExpansionDue.js`
- tests migrated from current sweep semantics

### Slice 5: `driver.availability.refreshed`

Deliverables:

- replace inline availability catch-up with outbox-driven catch-up

Test before moving on:

- a newly eligible driver receives catch-up notification for matching rides
- stale drivers are still excluded
- keepalive freshness still works
- retries do not duplicate offers or duplicate compatibility marks

Files expected:

- `server/worker/handlers/driverAvailabilityRefreshed.js`
- updates to `server/driverController.js`
- dedicated handler tests

### Slice 6: Ride-state side effect handlers

Deliverables:

- implement handlers for:
  - `ride.accepted`
  - `ride.requeued`
  - `ride.cancelled`
  - `ride.completed`
  - `ride.status_changed`
- move student push side effects and Broadcast publishing into the worker

Test before moving on:

- student push copy and metadata remain unchanged
- sibling offers are withdrawn after acceptance
- requeue regenerates waiting-state delivery correctly
- admin-triggered and normal ride-state changes behave the same

Files expected:

- handler files for each ride-state event
- updates to `server/rideController.js`
- updates to `server/adminController.js`

### Slice 7: API cutover

Deliverables:

- remove direct initial fanout from `rideController`
- remove direct catch-up from `driverController`
- remove inline student notifications from `rideController` and `adminController`

Test before moving on:

- API response shapes and status codes remain unchanged
- worker now owns all ride side effects
- no duplicate notifications occur when both code paths are disabled and enabled correctly

### Slice 8: Remove the in-process sweep

Deliverables:

- remove `startRideRequestNotificationSweep(...)` from [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
- worker is now the only source of search expansion and ride fanout

Test before moving on:

- web process no longer runs background sweep logic
- multiple web instances no longer risk duplicate sweeps
- worker alone preserves behavior under restart

## Phase 3 Test Strategy

### Reuse existing tests as behavioral oracles

The current tests in [server/test/notification-service.test.js](/C:/Users/HP/flutter_projects/uniride/server/test/notification-service.test.js) should be retained temporarily and then mirrored into worker-handler tests.

They already encode:

- first-step radius correctness
- expansion without duplicate re-notify
- driver availability catch-up
- stale-driver exclusion
- keepalive freshness behavior

### Add new worker-specific tests

Add:

- `server/test/worker-loop.test.js`
  - claiming
  - shutdown
  - retry behavior
- `server/test/worker-handlers.test.js`
  - per-event handler behavior
- optional targeted tests per handler file if the suite becomes large

### Test order

Run tests in this order during implementation:

1. loop and outbox claim tests
2. FCM payload parity tests
3. `ride.requested`
4. `search.expansion_due`
5. `driver.availability.refreshed`
6. ride-state handlers
7. controller cutover regression tests

## Cutover And Rollback

### Cutover rule

Do not remove a legacy side-effect path until:

- the corresponding worker handler exists
- tests for that handler pass
- shadow-mode comparison is clean

### Rollback posture

Rollback is straightforward until the final sweep removal:

- API remains authoritative for core ride state
- legacy compatibility `ride_notifications` still exist
- old request-side notification code can be temporarily re-enabled if the worker path misbehaves

## Non-Goals For Phase 3

These are out of scope here:

- mobile realtime subscription implementation
- final RLS policy SQL
- replacing FCM
- PostGIS or geospatial redesign
- removing polling fallback from the mobile app

## Implementation Summary

Phase 3 is complete when all of these are true:

- the worker runs as a dedicated Render Background Worker service
- the web API no longer runs the ride sweep
- the web API no longer performs ride fanout or driver catch-up inline
- student ride-state pushes are worker-owned
- current notification behavior is preserved
- search expansion remains age-based and replay-safe
- outbox processing is bounded, observable, and idempotent
- all rollout slices have passing tests before the next slice begins

This is the implementation-ready phase 3 plan for UniRide's async worker and event pipeline.
