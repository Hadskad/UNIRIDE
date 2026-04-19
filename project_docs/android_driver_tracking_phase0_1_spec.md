# Android Driver Tracking Phase 0-1 Spec

## Scope

This document freezes the contract and skeleton for the native Android driver tracking path introduced in phases 0 to 1.

This phase does **not** replace the existing Flutter-based driver location flow. The new native path is wired behind the compile-time flag:

- `UNIRIDE_ANDROID_NATIVE_DRIVER_TRACKING=false` by default

That keeps the current production behavior intact while the native Android foundation is added.

## Frozen host contract

Flutter communicates with Android through the `MethodChannel`:

- `com.neurax.uniride/driver_tracking`

Supported methods:

1. `startTracking(driverId, mode, authContext)`
2. `stopTracking()`
3. `setTrackingMode(mode)`
4. `getTrackingSnapshot()`

Field rules:

- `driverId`: non-empty auth user id for the online driver
- `mode`: one of:
  - `onlineIdle`
  - `activeRide`
- `authContext`: reserved host payload for future native posting/auth work

## Frozen snapshot contract

The native Android side returns a serializable snapshot with:

- `driverId`
- `mode`
- `status`
- `serviceRunning`
- `startedAtMs`
- `updatedAtMs`
- `connectivityOnline`

Current status values:

- `offline`
- `locating`
- `discoverable`
- `delayed`
- `authFailed`
- `permissionDenied`
- `servicesOff`
- `foregroundOnly`

Phase 1 only uses `offline` and `locating`, but the full state vocabulary is frozen now to avoid later contract churn.

## Native Android skeleton

The Android package root is:

- `com.neurax.uniride.drivertracking`

Phase 1 introduces these Kotlin classes:

- `DriverTrackingService`
- `DriverTrackingCoordinator`
- `DriverLocationPoster`
- `DriverConnectivityMonitor`
- `DriverTrackingStateStore`

Supporting classes:

- `DriverTrackingContract`
- `DriverTrackingSnapshot`
- `DriverTrackingNotificationFactory`
- `BundleExt`

Responsibilities in phase 1:

- `DriverTrackingService`
  - foreground service entry point
  - start / stop / mode update intent handling
  - foreground notification lifecycle
- `DriverTrackingCoordinator`
  - service-side orchestration
  - state transitions for the skeleton path
- `DriverLocationPoster`
  - reserved auth/posting context holder for later phases
- `DriverConnectivityMonitor`
  - native network state observation wrapper
- `DriverTrackingStateStore`
  - native state persistence for the skeleton snapshot

## Android manifest and notification requirements

The native service is declared in the manifest as a `location` foreground service and uses:

- `FOREGROUND_SERVICE`
- `FOREGROUND_SERVICE_LOCATION`
- `ACCESS_FINE_LOCATION`
- `ACCESS_COARSE_LOCATION`
- `ACCESS_BACKGROUND_LOCATION`

The skeleton notification channel is:

- id: `driver_tracking_foreground`

The foreground notification remains user-visible while the native service is running.

## Dependencies frozen in phase 1

Added in `android/app/build.gradle.kts`:

- `androidx.datastore:datastore-preferences:1.2.1`
- `androidx.work:work-runtime-ktx:2.11.1`
- `com.google.android.gms:play-services-location:21.3.0`

These support the later native persistence, recovery, and fused-location phases without requiring another foundation pass.

## Non-goals for phase 1

Phase 1 does **not** yet do any of the following:

- native fused location updates
- native `/driver-location` posting
- native keepalive posting
- native reconnect recovery
- Flutter cutover to native as source of truth

Those remain in later phases.

## Verification target for phase 1

Phase 1 is complete when:

1. the app builds,
2. Flutter can manually call `startTracking`, `stopTracking`, `setTrackingMode`, and `getTrackingSnapshot`,
3. the Android foreground notification appears when the service starts,
4. the current Flutter driver tracking path remains unchanged by default.

## Sources

- Android foreground service declaration and permissions:
  - https://developer.android.com/develop/background-work/services/fgs/declare
  - https://developer.android.com/develop/background-work/services/fg-service-types
- Android 14+ foreground service type requirements:
  - https://developer.android.com/about/versions/14/changes/fgs-types-required
- Android DataStore:
  - https://developer.android.com/datastore
  - https://developer.android.com/kotlin/multiplatform/datastore?hl=en
- Android WorkManager:
  - https://developer.android.com/guide/background/persistent/getting-started
  - https://developer.android.com/reference/kotlin/androidx/work/WorkManager
- Flutter platform channels:
  - https://docs.flutter.dev/platform-integration/platform-channels
