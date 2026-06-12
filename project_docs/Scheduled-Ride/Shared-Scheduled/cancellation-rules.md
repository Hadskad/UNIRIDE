Chat: Study the end-to...
                                     Done
Replace the current narrow shared-seat cancel rule with one scheduled shared cancellation policy
Expand `server/rideController.js` + store workflow so POST /rides/:rideId/cancel-shared-seat is the only cancel path for shared scheduled rides.
Stop relying on the generic status-update endpoint for any shared scheduled cancellation.
----------------------------------------
Implement the cancellation matrix server-side
waiting_for_match: remove only the requesting passenger. If the ride becomes empty, cancel the ride.
scheduled_confirmed: remove only the requesting passenger. If riders remain, move the ride back to waiting_for_match.
scheduled_dispatching / waiting: remove only the requesting passenger. Keep the ride alive and keep driver search running. This is the missing state between “confirmed” and “accepted,” and it should remain joinable.
accepted: remove only the requesting passenger. Keep the ride in accepted for the remaining riders, keep the driver assignment, and reopen the empty seat for compatible replacement riders.
Reject cancellation in grace_window, picked_up, in_progress, completed, missed, cancelled.

Change the response contract to be actor-centric
Right now the cancel flow returns the surviving shared ride snapshot, which is wrong for the cancelling student.
The response should tell the app that the student’s seat is cancelled and their ride session must be cleared. Optionally include a group snapshot for logging/admin use, but the cancelled student should not keep rendering the surviving group as “their ride.”

Extend scheduled matching to fill replacement seats
Update candidate selection in `server/storage/sqliteStores.js` and `server/storage/supabaseStores.js`.
Preferred order should be:compatible accepted ride with open seat
compatible waiting / scheduled_dispatching ride with open seat
compatible waiting_for_match ride
create new ride

Compatibility should stay strict: same pickupId, destinationId, scheduledDepartureAt, and enough remaining seats.

Keep state and side effects consistent
On cancellation or replacement join, update seatCount, passengerCount, search state, and notifications atomically.
For accepted rides, publish fresh snapshots to remaining passengers, the replacement passenger, and the driver.
Recalculate fare if accepted/shared fare is meant to reflect the current passenger mix.

Fix the mobile flow
In `lib/screens/scheduled_ride_status_screen.dart`, always use the dedicated shared scheduled cancel API when rideType=shared, scheduleType=scheduled, and canCancel=true.
On successful cancel, clear the local ride/session instead of refreshing into the same shared ride.

Test the real risk points
cancel in waiting_for_match
cancel in scheduled_confirmed reopens to matching
cancel in scheduled_dispatching / waiting preserves search
cancel in accepted with riders remaining
cancel in accepted when last rider leaves
replacement rider joins an accepted ride
cancellation rejected in grace_window, picked_up, in_progress