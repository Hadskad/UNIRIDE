# Phase 6: Fallback And Recovery Rules

This document finalizes phase 6 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the end-to-end fallback and recovery plan required to make the hybrid realtime architecture reliable when websocket delivery, app lifecycle, network state, or notification delivery are imperfect.

It is intentionally aligned to the current repo implementation:

- [lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart) already owns cold-start and notification-open ride recovery for both students and riders.
- [lib/app/ride_recovery_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/ride_recovery_host.dart) already triggers startup recovery after auth, role, and profile are ready.
- [lib/services/ride_session_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_session_service.dart) already persists resumable student and rider ride sessions.
- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart) already owns the student-side local cache, offline queue, freshness tracking, and snapshot merge behavior.
- [lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart) already centralizes lifecycle-aware driver-offer polling and backoff.
- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart) already routes foreground FCM, notification taps, and local-notification taps.
- [lib/app/driver_tracking_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/driver_tracking_host.dart) already reconciles driver tracking on auth, connectivity, lifecycle, and ride-session changes.
- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart), [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart), and [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart) still own screen-level polling timers today.

## Goal

Phase 6 defines how the app stays correct when realtime delivery is delayed, dropped, stale, disconnected, or unavailable.

At the end of phase 6:

- realtime remains the first delivery path
- backend snapshots remain the authoritative recovery path
- local session and cache remain the continuity layer
- push notifications remain wake-up hints, not the source of truth
- fallback polling becomes centralized, bounded, and scenario-driven instead of screen-owned
- cold start, resume, reconnect, notification-open, and missed-event flows are explicit and testable

## Official Guardrails

This phase follows these external platform constraints:

- Firebase Cloud Messaging handles app interaction differently in foreground, background, and terminated states. `getInitialMessage()` and `onMessageOpenedApp` should both be handled for notification-driven app opens.
- Firebase Cloud Messaging requires the app to have opened at least once, and some platform states such as force-quit or swipe-away can prevent background delivery until the app is reopened.
- Supabase recommends private channels for production.
- Supabase Realtime authorization is enforced on private channels through `realtime.messages`.
- Supabase Flutter channels expose subscription status callbacks, so reconnect and failure handling should be driven by explicit channel state instead of assumptions.
- Supabase Broadcast replay is not something the Flutter client should depend on for this phase; authoritative snapshot recovery must remain the fallback.
- Supabase recommends cleaning up subscriptions when they are no longer needed.

Official references:

- Firebase Cloud Messaging for Flutter message handling: https://firebase.google.com/docs/cloud-messaging/flutter/receive
- Supabase Flutter subscribe reference: https://supabase.com/docs/reference/dart/subscribe
- Supabase Broadcast: https://supabase.com/docs/guides/realtime/broadcast
- Supabase Realtime authorization: https://supabase.com/docs/guides/realtime/authorization
- Supabase Realtime getting started: https://supabase.com/docs/guides/realtime/getting_started

## Current Recovery Baseline

### Startup recovery already exists

[lib/app/ride_recovery_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/ride_recovery_host.dart) already waits until auth, user type, and profile are ready, then calls `RideRecoveryService.recoverStartup(...)`.

[lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart) already:

- uses `RideSessionService` to discover a resumable ride
- loads local ride state through `SyncService`
- calls backend snapshots such as:
  - `fetchCurrentRide()`
  - `fetchCurrentDriverRide()`
- restores:
  - `WaitingForDriverScreen`
  - `RideMatchedScreen`
  - `ActiveRideScreen`

This is already the correct cold-start recovery backbone and must stay.

### Notification-open recovery already exists

[lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart) already:

- handles `getInitialMessage()` semantics through `FcmService.takeInitialMessage()`
- handles `onMessageOpenedApp`
- handles local-notification launch payloads
- routes ride opens through `RideRecoveryService.recoverFromNotification(...)`

This is already the correct notification-open recovery backbone and must stay.

### Student fallback already exists, but it is too screen-owned

Student ride recovery currently relies on:

- `SyncService.pollStatus(...)`
- screen-owned timers in:
  - [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart)
  - [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart)
- `StudentRidePollingPolicy`

This works today, but it duplicates fallback logic across screens and cannot remain the long-term recovery model once realtime is introduced.

### Driver-offer fallback already exists and should be reused

[lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart) already does several things correctly:

- pauses when the app is not resumed
- pauses when no visible consumer exists
- stops when the driver has an active ride
- does immediate refresh on resume, visibility changes, availability changes, and movement thresholds
- backs off using `DriverOffersPollingPolicy`

This is a strong fallback engine and should be kept, then wrapped by a realtime-first driver-offers service.

### Driver active-ride fallback already exists, but it is too screen-owned

[lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart) currently owns:

- a 10-second polling loop
- manual refresh behavior
- session persistence updates
- exit-on-cancel or exit-on-unassign behavior

That behavior must survive, but the timer itself should move out of the screen and into a shared ride recovery path.

### Driver location recovery already exists

[lib/app/driver_tracking_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/driver_tracking_host.dart) already reconciles:

- auth changes
- connectivity changes
- app resume
- rider session transitions
- driver availability changes

This host must stay because fallback and recovery are not only about ride state; driver presence also needs to recover cleanly after resume and reconnect.

## Locked Phase 6 Decisions

These decisions are locked for phase 6:

- `RideRecoveryService`, `RideRecoveryHost`, and `RideSessionService` stay.
- `SyncService` stays and remains the student-side authoritative local store.
- `DriverOffersPollingService` stays and becomes a fallback implementation detail of the driver-offers realtime service.
- `UnirideRoot` stays the notification routing surface.
- `DriverTrackingHost` stays the driver presence/tracking recovery surface.
- Screen-owned polling timers are removed only after the shared realtime-plus-fallback services are proven.
- Notification payloads are never trusted as authoritative state.
- Backend snapshots are the authoritative recovery path for cold start, resume, reconnect, and stale-channel repair.
- Realtime events are merged into local state only after sequencing and sanity checks.
- Flutter must not depend on Realtime replay for correctness.

## Authoritative Source By Scenario

Phase 6 should make the source of truth explicit for each failure mode.

### Normal live operation

- first source: Supabase Broadcast
- second source: local state already merged from prior snapshots

### Cold app start

- first source: `RideSessionService`
- second source: backend snapshot through `RideRecoveryService`
- third source: local `SyncService` cache if offline

### Notification tap or terminated launch

- first source: notification wake-up only
- authoritative source: `RideRecoveryService` backend snapshot recovery

### App resume

- authoritative source: immediate snapshot refresh for active ride or offers context
- realtime resumes only after recovery refresh starts or completes

### Websocket disconnect or stale subscription

- authoritative source: existing local state while bounded polling or forced snapshot refresh runs

### Worker lag or missed events

- authoritative source: backend snapshot endpoints
- realtime is treated as delayed, not correct by default

## Target Recovery Architecture

Phase 6 should centralize fallback rules into shared services, not screens.

### Keep and extend these existing services

- `SyncService`
- `RideRecoveryService`
- `RideSessionService`
- `DriverOffersPollingService`

### Extend or add these realtime-first services

- `RideRealtimeService`
- `DriverOffersRealtimeService`

### Add small recovery-state models

Recommended additions:

- `lib/models/realtime/realtime_health_state.dart`
- `lib/models/realtime/recovery_reason.dart`

These should capture:

- connected
- connecting
- stale
- degraded
- disconnected
- recovering

Reason categories should include:

- app resume
- reconnect
- notification
- cold start
- stale timeout
- auth refresh
- manual refresh
- worker lag suspicion

This is preferable to scattering booleans across screens.

## Recovery Rules To Implement

### 1. Cold start

Rule:

- continue using `RideRecoveryHost` and `RideRecoveryService` as the only cold-start routing entrypoint
- after recovery resolves the active ride context, attach the corresponding realtime subscription
- if offline, restore from local session and cache first, then defer authoritative refresh until connectivity returns

What stays:

- `RideSessionService`
- `RideRecoveryService`
- `RideRecoveryHost`

What changes:

- `RideRecoveryService` should notify the realtime services which ride or offer context is now active
- screens should no longer decide cold-start recovery themselves

### 2. App resume

Rule:

- on resume, do not trust the channel blindly
- always trigger immediate recovery for any active context:
  - student waiting or matched ride
  - driver offers if the user is an available rider
  - driver active ride if a rider session is active

Current repo alignment:

- `WaitingForDriverScreen`, `RideMatchedScreen`, `DriverOffersPollingService`, `DriverTrackingHost`, and `UnirideRoot` already do resume work independently

What changes:

- move ride resume refresh out of `WaitingForDriverScreen` and `RideMatchedScreen`
- move active-ride periodic recovery ownership out of `ActiveRideScreen`
- keep `DriverTrackingHost.handleAppResumed()` behavior, but coordinate it with offers recovery

### 3. Notification tap and foreground ride notifications

Rule:

- notification taps continue to route through `RideRecoveryService`
- foreground ride notifications should request a realtime-aware recovery refresh, not call a raw screen poll path

Current repo alignment:

- `UnirideRoot._refreshRideStatus(...)` currently calls `SyncService.pollStatus(...)`

What changes:

- replace direct `sync.pollStatus()` calls in `UnirideRoot` with:
  - `RideRealtimeService.recoverNow(...)` when a relevant ride context is already active
  - otherwise `RideRecoveryService.recoverFromNotification(...)`
- keep driver `new_ride_request` local notifications as the wake-up mechanism, but let the driver-offers service decide whether it needs a forced snapshot fetch

### 4. Websocket disconnect and stale channel

Rule:

- losing the channel must not clear UI state immediately
- losing the channel must start bounded recovery

Expected behavior:

- keep the last authoritative local state visible
- mark the channel degraded or stale
- trigger snapshot refresh immediately or after a bounded stale window
- enable fallback polling while degraded
- return to realtime-first mode only after resubscribe and successful refresh

Current repo alignment:

- `DriverOffersPollingService` already has bounded, policy-driven polling behavior
- `SyncService` already tracks ride freshness

What changes:

- `RideRealtimeService` needs explicit stale detection and recovery timers
- `DriverOffersRealtimeService` should activate `DriverOffersPollingService` when channel health drops

### 5. Token refresh, auth change, or logout

Rule:

- auth changes must reset channel state safely
- auth refresh must resubscribe channels that depend on private-channel auth
- logout must tear down channels and user-bound caches

Current repo alignment:

- `UnirideRoot` already refreshes FCM registration on resume and auth changes
- `DriverTrackingHost` already reacts to auth changes

What changes:

- realtime services must expose:
  - `handleAuthChanged()`
  - `handleSignedOut()`
  - `handleTokenRefreshed()`
- `RideRecoveryService.reset()` and `RideSessionService.clear()` remain the route/session cleanup path

### 6. Worker lag and missed-event repair

Rule:

- if the worker is delayed or a broadcast is missed, the UI must repair itself through snapshots

Examples:

- a student is waiting but no search-progress or acceptance event arrives within the freshness SLA
- a driver opens the requests sheet after receiving a `new_ride_request` push but the realtime offer has not shown up
- a rider has an active ride but no progress event arrives after app resume

Required response:

- force backend snapshot refresh
- do not wait indefinitely for the next broadcast

### 7. Duplicate and out-of-order event handling

Rule:

- clients must tolerate duplicate and late events

Implementation expectation:

- reduce ride-state events using stable identifiers and monotonic timestamps such as:
  - `rideId`
  - `offerId`
  - `updatedAt`
  - `fareCalculatedAt`
  - search progress timestamps
- ignore events older than the last authoritative merged state
- do not let a stale `waiting` event overwrite a newer `accepted` snapshot

Current repo alignment:

- `SyncService._mergeSnapshot(...)` already protects some local pending-status cases

What changes:

- realtime reducers must enforce ordering before mutating local state

## What To Add, Replace, And Remove

### Add

- explicit recovery-health models
- recovery reasons and stale-detection thresholds
- service-level APIs for:
  - resume recovery
  - reconnect recovery
  - notification-triggered recovery
  - manual refresh
  - degraded-mode fallback

### Replace

- replace screen-owned ride polling with shared service-owned recovery
- replace `UnirideRoot` foreground ride polling refresh with realtime-aware recovery dispatch

### Remove after cutover

- `_pollTimer` and lifecycle polling ownership in:
  - [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart)
  - [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart)
- `_statusTimer` in [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart)
- direct ride-status polling refresh path in [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart)

## Phase Breakdown

The implementation should be broken into phases and completed in order.

## Phase 1: Define Recovery Contracts And Health State

### Goal

Standardize how services represent connection health, staleness, and recovery triggers.

### Deliverables

- add typed recovery-health models
- add typed recovery-reason models
- define stale windows and freshness SLAs for:
  - driver offers
  - waiting or matched rides
  - rider active rides
- add service interfaces for:
  - `recoverNow(reason)`
  - `handleAppResumed()`
  - `handleConnectivityRestored()`
  - `handleAuthChanged()`

### Repo-specific impact

Expected files:

- `lib/models/realtime/realtime_health_state.dart`
- `lib/models/realtime/recovery_reason.dart`
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`

### Test before moving on

- recovery reasons are explicit and testable
- stale windows can be advanced deterministically with fake time
- services expose degraded vs connected state without UI-specific booleans

## Phase 2: Centralize Student Ride Fallback In `RideRealtimeService`

### Goal

Move student ride fallback decisions out of `WaitingForDriverScreen` and `RideMatchedScreen`.

### Deliverables

- extend `RideRealtimeService` to own:
  - active student ride subscription state
  - stale detection
  - bounded snapshot fallback
  - resume recovery
- extend `SyncService` with an explicit API for authoritative realtime merges
- keep existing screen timers temporarily in shadow mode until parity is proven

### Repo-specific impact

Expected files:

- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart)
- `lib/services/ride_realtime_service.dart`
- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart)
- [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart)

### Test before moving on

- waiting ride recovery refreshes correctly on resume
- matched ride recovery refreshes correctly on resume
- stale-channel fallback triggers a snapshot refresh
- duplicate events do not corrupt `SyncService`

## Phase 3: Centralize Driver Offers Fallback In `DriverOffersRealtimeService`

### Goal

Make driver-offer fallback use the existing polling service behind a realtime-first wrapper.

### Deliverables

- `DriverOffersRealtimeService` owns:
  - channel subscription
  - stale detection
  - visibility-aware degraded mode
  - fallback activation into `DriverOffersPollingService`
- preserve current behavior:
  - one poller per session
  - sheet vs home coordination
  - active-ride suppression
  - resume and movement-triggered refreshes

### Repo-specific impact

Expected files:

- `lib/services/driver_offers_realtime_service.dart`
- [lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart)
- [lib/screens/driver_home_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_home_screen.dart)
- [lib/screens/driver_requests_list.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_requests_list.dart)

### Test before moving on

- if the driver-offers channel disconnects, offers polling activates
- app resume forces offers recovery
- notification wake-up with no immediate broadcast still ends in a snapshot fetch
- no duplicate offer rows appear

## Phase 4: Integrate Cold-Start And Notification Recovery

### Goal

Preserve the current startup and notification-open path while making it realtime-aware.

### Deliverables

- keep `RideRecoveryHost` and `RideRecoveryService`
- after successful recovery, attach the relevant realtime subscription automatically
- replace `UnirideRoot` ride foreground refresh logic with realtime-aware recovery dispatch
- keep local-notification wake-up behavior for driver ride requests

### Repo-specific impact

Expected files:

- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart)
- [lib/app/ride_recovery_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/ride_recovery_host.dart)
- [lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart)
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`

### Test before moving on

- terminated launch from a ride notification restores the right screen
- background notification tap restores the right screen
- foreground ride notifications trigger authoritative refresh without direct screen polling
- driver ride-request local notifications still open the requests surface

## Phase 5: Integrate Resume, Connectivity, And Auth Recovery

### Goal

Coordinate lifecycle, connectivity, and auth transitions across all recovery surfaces.

### Deliverables

- app resume triggers:
  - `DriverLocationService.handleAppResumed()`
  - driver offers recovery if rider and available
  - ride-state recovery if a ride session is active
- connectivity restore triggers:
  - pending sync flush
  - channel resubscribe and snapshot reconciliation
- auth refresh triggers:
  - channel re-auth and resubscribe
- logout triggers:
  - channel teardown
  - ride recovery state reset
  - user-bound realtime cache cleanup

### Repo-specific impact

Expected files:

- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart)
- [lib/app/driver_tracking_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/driver_tracking_host.dart)
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`
- future `lib/services/supabase_auth_bridge.dart`

### Test before moving on

- resume recovery is idempotent
- repeated connectivity flaps do not create duplicate recovery loops
- auth refresh does not leak stale subscriptions
- logout clears active subscriptions and does not reopen ride screens

## Phase 6: Add Worker-Lag Repair And Event Ordering Guards

### Goal

Make the app self-heal when broadcasts arrive late, out of order, or not at all.

### Deliverables

- add monotonic event-reduction rules
- add stale-event drop rules
- add snapshot repair when:
  - expected events do not arrive within the SLA
  - an FCM hint arrives but the corresponding realtime state does not
  - current state and event sequence disagree

### Repo-specific impact

Expected files:

- `lib/models/realtime/driver_offer_event.dart`
- `lib/models/realtime/ride_state_event.dart`
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`
- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart)

### Test before moving on

- older events are ignored
- duplicate events are harmless
- stale waiting events cannot overwrite accepted or completed state
- missing offer broadcasts are repaired through snapshot fallback

## Phase 7: Remove Screen-Owned Polling And Finalize Shared Recovery

### Goal

Finish the cutover from screen-owned fallback to service-owned fallback.

### Deliverables

- remove `_pollTimer` and lifecycle polling from:
  - `WaitingForDriverScreen`
  - `RideMatchedScreen`
- remove `_statusTimer` from `ActiveRideScreen`
- keep manual refresh actions where they are useful
- leave screens as presentation and navigation layers over shared state

### Repo-specific impact

Expected files:

- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart)
- [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart)
- [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart)
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`

### Test before moving on

- waiting screen still transitions to matched correctly
- matched screen still requeues to waiting correctly
- active ride still exits on cancel or unassign correctly
- manual refresh still works where exposed

## Phase 8: Verification, Rollback, And Cleanup

### Goal

Make the new recovery behavior observable and reversible.

### Deliverables

- add structured logs or diagnostics for:
  - reconnect
  - stale timeout
  - snapshot fallback
  - notification-triggered recovery
  - auth-triggered resubscribe
- add rollback switches so polling can temporarily retake ownership if needed
- remove dead duplicate fallback code once confidence is established

### Repo-specific impact

Expected files:

- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`
- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart)
- diagnostics surfaces if you choose to expose them in settings or debug UI

### Test before moving on

- fallback activation is observable in logs or diagnostics
- disabling realtime still leaves a working bounded fallback path
- recovery does not loop endlessly on a permanently broken channel

## Test Strategy

Phase 6 should be verified with service tests first, then widget and integration tests.

### Service tests

- stale timeout behavior
- reconnect behavior
- auth refresh behavior
- notification-triggered recovery
- duplicate and out-of-order event reduction

### Widget tests

- waiting-screen transition without local timers
- matched-screen transition without local timers
- active-ride exit logic without periodic poll ownership

### Integration tests

- cold start into waiting ride
- cold start into matched ride
- cold start into active rider ride
- terminated launch from push notification
- background-to-foreground resume with a stale channel
- offline start followed by reconnect

## Cutover And Rollback

### Cutover rule

Do not remove any current fallback path until:

- the corresponding shared service recovery path exists
- the corresponding scenario tests pass
- resume, reconnect, and notification-open have been manually verified

### Rollback posture

Rollback remains straightforward if phase 6 is implemented in slices because:

- `RideRecoveryService` already exists
- `RideSessionService` already exists
- `SyncService` already exists
- `DriverOffersPollingService` already exists
- command writes still go through the backend HTTP APIs

If a shared realtime recovery slice misbehaves:

- fall back to service-owned polling
- if necessary, temporarily re-enable the older screen-owned polling while preserving the same local data model

## Non-Goals For Phase 6

These are out of scope here:

- backend worker implementation details
- Supabase RLS SQL authoring
- replacing FCM
- replacing `RideRecoveryService` with direct route logic in screens
- using notification payloads as authoritative ride state

## Implementation Summary

Phase 6 is complete when all of these are true:

- cold start, resume, reconnect, and notification-open recovery are explicit and centralized
- waiting, matched, and active-ride screens no longer own polling timers
- driver offers degrade to bounded polling cleanly when realtime is stale or disconnected
- ride-state services repair missed or late events through authoritative snapshots
- `RideRecoveryService`, `RideSessionService`, `SyncService`, `UnirideRoot`, and `DriverTrackingHost` remain the backbone of reliability

This is the implementation-ready phase 6 plan for UniRide fallback and recovery rules.
