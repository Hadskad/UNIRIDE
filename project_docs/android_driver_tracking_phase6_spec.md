# Android Driver Tracking Phase 6 Spec

## Scope

This document records the Android Flutter cutover introduced in phase 6 of the driver-tracking robustness migration.

Phase 6 makes the native Android service the source of truth for Android driver tracking when the compile-time flag below is enabled:

- `UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING=true`

When the flag remains disabled, the existing Flutter tracking path still runs unchanged.

## Android cutover behavior

On Android with the native flag enabled:

- `DriverLocationService` no longer owns geolocator location streaming or `/driver-location` posting.
- `DriverLocationService` becomes a wrapper around:
  - `AndroidDriverTrackingBridge`
  - `AndroidDriverTrackingSnapshotService`
- Flutter continues to expose the same UI-facing API:
  - `location`
  - `driverSummary`
  - `permissionState`
  - `postingState`
  - `isDiscoverable`
  - `lastFixAtMs`
  - `lastPostAttemptAtMs`
  - `lastSuccessfulPostAtMs`

The wrapper still performs Flutter-side permission checks before asking the native service to start so the existing user permission flow stays intact.

## Host ownership

`DriverTrackingHost` still decides *whether* tracking should be on or off, but it no longer tries to own Android reconnect recovery itself.

When native Android tracking is enabled:

- the host still calls `syncTracking(...)`
- the host still updates tracking mode
- the host stops calling Flutter retry logic on connectivity restoration
- reconnect recovery remains owned by the native service introduced in phase 5

## Deliverable

Phase 6 is complete when:

1. Android `DriverLocationService` acts as a wrapper over native tracking state and commands,
2. non-Android platforms still use the existing Flutter path,
3. the visible driver UI remains stable,
4. duplicate Android-side Flutter retry ownership is removed.
