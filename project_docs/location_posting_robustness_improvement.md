Phase 0: Safety and design freeze

Goal: lock the contract before code moves.

Implementation detail:
- See `project_docs/android_driver_tracking_phase0_1_spec.md` for the frozen host contract, snapshot contract, and native Android skeleton introduced in phases 0 to 1.

Freeze the Android service contract:
startTracking(driverId, mode, authContext)
stopTracking()
setTrackingMode(mode)
getTrackingSnapshot()
optional status stream to Flutter
Freeze the native tracking state model:
online/offline
locating
discoverable
delayed
authFailed
permissionDenied
servicesOff
foregroundOnly
Freeze the persistence model:
driver online state
driver id
tracking mode
last known location
pending outbound payload
last ack metadata
failure count / retry state
Keep /driver-location backward-compatible.
Keep the current Flutter implementation behind a temporary Android fallback flag until the native path is proven.
Deliverable:

one short technical spec in project_docs/
no behavior changes yet
Phase 1: Native Android skeleton

Goal: add the production Android foundation without switching behavior yet.

Add Kotlin classes:
DriverTrackingService
DriverTrackingCoordinator
DriverLocationPoster
DriverConnectivityMonitor
DriverTrackingStateStore
Add native foreground notification channel and builder.
Add service declaration to AndroidManifest.xml
Add required Gradle dependencies in build.gradle.kts:
Fused Location Provider
DataStore
WorkManager
Add a Flutter/native bridge in MainActivity.kt:
MethodChannel
optional EventChannel
Deliverable:

app builds
service can be started/stopped manually from Flutter
notification appears
no live tracking cutover yet



Phase 2: Native state and persistence

Goal: make the service state survive app/UI absence.

Implementation detail:
- See `project_docs/android_driver_tracking_phase2_spec.md` for the persisted state contract and the temporary Flutter preview wiring used during this migration phase.

Implement native persistence using DataStore:
driverOnline
driverId
trackingMode
lastKnownLat/lng
lastSampledAt
lastAckAt
pendingPayload
failureCount
Implement a serializable tracking snapshot for Flutter UI consumption.
Expose getTrackingSnapshot() to Flutter.
Keep Flutter UI reading both old and new state temporarily behind a feature flag.
Deliverable:

native service can restore its own state after app resume/process recreation
Flutter can display native tracking state




Phase 3: Native location engine

Goal: move actual driver location collection to native Android.

Implementation detail:
- See `project_docs/android_driver_tracking_phase3_4_spec.md` for the native fused-location engine and the native posting contract introduced across phases 3 to 4.

Implement fused location updates directly in DriverTrackingCoordinator
Add tracking profiles:
onlineIdle
activeRide
Start updates when service starts
Stop updates when service stops
Store each accepted fix in native persistence
Keep Flutter DriverLocationService as UI adapter only on Android during migration
Deliverable:

native service owns location stream
locked-screen/minimized tracking no longer depends on Dart timers



Phase 4: Native posting engine

Goal: move /driver-location posting into native service.

Implement DriverLocationPoster
Reuse existing backend payload format
Support:
real location posts
keepalive posts
auth header attachment
Persist newest unsent payload
Track:
last attempt
last success
ack timestamps
consecutive failures
Parse server ack natively and update service snapshot
Deliverable:

native service can collect and post without Flutter UI involvement


Phase 5: Native recovery logic

Goal: solve the exact failure you observed.

Implementation detail:
- See `project_docs/android_driver_tracking_phase5_spec.md` for the reconnect recovery, retry/backoff, and keepalive behavior introduced in this phase.

Implement ConnectivityManager.registerDefaultNetworkCallback(...)
On reconnect:
load pending/latest payload
post immediately
refresh discoverability state
Add retry/backoff in native code
Add keepalive heartbeat in native code:
check every 15s
if no successful post for 30s, send keepalive
Ensure this works with screen locked and app minimized
Deliverable:

driver regains discoverability after internet returns without app reopen
Phase 6: Flutter cutover

Goal: make native Android the source of truth.

Implementation detail:
- See `project_docs/android_driver_tracking_phase6_spec.md` for the Android wrapper cutover that keeps the Flutter UI contract stable while delegating Android tracking state and commands to the native service.

Refactor driver_location_service.dart:
Android: become a wrapper around native service state/commands
non-Android: keep current Flutter logic for now
Update driver_tracking_host.dart to control the native service instead of owning recovery logic
Keep the existing UI state model stable so screens do not break
Remove Android-only Dart timers that duplicate native behavior
Deliverable:

same driver UI
Android tracking controlled by native service underneath


Phase 7: Boot/restart resilience

Goal: improve persistence across process disruption.

Implementation detail:
- See `project_docs/android_driver_tracking_phase7_spec.md` for the boot/package recovery path, WorkManager safety net, notification offline action, and sign-out cleanup introduced in this phase.

Add a boot/package-replaced recovery path only if driver was persisted as online
Add WorkManager as a safety net:
verify service is alive
restore pending post attempt if needed
Do not use WorkManager as the primary live loop
Add explicit handling for:
app process recreation
notification action Go offline
logout/signout cleanup
Deliverable:

stronger recovery after process churn
still honest about force-stop limitations


Phase 8: Observability and diagnostics

Goal: know exactly why failures happen in production.

Implementation detail:
- See `project_docs/android_driver_tracking_phase8_spec.md` for the native diagnostics store, event coverage, Logcat reporting, and Flutter debug/support preview introduced in this phase.

Native logs/events for:
service started/stopped
location received
keepalive fired
post success/failure
reconnect detected
queue flush
Expose a lightweight diagnostics snapshot to Flutter for support/debug builds
Backend logging already exists; extend if needed to distinguish native keepalive vs real fix
Deliverable:

actionable debugging for field failures
Phase 9: Real-device hardening

Goal: validate against real Android behavior.

Test matrix:

minimized
screen locked
stationary
moving
internet loss/restore while locked
battery saver on
overnight idle
Samsung / Xiaomi / Tecno / Redmi-class devices
Pass criteria:

no app reopen needed for reconnect recovery
driver returns to discoverable automatically after internet restoration
request notification arrives while still locked, if eligible
Deliverable:

bug list from real devices
stabilization patch pass


Phase 10: Cleanup and removal of legacy Android path

Goal: remove duplicated logic once native path is proven.

Delete Android-specific background tracking ownership from Flutter
Keep shared UI state abstractions
Keep iOS/non-Android path unchanged unless separately redesigned
Update docs and internal architecture notes
Deliverable:

one Android tracking engine
less ambiguity and fewer false states
Recommended execution order

Phase 0
Phase 1
Phase 2
Phase 3
Phase 4
Phase 5
Device test checkpoint
Phase 6
Phase 7
Phase 8 to 10
Risk notes

Biggest migration risk: state drift between Flutter and native during cutover
Best mitigation: temporary feature flag and snapshot parity checks
Biggest product risk: assuming force-stop can be solved; it cannot be guaranteed
