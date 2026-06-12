# Unify Scheduled Student Ride Flow into One Persistent Status Screen

## Summary
- Replace the current scheduled student route split with one canonical `ScheduledRideStatusScreen(requestId)`.
- Apply the cutover only to the student scheduled flow. Keep the existing student screens for non-scheduled rides and keep rider screens separate.
- Make the screen a renderer of durable server state, not a client-side timer guesser. The backend owns scheduled lifecycle timing, failure transitions, reminders, grace handling, and payment state.

## Implementation Changes
- Add a new student route `ScheduledRideStatusScreen` and a view model `ScheduledRideViewState`. Route all student shared-scheduled post-booking navigation, cold-start recovery, realtime recovery, and notification taps to this route. Stop pushing `RideMatchedScreen` for scheduled rides; keep `WaitingForDriverScreen` and `RideMatchedScreen` for non-scheduled rides only.

- Extend the student session model with a dedicated `scheduledStatus` phase. On startup, migrate scheduled student sessions from `waiting` or `matched` to `scheduledStatus` after loading the ride snapshot. Recovery should resolve any scheduled ride in `waiting_for_match`, `scheduled_confirmed`, `scheduled_dispatching`, `waiting`, `accepted`, `picked_up`, `in_progress`, `completed`, `cancelled`, or `missed` to the same screen.

- Introduce a durable snapshot field `studentStatusDetail` for scheduled rides, with values `seat_reserved`, `driver_assignment_pending`, `assigning_driver`, `driver_assigned`, `pickup_approaching_20m`, `pickup_approaching_10m`, `grace_window`, `ride_active`, `ride_completed`, `matching_failed`, `driver_assignment_failed`, `missed_ride`, and `cancelled`. Also add `graceWindowEndsAt`, `canCancel`, `canChangeTime`, `canRequestPrivateRide`, `suggestedAlternatives`, `paymentStatus`, and `payableAmountNaira`. Keep reading `matchingStatus` as a one-release fallback for cached local data, but stop using it as the primary scheduled UX field.

--------------------------------------------------------------------------.
- Make the screen purely state-driven. Keep one scaffold and swap sections, not routes: a persistent ride-summary card, a lifecycle card driven by `studentStatusDetail`, a driver card that appears from `driver_assigned` onward, a fare/payment card that appears from `driver_assigned` onward, a grace countdown card shown only in `grace_window`, and recovery cards/actions shown only in `matching_failed` and `driver_assignment_failed`. Do not show backend labels like `waiting_for_match` or `scheduled_dispatching`.

                               Implementation gaps



High: the new Pay button is not ride-linked and still allows arbitrary amount entry, so it does not satisfy the intended “pay this ride’s fare from this ride’s screen” outcome. The scheduled screen opens PayDriverScreen with only driverProfile and an optional initial amount, but no rideId; the underlying payment service also only accepts driverId, amountNaira, and pin. On top of that, PayDriverScreen still exposes a freeform amount TextField, so a user can alter the scheduled fare before paying. That means payment reconciliation to paymentStatus on this ride is not guaranteed end to end, and the UX can underpay/overpay the ride. See scheduled_ride_status_screen.dart (line 341), scheduled_ride_status_screen.dart (line 609), pay_driver_screen.dart (line 13), pay_driver_screen.dart (line 312), student_qr_payment_service.dart (line 452).



Medium: the driver card still cannot meet the required output because plate number is hardcoded to Not available, even though the final desired screen explicitly includes plate information. There is no plate field in the ride snapshot consumed by this screen, and the UI does not attempt to derive it from any other source. This is a contract gap, not just a styling gap. See scheduled_ride_status_screen.dart (line 1167).


-----------------------------------------------------------------------------.




                              Driver side optimizations
                             
- Keep coarse ride status for transport lifecycle, but add a new terminal coarse status `missed`. Accepted rides remain `accepted`, active rides remain `picked_up` and `in_progress`, and completed rides remain `completed`. `studentStatusDetail` drives the screen; coarse status remains the domain source of truth.

- Add a rider-side action `markStudentNoShow` for scheduled rides. Expose it only when the ride is `accepted` and `now >= scheduledDepartureAt`. The action opens the grace window server-side, sets `studentStatusDetail=grace_window`, persists `graceWindowEndsAt = now + 5 minutes`, notifies the student, and keeps the same ride open. A worker should auto-transition to coarse status `missed` and `studentStatusDetail=missed_ride` when grace expires without `picked_up` or `in_progress`.

- Introduce `POST /rides/:rideId/change-time` for scheduled rides. It must atomically remove the requesting passenger from the current scheduled pool, place them into the selected alternative slot, and return the authoritative new ride snapshot. If the passenger lands in a different pooled ride, the response returns the new `rideId` and the app replaces the active screen with the same `ScheduledRideStatusScreen` on the new ride.

- Introduce `POST /rides/:rideId/request-private-scheduled` for failure states. This creates a scheduled private ride for the same pickup time, not an on-demand ride, and atomically removes the passenger from the shared scheduled pool. This path is allowed only from `matching_failed` or `driver_assignment_failed`. Direct scheduled private booking from the request form remains unsupported.



- Keep payment on the same screen. Add ride-linked payment state to the ride snapshot so the scheduled screen can show `Pay` consistently after driver assignment and again after completion. The CTA should launch the existing pay flow with `rideId`, `driverId`, and `amount` context, then return to the same screen and refresh `paymentStatus` instead of replacing the ride route.

## Test Plan
- Add widget tests for every scheduled student phase: `seat_reserved`, `driver_assignment_pending`, `assigning_driver`, `driver_assigned`, `pickup_approaching_20m`, `pickup_approaching_10m`, `grace_window`, `ride_active`, `ride_completed`, `matching_failed`, `driver_assignment_failed`, `missed_ride`, and `cancelled`.
- Add navigation and recovery tests that prove a scheduled ride always resolves to `ScheduledRideStatusScreen` from post-booking, cold start, realtime update, and notification tap, and that non-scheduled rides still use the legacy screens.
- Add backend tests for T-60 dispatch start, T-30 matching failure, T-30 driver-assignment failure, T-20 and T-10 reminders, no-show grace start, grace expiry to `missed`, change-time reassignment, scheduled-private fallback creation, and cancellation after driver assignment but before pickup.
- Add contract tests that verify realtime events, FCM payloads, local cache serialization, and recovery snapshots all carry `studentStatusDetail`, `graceWindowEndsAt`, action flags, alternatives, and payment state.
- Add regression tests that prove existing shared scheduled capacity checks, dispatch idempotency, accept race protection, and rider active-ride flows still behave the same under the new scheduled screen.

## Assumptions
- Scope is the student scheduled flow only. Non-scheduled student rides keep their current screens. Rider screens stay separate, except for the new no-show action needed to drive the grace window.
- Rollout is a single cutover, not feature-flagged.
- Dispatch begins at T-60. Matching failure is evaluated at T-30 if the pool is still not `scheduled_confirmed`. Driver-assignment failure is also first shown at T-30 if search started at T-60 and the ride is still unaccepted.
- `Cancel Ride` stays available until pickup begins. `Change Time` is allowed before dispatch on healthy rides, and remains available in the two failure states. `Request Private Ride` from a scheduled failure creates a scheduled private ride for the same pickup time.
- Missed-ride penalty messaging is part of this cutover, but automatic no-show charging is not. The screen should surface any server-provided payable amount if billing rules are added later; otherwise it stays informational.
