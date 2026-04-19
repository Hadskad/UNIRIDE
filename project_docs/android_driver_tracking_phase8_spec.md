# Android Driver Tracking Phase 8 Spec

Phase 8 adds native observability without changing the production tracking contract.

## Scope delivered

- Native diagnostics persistence:
  - `DriverTrackingDiagnosticsStore` keeps a capped recent event history and cumulative counters in a dedicated DataStore.
- Native logs:
  - `DriverTrackingDiagnosticsReporter` writes the same diagnostics events to Logcat under the `DriverTracking` tag.
- Required event coverage:
  - service started
  - service stopped
  - location received
  - keepalive fired
  - post success
  - post failure
  - reconnect detected
  - queue flush
- Flutter diagnostics exposure:
  - `MainActivity` exposes `getTrackingDiagnostics` on the existing native driver-tracking channel.
  - `AndroidDriverTrackingSnapshotService` now polls both the normal native snapshot and the diagnostics snapshot.
  - Flutter only surfaces the diagnostics preview in non-release builds.

## Native diagnostics model

The native diagnostics snapshot contains:

- cumulative counters for the tracked event categories
- the recent event ring buffer with:
  - timestamp
  - type
  - detail
  - small metadata map

The recent event buffer is capped so support visibility stays useful without unbounded storage growth.

## Support/debug visibility

The driver UI keeps the existing production summary untouched. In non-release builds, Flutter also shows:

- the compact native snapshot preview
- the diagnostics preview with recent native events and counters

This keeps the production rider/driver experience stable while making support builds actionable.

## References

- Android Log API: https://developer.android.com/reference/android/util/Log
- DataStore overview: https://developer.android.com/topic/libraries/architecture/datastore
