Plan



1. Adopt the Android foreground-service model
-Keep geolocator, but switch driver tracking from Timer + getCurrentPosition() to a single getPositionStream() in lib/services/driver_location_service.dart (line 11).

-Use AndroidSettings(..., foregroundNotificationConfig: ...) so Android keeps a location foreground service alive while the app is backgrounded or the screen is locked.

-Add the missing Android manifest permissions in android/app/src/main/AndroidManifest.xml:
ACCESS_BACKGROUND_LOCATION
FOREGROUND_SERVICE
FOREGROUND_SERVICE_LOCATION

-Verify the merged manifest includes a location foreground service type. On Android 14+, missing the type/permission can throw SecurityException or MissingForegroundServiceTypeException.

2. Fix the permission flow

-Request permissions in the right order when the driver turns online from a visible screen:
--first foreground location (fine or coarse, realistically fine)
--then background location on Android 10+

-If background permission is denied, do not pretend tracking is fully live. Expose a clear “foreground-only tracking” state.

-Add a driver-facing rationale before the background permission prompt, because Google Play is strict about background location being a core feature.

-On sign-in/startup, reconcile permission state and avoid silently starting tracking from background without the required grant.


3. Decouple tracking from DriverHomeScreen

-Remove start/stop ownership from lib/screens/driver_home_screen.dart (line 50).

-Introduce an app-level tracking coordinator, started from bootstrap/root, that watches:
auth state
AppController.driverAvailable
app lifecycle
connectivity

-Tracking should start when:
user is signed in as a driver
driver is online
permissions and services are sufficient

-Tracking should stop when:
driver goes offline
user signs out
account is deleted

-This should live closer to lib/app/uniride_bootstrap.dart (line 51) / lib/app/uniride_root.dart (line 31), not a screen widget lifecycle.


4. Replace polling with stream profiles

-Use stream-driven updates instead of fixed 5-second polling.

-Add two tracking profiles:
--online_idle: around 10–15s interval, 10–25m distance filter
--active_ride: tighter, around 5–8s interval, 5–10m distance filter

-Change profile dynamically when a ride is accepted or completed.

-Add an in-flight post guard and dedupe so the stream cannot flood the backend if updates arrive faster than POSTs complete.


5. Make posting reliable, not fire-and-forget

-Stop swallowing POST failures in driver_location_service.dart (line 125).
-Record:
lastFixAt
lastPostAttemptAt
lastSuccessfulPostAt
lastAckedLatLng
consecutiveFailureCount
trackingMode

-Add retry with backoff for transient failures.

-Persist only the newest unsent sample if the app is backgrounded and network is unavailable.

-Surface actual backend status in the UI: not just “GPS acquired”, but “discoverable on server” vs “location found, server unreachable”.


6. Harden the backend contract
- Change /driver-location to return an explicit ack payload, not just { ok: true }.

-Store both:
--client sample timestamp
--server receive timestamp

-Validate coordinates and reject invalid jumps.

-On server/rideController.js (line 381), stop preferring stale stored server coordinates over fresher client coordinates during fare calculation.

-Add freshness rules for matching:
--discoverable if acked recently
--stale drivers excluded quickly
--full expiry after a longer timeout

This is what turns “location collected” into “driver can truly be matched”.


7. Unify the map and tracking state
-Remove the duplicate location pipeline in lib/map/offline_map_view.dart (line 312).

-Make the map consume the shared tracking service instead of running its own separate permission/fix logic.

-One service should own:
--permission state
--last known point
--accuracy
--tracking mode
--posting state
--error state


8. Add the required Android UX
-Show a persistent ongoing notification while tracking:
--title: Driver location sharing is active
--text: Uniride is updating your location while you are online

-Create a proper notification channel for tracking.
-Make the driver’s online state obviously tied to location sharing.
-Optional later improvement: add a notification action to go offline. If geolocator’s built-in config is too limited for that, that’s the point to move to a custom native foreground service.


9. Handle lifecycle and real-world Android behavior
-On app resume, reconcile:
--permission changes
--location services off/on
--whether stream is still active
--unsent samples

-Test battery saver and Doze.
-Test OEM behavior on Samsung/Xiaomi/Transsion-class devices if that is your market.
-Be explicit about the ceiling: minimized/screen-locked is supportable; force-stop and aggressive OEM task-kill are not fully controllable by any normal app.


10. Compliance and rollout
-Update Play Console declarations for foreground service types on Android 14+.
-Prepare the background location justification for Play review.
-Roll out behind a feature flag if possible.
-Add logs/metrics for:
tracking started/stopped
permission outcome
post success rate
ack latency
stale-driver exclusions
background-session duration

Repo-specific implementation order

android/app/src/main/AndroidManifest.xml: permissions and service compatibility
android notification-channel wiring if needed
lib/services/driver_location_service.dart (line 11): stream-based engine, state model, retries
Add a tracking coordinator under lib/services/ or lib/app/
lib/app/uniride_bootstrap.dart (line 51) and lib/app/uniride_root.dart (line 31): app-level ownership
lib/screens/driver_home_screen.dart (line 50) and lib/screens/driver_requests_list.dart (line 47): new status UX
lib/map/offline_map_view.dart (line 312): consume shared state
server/driverController.js (line 14): ack payload and validation
server/rideController.js (line 381): freshest-location preference
Add tests for background/permission/posting/freshness paths


Target end state

When a driver turns ONLINE from a visible app screen, Uniride requests the right permissions, starts a foreground location stream, keeps an ongoing Android notification alive, continues posting while minimized or screen-locked, marks the driver discoverable only after server ack, and stops cleanly when the driver goes offline or signs out.