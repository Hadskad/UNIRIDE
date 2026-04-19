# Android Driver Tracking Phase 3-4 Spec

## Scope

This document records the native Android driver-tracking engine added in phases 3 to 4 of the robustness migration.

These phases still do **not** replace the existing Flutter tracking path by default. The native Android implementation runs behind the existing compile-time flag:

- `UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING=false` by default

## Native location engine

The Android `DriverTrackingCoordinator` now owns native location collection through the Fused Location Provider.

Tracking profiles:

- `onlineIdle`
  - 12-second interval
  - 15-meter minimum update distance
- `activeRide`
  - 6-second interval
  - 8-meter minimum update distance

The coordinator:

- validates location permissions and services before starting updates
- warms up from `lastLocation` when available
- starts and stops native location updates with the foreground service lifecycle
- persists accepted location fixes into the native snapshot store

## Native posting engine

The Android `DriverLocationPoster` now posts directly to the existing backend `/driver-location` endpoint.

It reuses the current server contract:

- `driverId`
- `lat`
- `lng`
- `available`
- `sampledAtMs`
- `accuracyMeters`
- `isKeepalive`
- `heartbeatAtMs`

Authentication is native:

- the foreground service gets Firebase bearer tokens from `FirebaseAuth.getInstance().currentUser.getIdToken(...)`
- Flutter only needs to provide stable config such as `apiBaseUrl` in `authContext`

The native posting engine now tracks and persists:

- `lastPostAttemptAtMs`
- `lastAckAtMs`
- `pendingPayloadJson`
- `failureCount`

## Snapshot behavior

The native snapshot now reflects end-to-end service state for:

- permissions and location-service blockers
- last known coordinates
- latest sampled-at time
- last post attempt
- last ack
- pending payload state
- consecutive posting failures

Flutter continues to surface the native snapshot through `AndroidDriverTrackingSnapshotService` without making it the product source of truth yet.

## Deliverable

Phases 3 to 4 are complete when:

1. the native foreground service can collect driver location updates without Dart timers,
2. the native service can post those updates directly to `/driver-location`,
3. native snapshot persistence reflects live fix and posting state,
4. Flutter can inspect the native snapshot behind the feature flag,
5. the existing Flutter tracking path still remains unchanged by default.
