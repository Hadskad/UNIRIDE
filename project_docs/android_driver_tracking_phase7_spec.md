# Android Driver Tracking Phase 7 Spec

Phase 7 hardens the native Android driver tracking path against process churn without turning WorkManager into the live tracking loop.

## Scope delivered

- Boot and package-replaced recovery:
  - `DriverTrackingRecoveryReceiver` listens for `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED`.
  - Recovery only starts if the persisted native snapshot still says the driver was online, the user did not explicitly go offline, and the native poster still has a usable `apiBaseUrl`.
- WorkManager safety net:
  - `DriverTrackingRecoveryScheduler` keeps a single unique periodic worker scheduled while native tracking is online.
  - `DriverTrackingSafetyNetWorker` only attempts recovery when the persisted native state is online and looks stale, not as a primary live loop.
- Notification `Go offline` action:
  - The native foreground notification now exposes a `Go offline` action that stops the service, clears the online state, and prevents boot/worker recovery.
- Logout/sign-out cleanup:
  - `DriverTrackingHost` now stops the tracking service as soon as auth becomes null.
  - Native `userRequestedOffline` state is reconciled back into Flutter `driverAvailable` so the app does not silently turn tracking back on after a notification-driven offline action.

## Persistence additions

The native snapshot now persists:

- `userRequestedOffline`
- `apiBaseUrl`

Those fields are required so native recovery can distinguish:

- a crash/process churn case that should be recovered
- an intentional offline transition that must stay offline

## Recovery rules

Recovery is attempted only when:

- `driverOnline == true`
- `userRequestedOffline == false`
- `driverId` is present
- `apiBaseUrl` is present
- location permissions needed for background recovery are still granted

Recovery is skipped when:

- the user explicitly went offline
- the app no longer has the required location permissions
- the persisted native state no longer has enough backend context to post

## Safety boundaries

- WorkManager remains a safety net only.
- Boot/package recovery and the worker improve resilience after reboot, package replace, and process churn.
- This phase still does not claim support for force-stop recovery, which Android does not guarantee.

## References

- Android background work overview: https://developer.android.com/develop/background-work
- WorkManager overview: https://developer.android.com/topic/libraries/architecture/workmanager
- Foreground service overview: https://developer.android.com/develop/background-work/services/foreground-services
- Android boot completed broadcast reference: https://developer.android.com/reference/android/content/Intent#ACTION_BOOT_COMPLETED
- Android package replaced broadcast reference: https://developer.android.com/reference/android/content/Intent#ACTION_MY_PACKAGE_REPLACED
