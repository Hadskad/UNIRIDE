# Phase 4: Mobile App Changes

This document finalizes phase 4 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the mobile-app work required to move UniRide to a realtime-first client with polling fallback.

It is intentionally aligned to the current repo implementation:

- [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart) currently builds all core services and providers, but there is no Supabase client or realtime dependency yet.
- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart) already owns the student-side local cache, offline queue, and snapshot merge logic.
- [lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart) and [lib/services/ride_session_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_session_service.dart) already own cold-start and notification-open ride recovery.
- [lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart) already centralizes driver-offer polling and visibility/lifecycle throttling.
- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart), [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart), and [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart) still own screen-level polling timers today.
- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart) already owns push-notification routing and foreground refresh behavior.

## Goal

Phase 4 adds a realtime client layer that:

- receives driver offers through Supabase Broadcast private channels
- receives ride-state updates through Supabase Broadcast private channels
- keeps the existing HTTP APIs as the command plane and fallback snapshot source
- preserves UniRide's current offline queueing, cold-start recovery, and push-notification wake-up behavior
- removes screen-owned polling only after the centralized realtime-plus-fallback services are proven

At the end of phase 4:

- drivers see offers from realtime first
- students and drivers receive ride-state changes from realtime first
- polling remains available for reconnect recovery, resume recovery, missed-event recovery, and stale-connection fallback
- the app still works when realtime is temporarily unavailable

## Official Guardrails

These mobile-side decisions follow official Supabase guidance:

- Flutter apps should initialize the Supabase client once through the Flutter/Dart client entrypoint.
- Broadcast is the realtime transport and private/public channel configuration must match the server-side publish mode.
- Realtime authorization is enforced through RLS on `realtime.messages`, so the mobile client must only join private channels it is authorized for.
- Firebase third-party auth requires the Firebase JWT to carry the `role` claim so Supabase can assign the `authenticated` Postgres role for Realtime authorization.
- Broadcast replay is not something the Flutter/Dart client can be assumed to provide here, so snapshot recovery on resume and reconnect remains mandatory.

Official references:

- Supabase Flutter initialization: https://supabase.com/docs/reference/dart/initializing
- Supabase Flutter quickstart: https://supabase.com/docs/guides/getting-started/quickstarts/flutter
- Supabase Broadcast: https://supabase.com/docs/guides/realtime/broadcast
- Supabase Realtime authorization: https://supabase.com/docs/guides/realtime/authorization
- Supabase Firebase third-party auth: https://supabase.com/docs/guides/auth/third-party/firebase-auth

## Current Mobile Baseline

### Dependency and bootstrap shape

Current facts:

- `pubspec.yaml` has Firebase packages, Provider, Hive, and `sqflite`, but no Supabase dependency.
- [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart) initializes Firebase, local storage, connectivity, `SyncService`, `RideRecoveryService`, `RideSessionService`, `DriverLocationService`, and `DriverOffersPollingService`.
- Provider wiring is already centralized in bootstrap, which is the correct place to add the Supabase client and realtime services.

Implication:

- phase 4 needs explicit Supabase dependency, configuration, initialization, and provider wiring before any screen changes start

### Student ride-state ownership

Current facts:

- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart) is already the student-side truth for:
  - local cache
  - offline request creation
  - pending status updates
  - backend snapshot merge
  - freshness tracking
  - search-progress fields shown in the waiting UI
- `pollStatus()` currently fetches a backend snapshot and merges it into the local cached `RideRequest`.

Implication:

- phase 4 must keep `SyncService`
- realtime ride updates should feed into `SyncService`, not bypass it

### Student polling screens

Current facts:

- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart) owns its own lifecycle observer and poll timer.
- [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart) does the same for the matched flow.
- both screens already know how to react to status transitions once `SyncService` changes

Implication:

- these screens should become passive consumers of shared ride state
- their timers and lifecycle polling logic should be removed only after a centralized ride realtime service exists

### Driver-offer ownership

Current facts:

- [lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart) already centralizes:
  - one-offer-poller-per-session behavior
  - app lifecycle pause and resume
  - backoff policy
  - home-vs-sheet visibility coordination
  - active-ride suppression
  - location-based immediate refresh
- [lib/screens/driver_home_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_home_screen.dart) and [lib/screens/driver_requests_list.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_requests_list.dart) already rely on that service instead of running their own offer polls.

Implication:

- phase 4 should not throw this service away immediately
- it should become the fallback engine behind a new realtime-first driver-offer service

### Driver active-ride ownership

Current facts:

- [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart) still owns a `Timer.periodic` ride-status loop.
- that screen also persists rider-active session state to `RideSessionService`.
- it already handles server-driven unassignment and cancellation by clearing session state and popping.

Implication:

- the active-ride screen needs a shared ride realtime path before its timer can be removed
- session persistence and controlled navigation should stay as they are

### Notification and recovery flow

Current facts:

- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart) routes:
  - foreground FCM
  - notification taps
  - local notification taps
- [lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart) already knows how to recover:
  - student waiting rides
  - student matched rides
  - driver active rides
- [lib/app/ride_recovery_host.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/ride_recovery_host.dart) already triggers startup recovery after profile readiness.

Implication:

- phase 4 must preserve `RideRecoveryService` and `RideRecoveryHost`
- realtime should improve freshness, not replace recovery
- notification taps should continue to route through authoritative recovery, not trust push payload data alone

## Locked Phase 4 Decisions

These decisions are locked for phase 4:

- Add `supabase_flutter` and initialize one shared client during bootstrap.
- Keep Firebase Auth as the app's identity provider.
- Use private Supabase Broadcast channels for mobile subscriptions.
- Keep the Render API as the command plane and snapshot fallback plane.
- Keep `SyncService` as the student-side authoritative local state container.
- Keep `RideRecoveryService` and `RideSessionService` as the startup and notification-open recovery mechanism.
- Keep `DriverOffersPollingService` in phase 4, but demote it to a fallback engine behind a new realtime-first service.
- Remove screen-owned polling timers only after shared realtime services are in place.
- Do not rely on Broadcast replay for Flutter recovery; use explicit snapshot refresh on resume and reconnect.
- Realtime messages are advisory until merged into authoritative local state. The local cache and backend snapshots remain the safety net.

## Target Client Architecture

Phase 4 should add a realtime layer with four pieces:

- a shared Supabase client bootstrap
- a Firebase-to-Supabase auth bridge
- a driver-offers realtime service
- a ride-state realtime service

### 1. Shared Supabase client bootstrap

Add a single shared Supabase client that is initialized once during app bootstrap and injected through Provider.

Responsibilities:

- create the client using the project URL and publishable or anon key
- expose one shared client instance to the rest of the app
- keep initialization out of screens

Configuration source:

- `UNIRIDE_SUPABASE_URL`
- `UNIRIDE_SUPABASE_PUBLISHABLE_KEY`

This should be wired in [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart), alongside the existing Firebase bootstrap and API service creation.

### 2. Supabase auth bridge

Add a small service that bridges Firebase sign-in state to the Supabase client.

Responsibilities:

- observe Firebase auth state changes
- obtain fresh Firebase ID tokens when needed
- ensure the Supabase client is authenticated for private-channel subscription
- react to token refresh and logout
- disconnect or resubscribe realtime channels when auth changes

Important phase-4 constraint:

- this service must not own app navigation
- it should only manage client auth state and notify realtime services when auth validity changes

This belongs in bootstrap and should be coordinated with the existing auth and FCM initialization work in [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart).

### 3. Driver-offers realtime service

Add a new service that becomes the single driver-offers surface for the UI.

Recommended name:

- `DriverOffersRealtimeService`

Responsibilities:

- subscribe to `driver:{uid}:offers`
- map Broadcast payloads into the existing `RideOffer` model used by the UI
- maintain a current in-memory offer list for the driver
- fall back to the existing `DriverOffersPollingService` when:
  - realtime is not connected
  - auth is not ready
  - app just resumed
  - manual refresh is requested
  - a subscription goes stale
- keep the existing `attachHomeView()` and `attachSheetView()` style view-attachment semantics so the screens need minimal churn

Design rule:

- `DriverOffersPollingService` remains an implementation detail of the fallback path
- screens should stop depending on the polling service directly

### 4. Ride-state realtime service

Add a new shared service for current-ride subscriptions.

Recommended name:

- `RideRealtimeService`

Responsibilities:

- subscribe to `ride:{rideId}:state`
- maintain connection and freshness state per active ride subscription
- merge incoming ride-state events into existing app state
- trigger fallback snapshot refresh when the channel is stale, disconnected, or newly resumed

Critical design rule:

- student-facing ride events must be merged into `SyncService`
- driver active-ride events must update the state shown by `ActiveRideScreen` and keep `RideSessionService` current

This is the key step that lets the app remove the three screen-owned ride-status polling timers later in phase 4.

## Target Module Layout

Phase 4 should introduce these app-side modules:

- `lib/services/supabase_client_service.dart`
  - shared client bootstrap wrapper if needed
- `lib/services/supabase_auth_bridge.dart`
  - Firebase-to-Supabase token bridge
- `lib/services/driver_offers_realtime_service.dart`
  - realtime-first driver offers
- `lib/services/ride_realtime_service.dart`
  - realtime-first ride status subscriptions
- `lib/models/realtime/driver_offer_event.dart`
  - typed driver-offer Broadcast payload parsing
- `lib/models/realtime/ride_state_event.dart`
  - typed ride-state Broadcast payload parsing

Existing files that should be updated rather than replaced:

- [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart)
- [lib/app/uniride_root.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_root.dart)
- [lib/services/sync_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/sync_service.dart)
- [lib/services/driver_offers_polling_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/driver_offers_polling_service.dart)
- [lib/services/ride_recovery_service.dart](/C:/Users/HP/flutter_projects/uniride/lib/services/ride_recovery_service.dart)
- [lib/screens/waiting_for_driver_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/waiting_for_driver_screen.dart)
- [lib/screens/ride_matched_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/ride_matched_screen.dart)
- [lib/screens/active_ride_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/active_ride_screen.dart)
- [lib/screens/driver_home_screen.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_home_screen.dart)
- [lib/screens/driver_requests_list.dart](/C:/Users/HP/flutter_projects/uniride/lib/screens/driver_requests_list.dart)

## Service-Level Changes

### `SyncService`

Keep this service and extend it.

Add responsibilities:

- apply authoritative ride updates received from realtime
- mark rides fresh when realtime updates arrive
- keep the current snapshot-merge logic for fallback HTTP refresh
- expose a small API for realtime services to push ride-state changes into the local cache

Do not change:

- offline request creation
- pending sync queue
- current backend snapshot merge semantics

The correct phase-4 shape is:

- `SyncService` remains the student-state store
- `RideRealtimeService` becomes one of its input sources

### `DriverOffersPollingService`

Keep this service but reduce its scope.

Phase-4 target responsibilities:

- stay as the fallback fetch engine
- preserve the current backoff and lifecycle policy
- preserve the current visibility coordination
- no longer be injected directly into driver screens once the realtime wrapper is ready

This lets UniRide preserve the already-correct fallback behavior instead of re-implementing it from scratch.

### `RideRecoveryService`

Keep this service and expand it carefully.

Add or adjust responsibilities:

- optionally notify `RideRealtimeService` which ride should be considered active after a successful recovery
- keep backend snapshot recovery as the authoritative cold-start path
- keep notification-open routing through recovery, not direct state mutation

Do not turn this into a websocket service.

### `UnirideRoot`

Keep notification routing here, but change how refresh happens.

Current behavior:

- foreground non-driver-offer ride notifications call `sync.pollStatus(rideId)`

Phase-4 behavior:

- for ride-state notifications, trigger realtime-aware recovery:
  - if a relevant realtime subscription already exists, request an immediate authoritative refresh through the shared ride realtime service
  - otherwise keep using recovery plus snapshot fallback
- for driver `new_ride_request` notifications, keep local-notification behavior as the wake-up path, but let the driver-offers realtime service own the visible offer list

## Screen-By-Screen Plan

### `driver_home_screen.dart`

Current role:

- attaches the home view to `DriverOffersPollingService`
- shows current offers state from polling

Phase-4 target:

- read offers from `DriverOffersRealtimeService`
- keep the current view attachment semantics so the home screen still tells the shared service when it is visible
- remove direct dependency on `DriverOffersPollingService`

### `driver_requests_list.dart`

Current role:

- attaches the sheet view to `DriverOffersPollingService`
- shows the same shared offers state

Phase-4 target:

- read offers from `DriverOffersRealtimeService`
- preserve the current rule that opening the sheet becomes the active offer surface
- keep explicit manual refresh affordance if already present

### `waiting_for_driver_screen.dart`

Current role:

- owns a lifecycle observer and timer
- calls `SyncService.pollStatus()`
- navigates to matched or terminal states based on `SyncService`

Phase-4 target:

- stop owning ride polling
- remain a presentation and navigation layer over `SyncService`
- rely on `RideRealtimeService` plus `SyncService` for freshness
- keep current missing-request recovery behavior until `RideRecoveryService` says otherwise

What to remove after cutover:

- screen-owned `_pollTimer`
- lifecycle-driven polling restart logic

What to keep:

- UI rendering
- transition to `RideMatchedScreen`
- paywall and cancelled-session cleanup logic

### `ride_matched_screen.dart`

Current role:

- owns another lifecycle observer and timer
- polls for matched-ride changes
- handles revert-to-waiting and terminal states

Phase-4 target:

- stop owning ride polling
- consume `SyncService` state updated by `RideRealtimeService`
- keep current route transitions and session cleanup behavior

What to remove after cutover:

- screen-owned timer and lifecycle polling

### `active_ride_screen.dart`

Current role:

- owns a 10-second ride-status polling timer
- updates student details and fare fields from backend snapshots
- clears rider session and exits on cancellation or unassignment

Phase-4 target:

- subscribe to `RideRealtimeService` for the current ride
- keep manual refresh button for explicit recovery
- keep `RideSessionService.saveRiderActive(...)`
- keep non-dismissible navigation and controlled exit behavior

What to remove after cutover:

- `_statusTimer`
- the background periodic status loop

What to preserve:

- explicit complete and cancel actions
- local session persistence
- pop only after terminal or unassigned transitions

## Realtime Event Handling Rules

### Driver-offer events

The mobile client should treat driver-offer Broadcast payloads as the source for:

- adding a new visible offer
- removing a withdrawn offer
- showing that another driver accepted first

The service should keep the existing UI model by converting payloads into `RideOffer`.

Important rule:

- do not require UI widgets to understand raw Broadcast payloads

### Ride-state events

The mobile client should treat ride-state Broadcast payloads as the source for:

- accepted, waiting, cancelled, completed transitions
- picked-up and in-progress progress transitions
- search-progress changes while still waiting
- fare and driver detail updates when present

Merge rule:

- student-side updates flow into `SyncService`
- rider-active updates flow into both:
  - the active-ride UI state
  - `RideSessionService`

### Staleness rule

Realtime should not be trusted forever without activity.

If a relevant subscription becomes stale:

- trigger an immediate backend snapshot refresh
- keep the subscription alive or reconnect it
- leave the UI driven by the last authoritative local state until recovery completes

## Fallback And Recovery Rules

Phase 4 must preserve explicit fallback behavior.

### On cold app start

- `RideRecoveryHost` continues to call `RideRecoveryService.recoverStartup(...)`
- recovery continues to use backend snapshots and saved session data
- once a ride is recovered, the relevant realtime subscription can be attached

### On app resume

- driver offers service requests an immediate refresh path and then resumes realtime-first operation
- ride realtime service refreshes the authoritative snapshot for any active ride before trusting the subscription again

### On notification tap

- keep current route selection logic in `UnirideRoot`
- continue routing ride opens through `RideRecoveryService`
- after recovery, attach or refresh the relevant realtime subscription

### On realtime disconnect

- leave existing state visible
- mark the channel stale or degraded
- enable bounded fallback polling
- on reconnect, fetch the authoritative snapshot and then continue with realtime

### On logout or auth loss

- tear down private-channel subscriptions
- clear auth bridge state
- clear any user-bound realtime caches that should not survive account changes

## Dependency And Configuration Changes

### `pubspec.yaml`

Phase 4 should add the Supabase Flutter dependency.

Do not remove:

- Firebase packages
- `sqflite`
- Provider

### Bootstrap environment

Add environment inputs for:

- `UNIRIDE_SUPABASE_URL`
- `UNIRIDE_SUPABASE_PUBLISHABLE_KEY`

Do not put:

- service-role keys
- Firebase admin credentials

in the app.

## Rollout Slices

Phase 4 should be implemented in slices that can be tested before moving on.

### Slice 1: Supabase bootstrap and auth bridge

Deliverables:

- add Supabase dependency
- initialize Supabase in bootstrap
- add a Firebase-to-Supabase auth bridge
- no UI cutover yet

Test before moving on:

- app boots with Supabase configured
- login and logout do not crash client initialization
- Firebase auth changes cause the bridge to refresh or clear client auth state
- no existing ride or offer flow regresses

Files expected:

- `pubspec.yaml`
- `lib/app/uniride_bootstrap.dart`
- `lib/services/supabase_auth_bridge.dart`
- optional `lib/services/supabase_client_service.dart`

### Slice 2: Driver offers realtime service in shadow mode

Deliverables:

- add `DriverOffersRealtimeService`
- subscribe to private driver-offer channel
- keep `DriverOffersPollingService` as the visible truth for now
- log or compare realtime events without changing driver UI behavior yet

Test before moving on:

- the client can subscribe and receive driver-offer events for the signed-in driver
- auth loss cleanly tears down the channel
- reconnect re-establishes the channel
- no duplicate offers are shown during shadow mode

Files expected:

- `lib/services/driver_offers_realtime_service.dart`
- `lib/models/realtime/driver_offer_event.dart`
- provider wiring in bootstrap

### Slice 3: Driver UI cutover to realtime-first offers

Deliverables:

- switch `driver_home_screen.dart` and `driver_requests_list.dart` to the realtime service
- keep current attach-home and attach-sheet semantics
- keep polling fallback inside the realtime service

Test before moving on:

- home and sheet both render the same shared offers state
- opening the sheet still suppresses the home-only polling behavior indirectly through the shared service
- app resume triggers immediate recovery
- forcing a realtime disconnect falls back to the existing HTTP offer fetch path

Files expected:

- `lib/screens/driver_home_screen.dart`
- `lib/screens/driver_requests_list.dart`
- `lib/services/driver_offers_polling_service.dart`
- `lib/services/driver_offers_realtime_service.dart`

### Slice 4: Ride realtime service in shadow mode

Deliverables:

- add `RideRealtimeService`
- parse ride-state events
- mirror those events into `SyncService` in a controlled, testable way
- do not remove existing ride-screen timers yet

Test before moving on:

- waiting rides receive search-progress and acceptance updates
- matched or active rides receive cancel and completion updates
- `SyncService` merge behavior remains correct
- duplicate events do not corrupt local state

Files expected:

- `lib/services/ride_realtime_service.dart`
- `lib/models/realtime/ride_state_event.dart`
- `lib/services/sync_service.dart`

### Slice 5: Student screen cutover

Deliverables:

- remove polling ownership from `waiting_for_driver_screen.dart`
- remove polling ownership from `ride_matched_screen.dart`
- let both screens render off shared state only

Test before moving on:

- waiting screen still transitions to matched correctly
- matched screen still reverts to waiting if the ride is requeued
- cancelled and completed cleanup still works
- app resume still refreshes correctly without the old screen timers

Files expected:

- `lib/screens/waiting_for_driver_screen.dart`
- `lib/screens/ride_matched_screen.dart`
- `lib/services/ride_realtime_service.dart`
- `lib/services/sync_service.dart`

### Slice 6: Driver active-ride cutover

Deliverables:

- remove the 10-second polling loop from `active_ride_screen.dart`
- drive the screen from shared ride realtime state plus manual refresh fallback

Test before moving on:

- cancellation by student exits the screen correctly
- release back to waiting exits the screen correctly
- fare and student details still refresh correctly
- complete and cancel actions still work exactly as before

Files expected:

- `lib/screens/active_ride_screen.dart`
- `lib/services/ride_realtime_service.dart`
- `lib/services/ride_session_service.dart`

### Slice 7: Notification and recovery integration cutover

Deliverables:

- update `UnirideRoot` so notification-triggered refresh uses the realtime-aware services and recovery flow
- keep push as wake-up and background recovery, not as the source of truth

Test before moving on:

- notification taps still open the right ride screen
- foreground ride updates refresh the relevant local state
- driver ride-request foreground notifications still surface correctly
- cold-start recovery still works after a notification launch

Files expected:

- `lib/app/uniride_root.dart`
- `lib/services/ride_recovery_service.dart`
- `lib/services/ride_realtime_service.dart`
- `lib/services/driver_offers_realtime_service.dart`

## Test Strategy

Phase 4 should add tests around service behavior before relying on manual UI testing.

Recommended test focus:

- auth-bridge token refresh and teardown behavior
- driver-offers realtime event reduction
- ride-state realtime event reduction into `SyncService`
- fallback activation on disconnect or stale channel
- app-resume recovery behavior
- no duplicate navigation transitions from repeated events

Recommended test split:

- unit tests for event parsing and reducers
- service tests for fallback decisions
- widget tests for screen transitions that previously depended on timers

## Cutover And Rollback

### Cutover rule

Do not remove any existing polling path until:

- the corresponding realtime service exists
- the corresponding fallback path exists
- the corresponding screen or service tests pass
- reconnect and resume behavior has been manually verified

### Rollback posture

Rollback remains straightforward during phase 4 because:

- commands still go through the existing backend HTTP APIs
- `SyncService` still owns local ride state
- `RideRecoveryService` still owns cold-start recovery
- `DriverOffersPollingService` still exists as a fallback engine

If a realtime slice misbehaves, the UI can temporarily fall back to the older polling path while keeping the data model unchanged.

## Non-Goals For Phase 4

These are out of scope here:

- backend worker implementation
- final RLS SQL authoring
- removal of FCM
- replacing `SyncService` with direct database access
- making the app depend on Supabase data-table queries for primary state

## Implementation Summary

Phase 4 is complete when all of these are true:

- the app initializes and authenticates a shared Supabase realtime client safely
- drivers consume offers through a realtime-first service with polling fallback
- students and drivers consume ride-state updates through a realtime-first service with snapshot fallback
- `SyncService`, `RideRecoveryService`, and `RideSessionService` remain the backbone of local correctness
- waiting, matched, and active-ride screens no longer own polling timers
- notification taps and app resume still recover correct state authoritatively
- disconnects degrade gracefully instead of breaking the flow

This is the implementation-ready phase 4 plan for UniRide's mobile app changes.
