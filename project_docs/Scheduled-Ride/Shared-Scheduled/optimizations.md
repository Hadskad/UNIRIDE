Chat reference: Find shared ride flow
plan doc: Unify...
The student flow is still split across multiple screens, not one persistent “Scheduled Ride Status” screen. Scheduling pushes WaitingForDriverScreen, acceptance pushes RideMatchedScreen, and recovery routes students between those screens instead of keeping one surface alive: request_ride_screen.dart (line 433), waiting_for_driver_screen.dart (line 152), ride_recovery_service.dart (line 121), ride_recovery_service.dart (line 124).

Chat reference: Study the end-to-end flow...
plan doc: Evolving scheduled shared...
The scheduled confirmation UI is static instead of evolving through the doc’s state sequence. _ScheduledConfirmationScaffold hard-codes Schedule Confirmed plus fixed reassurance cards; it does not render a timeline or explicit “Driver assignment pending” / “Assigning your driver” state changes: waiting_for_driver_screen.dart (line 819), waiting_for_driver_screen.dart (line 843), waiting_for_driver_screen.dart (line 872), waiting_for_driver_screen.dart (line 881).


The “batch full” path does not continue into confirmation after the user chooses an alternative time. The current flow just rewrites the selected slot and shows “Tap Schedule Ride to continue,” which adds an extra submit step the doc explicitly avoids: request_ride_screen.dart (line 455), request_ride_screen.dart (line 469).

There is no real “Change Time” / reschedule flow after booking. I found create, cancel, and switch-to-private endpoints, but no endpoint or student UI path that mutates a booked scheduled ride to a different batch: rideController.js (line 715), rideController.js (line 749).

The doc says cancel/change should only be allowed before lock time, but the repo has no lock-time concept. Shared-seat cancellation is status-based, not time-based, and switch-to-private is status-gated only: sqliteStores.js (line 2879), sqliteStores.js (line 2946).

The scheduled flow has no student-facing “Request Private Ride” recovery path when problems happen. The only visible switch-to-private CTA is in the generic waiting screen and only for non-scheduled waiting_for_match; the backend also rejects switching once the ride is scheduled_confirmed: waiting_for_driver_screen.dart (line 269), sqliteStores.js (line 2946), ride-controller.test.js (line 1505), ride-controller.test.js (line 1575).

There is no “matching failed” branch for scheduled rides that never fill before cutoff. The scheduled dispatch reconciler only works on scheduled_confirmed rides, so a scheduled ride stuck in waiting_for_match has no timeout transition, no failure state, and no alternative-time/private-ride recovery: scheduledDispatchReconciler.js (line 36), sqliteStores.js (line 1650).

There is no “no driver accepts” branch after dispatch starts. I found accepted/completed/cancelled notification paths, but no worker/state machine that says “wait 10 more minutes, request private ride, or cancel” when driver assignment stalls: fcmService.js (line 194), fcmService.js (line 219).

Pickup-approaching reminders at 20 minutes and 10 minutes are missing. I did not find any scheduled reminder notification path or UI state for “Pickup is almost time / head to your pickup point now”; current student FCM only covers accepted, completed, and cancelled: fcmService.js (line 194), fcmService.js (line 219).

The grace-window / no-show flow is not implemented. The doc requires a driver-side “User Not Here” action plus a 5-minute student countdown; the rider active screen only exposes COMPLETE RIDE and Cancel Ride, with no no-show action: active_ride_screen.dart (line 312), active_ride_screen.dart (line 335).

“Driver Assigned” is not rendered as the next state on the same scheduled status screen. Acceptance still exits the waiting screen and pushes RideMatchedScreen: waiting_for_driver_screen.dart (line 148), waiting_for_driver_screen.dart (line 152).

Student-side ride-active states are not modeled distinctly for scheduled rides. Recovery sends every non-waiting, non-terminal student ride to RideMatchedScreen, and that screen hard-codes Rider is on the way, so picked_up / in_progress do not get their own scheduled status presentation: ride_recovery_service.dart (line 118), ride_recovery_service.dart (line 124), ride_matched_screen.dart (line 148).

There is no ride-completed summary screen with fare + pay CTA. Both waiting and matched screens clear session and pop immediately on completed, so the student never sees the doc’s completion surface: waiting_for_driver_screen.dart (line 108), waiting_for_driver_screen.dart (line 116), ride_matched_screen.dart (line 106), ride_matched_screen.dart (line 114).

The accepted-driver screen shows fare, call, and cancel, but not the doc’s pay action. RideMatchedScreen builds fare UI and rider actions only; there is no contextual pay button in the scheduled ride flow even though payment screens exist elsewhere: ride_matched_screen.dart (line 148), ride_matched_screen.dart (line 515), ride_matched_screen.dart (line 708), ride_matched_screen.dart (line 785), ride_matched_screen.dart (line 798).

The accepted notification copy is generic, not the scheduled-specific “Your driver has been assigned, click to see details” flow the doc calls for: fcmService.js (line 194).

What is already aligned: create-time capacity checking, batch-full alternatives, scheduled pool confirmation, dispatch gating, accepted-driver fanout, and basic scheduled fields/statuses are all present.
The implementation work to close the gap is not small. It needs one unified student scheduled-status screen, new timed backend transitions/reminders, a no-show/grace flow, reschedule/change-time support with lock-time rules, scheduled failure recovery states, and payment/completion surfaces wired into the actual ride lifecycle.