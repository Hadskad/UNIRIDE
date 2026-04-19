# Android Driver Tracking Phase 2 Spec

## Scope

This document records the production behavior introduced in phase 2 of the native Android driver tracking migration.

Phase 2 still does **not** cut Android driver tracking over to the native path. Flutter remains the active production engine unless the compile-time flag below is enabled:

- `UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING=false` by default

## Native persistence

The Android `DriverTrackingStateStore` now persists the full phase 2 state model in DataStore:

- `driverOnline`
- `driverId`
- `mode`
- `status`
- `serviceRunning`
- `startedAtMs`
- `updatedAtMs`
- `connectivityOnline`
- `lastKnownLat`
- `lastKnownLng`
- `lastSampledAtMs`
- `lastAckAtMs`
- `pendingPayloadJson`
- `failureCount`

That makes the native snapshot durable across Flutter UI recreation and normal app resume flows.

## Flutter snapshot consumption

Flutter now consumes the native snapshot through:

- `AndroidDriverTrackingBridge.getTrackingSnapshot()`
- `AndroidDriverTrackingSnapshotService`

The snapshot service polls the native snapshot on Android and exposes it as a `ChangeNotifier` for UI preview use.

## UI rollout rule

Flutter still renders the current production `DriverLocationService` state as the main driver-tracking UI.

When the native Android flag is enabled, the driver home card also renders a compact native preview string so the migration can be validated without replacing the current user-facing source of truth.

## Deliverable

Phase 2 is complete when:

1. the native Android snapshot survives app/UI recreation through DataStore,
2. `getTrackingSnapshot()` returns the persisted phase 2 fields,
3. Flutter can display the native snapshot behind the existing feature flag,
4. the current Flutter-based driver tracking path remains unchanged by default.
