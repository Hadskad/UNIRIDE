# Shared Scheduled Rides Implementation Plan

IMPLEMENTED. ROLLOUT AND TESTS LEFT

## Summary
Implement shared scheduled rides as an extension of the existing shared on-demand pooling engine, while unifying the student scheduled experience into one persistent status screen. Shared on-demand still groups by route and dispatches immediately when full; shared scheduled groups by route plus scheduled departure, holds full pools until `dispatch_at`, then reuses the existing driver search, durable driver offers, accept race protection, realtime, and active ride flow.

The backend owns scheduled lifecycle timing, reminder transitions, failure states, grace handling, and payment state. The mobile client renders that durable state on one canonical `ScheduledRideStatusScreen(requestId)`.

## Public Interfaces And Data Model
- Add ride schedule fields across DB, backend DTOs, mobile models, snapshots, driver offers, sessions, and local cache:
  `scheduleType`, `scheduledDate`, `scheduledDepartureAt`, `latestArrivalAt`, `dispatchAt`, `scheduleGroupKey`.
- Keep coarse ride statuses `waiting_for_match`, `scheduled_confirmed`, `scheduled_dispatching`, `waiting`, `accepted`, `picked_up`, `in_progress`, `completed`, and `cancelled`, and add terminal coarse status `missed`.
- Add a durable scheduled student snapshot field:
  `studentStatusDetail` with values `seat_reserved`, `driver_assignment_pending`, `assigning_driver`, `driver_assigned`, `pickup_approaching_20m`, `pickup_approaching_10m`, `grace_window`, `ride_active`, `ride_completed`, `matching_failed`, `driver_assignment_failed`, `missed_ride`, and `cancelled`.
- Add scheduled student companion fields across snapshots, realtime payloads, local cache, and recovery:
  `graceWindowEndsAt`, `canCancel`, `canChangeTime`, `canRequestPrivateRide`, `suggestedAlternatives`, `paymentStatus`, and `payableAmountNaira`.
- Extend `POST /ride-requests` payload for shared scheduled rides:
  `rideType: "shared"`, `scheduleType: "scheduled"`, `scheduledDate`, `scheduledTimeLabel`, `scheduledDepartureAt`, `latestArrivalAt`, `seatCount`.
- Add backend config defaults:
  `SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES=60`, `SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH=10`; batch capacity = `maxDriversPerBatch * sharedRideSeatCapacity`.
- Keep MVP without a separate `scheduled_batches` table. A batch is represented by grouped ride pools sharing `pickupId + destinationId + scheduledDepartureAt`.

## Phase 1: Schema And Contract Foundation
- Create a Supabase migration adding schedule fields to `public.rides`, scheduled student state fields to ride snapshots, and schedule metadata to `internal.driver_offers` where needed.
- Update ride status constraints, indexes, and active-ride checks so `scheduled_confirmed`, `scheduled_dispatching`, and `missed` are modeled correctly for student recovery and admin visibility.
- Add indexes for:
  shared scheduled open pool lookup by `schedule_type, pickup_id, destination_id, scheduled_departure_at, status`;
  scheduled dispatch lookup by `status, dispatch_at`;
  debug lookup by `schedule_group_key`;
  scheduled lifecycle work by `studentStatusDetail` and grace-window timestamps where needed.
- Extend Supabase RPC signatures and store adapters for create, ride snapshot, driver offer snapshot, current ride, admin ride listing, and local SQLite parity.
- Preserve backward compatibility: missing `scheduleType` defaults to `on_demand`; missing schedule timestamps are allowed only for on-demand rides; keep reading `matchingStatus` as a one-release fallback for cached scheduled mobile data, but stop using it as the primary UX field.

## Phase 2: Mobile Request UX And Payload
Keep the existing shared/schedule controls, but make shared scheduled booking collect real scheduling data, not only `scheduledTimeLabel`.

For shared scheduled rides, collect:
- schedule date
- selected batch time

Compute:
- `scheduledDepartureAt` from schedule date + selected batch time in Africa/Lagos local time
- `scheduledDate` as `YYYY-MM-DD`
- `dispatchAt = scheduledDepartureAt - 60 minutes`

Validate on-device before submission:
- pickup and destination are fixed hubs
- departure is in the future
- requested seats are within shared seat capacity
- `scheduledDepartureAt`, `scheduledDate`, and `dispatchAt` exist for scheduled rides

Extend `RideRequest`, `SyncService`, `RideService`, realtime models, recovery models, and local DB serialization to carry:
- `scheduleType`
- `scheduledDate`
- `scheduledTimeLabel`
- `scheduledDepartureAt`
- `dispatchAt`
- `studentStatusDetail`
- `graceWindowEndsAt`
- action flags and payment state for the scheduled status surface

After a shared scheduled booking, route the student to one canonical `ScheduledRideStatusScreen(requestId)` instead of splitting scheduled students across the generic waiting and matched screens.

## Phase 3: Shared Scheduled Pool Creation
- Extend `api.create_ride_request` with schedule-aware branching.
- For shared on-demand, keep current behavior:
  group by pickup + destination; when pool reaches capacity, set `waiting`, create `ride_search_state`, enqueue `ride.requested`.
- For shared scheduled:
  validate schedule fields;
  advisory-lock by `pickupId + destinationId + scheduledDepartureAt`;
  enforce total batch capacity before admitting the passenger;
  find or create a `waiting_for_match` pool for the same route and scheduled departure;
  insert the passenger into `ride_passengers`;
  recompute `seat_count` and `passenger_count`.
- When a scheduled pool fills, set it to `scheduled_confirmed`, set schedule fields, set `studentStatusDetail=driver_assignment_pending`, and enqueue a scheduled status event only. Do not create `ride_search_state` and do not enqueue `ride.requested` yet.
- Allow multiple ride pools per batch. If one pool is full, later passengers for the same batch should create or fill another pool until batch capacity is reached.

## Phase 4: Batch Capacity, Overflow, And Alternatives
- Add a backend capacity check for `pickupId + destinationId + scheduledDepartureAt` using active passenger seats across all non-cancelled pools in that batch.
- If the selected batch is full, return a structured error such as `SCHEDULED_BATCH_FULL` with nearby available batch options on the same route.
- Mobile behavior:
  show "6:00 AM is full";
  list alternatives such as `6:20 AM` and `6:40 AM`;
  require explicit user selection before switching.
- Do not auto-move users between schedule times in MVP.
- Treat waitlist as optional v1.1 unless product explicitly requires it before launch; if included, add a simple `scheduled_ride_waitlist` table keyed by student + route + scheduled departure, without automatic reassignment.

## Phase 5: Scheduled Dispatch And Lifecycle Worker
- Add a scheduled dispatch RPC that atomically claims due rides:
  `status = scheduled_confirmed`, `dispatch_at <= now`.
- For each claimed pool:
  set `scheduled_dispatching`;
  create `ride_search_state` using the existing matching window logic;
  set status to `waiting`;
  enqueue the existing `ride.requested` event.
- Wire a worker or reconciler that runs every minute and calls this RPC.
- Ensure idempotency: repeated worker runs must not create duplicate search states or duplicate `ride.requested` events.
- After dispatch opens, reuse the existing worker flow: `ride.requested` finds drivers, `apply_search_dispatch` creates durable offers, `driver_offer.created` publishes realtime/FCM, and `/available-rides` returns pending offers.
- Extend the scheduled lifecycle worker so it also owns all student-visible timed transitions:
  - booking success -> `studentStatusDetail=seat_reserved`
  - pool full / `scheduled_confirmed` -> `studentStatusDetail=driver_assignment_pending`
  - dispatch opens at T-60 -> `studentStatusDetail=assigning_driver`
  - still `waiting_for_match` at T-30 -> `studentStatusDetail=matching_failed` with nearest alternatives
  - search started at T-60 but still unaccepted at T-30 -> `studentStatusDetail=driver_assignment_failed`
  - accepted ride at T-20 and T-10 -> `studentStatusDetail=pickup_approaching_20m` / `pickup_approaching_10m`
  - keep background search running after `driver_assignment_failed` so the screen can recover automatically if a driver accepts later

## Phase 6: Student, Driver, Realtime, And Recovery States
- Student scheduled flow:
  use one persistent `ScheduledRideStatusScreen` backed by `studentStatusDetail`, not separate waiting and matched routes.
- Student status surface states:
  `seat_reserved`, `driver_assignment_pending`, `assigning_driver`, `driver_assigned`, `pickup_approaching_20m`, `pickup_approaching_10m`, `grace_window`, `ride_active`, `ride_completed`, `matching_failed`, `driver_assignment_failed`, `missed_ride`, and `cancelled`.
- Keep the screen purely state-driven:
  one scaffold with a persistent ride-summary card, lifecycle card, driver card from `driver_assigned` onward, fare/payment card from `driver_assigned` onward, grace countdown card in `grace_window`, and recovery cards/actions in `matching_failed` and `driver_assignment_failed`.
- Include batch details in student surfaces:
  pickup, destination, scheduled departure, passenger count, seat capacity, dispatch expectation, alternatives, and ride-linked payment state.
- Driver UI remains MVP-simple: drivers only see scheduled rides after dispatch opens, with offer text showing pickup time and passenger count.
- Update ride state snapshots so schedule fields and `studentStatusDetail` are visible to students while hiding passenger PII from drivers until acceptance as currently intended.
- Update recovery, fallback polling, session handling, and notification routing so scheduled students always recover into the same status screen from booking, cold start, realtime recovery, and notification taps.

## Phase 7: Acceptance, No-Show, And Recovery Actions
- Keep existing `claim_ride_acceptance` atomic behavior, but allow acceptance only once the scheduled ride has reached `waiting`.
- Preserve race guarantees:
  first accepting driver moves ride to `accepted`;
  winning offer becomes `accepted`;
  other pending offers become `withdrawn`;
  search state becomes `matched`.
- Keep fare calculation at acceptance time, using driver-to-pickup distance and route base fare.
- Ensure accepted responses include passengers, schedule fields, `studentStatusDetail`, and payment state so the scheduled status screen renders the assigned-driver and post-acceptance context without route switching.
- Add rider-side `markStudentNoShow` for scheduled rides:
  available only when the ride is `accepted` and `now >= scheduledDepartureAt`; it opens the grace window, sets `studentStatusDetail=grace_window`, persists `graceWindowEndsAt = now + 5 minutes`, notifies the student, and keeps the same ride open.
- Add worker-driven grace expiry:
  when grace ends without `picked_up` or `in_progress`, transition coarse status to `missed` and `studentStatusDetail` to `missed_ride`.
- Add `POST /rides/:rideId/change-time`:
  atomically remove the passenger from the current shared scheduled pool, place them into the selected alternative slot, and return the authoritative new ride snapshot; if reassigned into a different pooled ride, return the new `rideId`.
- Add `POST /rides/:rideId/request-private-scheduled`:
  allowed only from `matching_failed` or `driver_assignment_failed`; it creates a scheduled private ride for the same pickup time, removes the passenger from the shared scheduled pool, and returns the authoritative replacement ride snapshot.
- Keep payment on the same scheduled screen:
  expose `paymentStatus` and `payableAmountNaira`, launch the existing pay flow with `rideId`, `driverId`, and amount context, then return to the same route and refresh payment state.
- Allow `Cancel Ride` until the ride reaches `picked_up`. After `picked_up` or `in_progress`, remove cancel from the student UI and follow the normal active and completion path.
- Allow `Change Time` only before dispatch begins on healthy rides, but keep it available in `matching_failed` and `driver_assignment_failed`.

## Phase 8: Tests And Rollout
- Database tests:
  shared scheduled groups only by same route + same departure timestamp;
  different dates and times create separate pools;
  multiple full pools can exist in one batch;
  full scheduled pool does not enqueue `ride.requested` immediately;
  due dispatch creates search state and enqueues exactly one `ride.requested`;
  capacity-full response returns alternatives;
  accept race still allows only one driver.
- Backend tests:
  request validation, DTO compatibility, scheduled dispatch worker idempotency, timed student-status transitions, driver offers after dispatch, `/available-rides` snapshot recovery, accepted ride payloads, no-show grace start, grace expiry to `missed`, change-time reassignment, and scheduled-private fallback creation.
- Flutter tests:
  schedule date and time validation, payload serialization, widget coverage for every `studentStatusDetail` phase, one-route recovery into `ScheduledRideStatusScreen`, fallback recovery from cached scheduled data, and driver offer rendering with pickup time and passenger count.
- Rollout:
  single cutover, not feature-flagged;
  deploy schema and contract support first with backward-compatible read paths where needed for cached mobile data;
  ship mobile route and session cutover with the scheduled lifecycle worker;
  monitor scheduled-confirmed backlog, scheduled failure counts, duplicate outbox dedupe, grace-window transitions, offer creation counts, and accept conflicts.

## Assumptions
- Times are computed in Africa/Lagos local time for MVP.
- Dispatch lead time is 60 minutes unless config overrides it.
- Driver details are still expected to be visible to the student by 30 minutes before pickup, but actual search opens at T-60.
- Shared scheduled ride pool capacity equals existing shared ride seat capacity.
- Batch capacity is an admin-configured upper bound, not live driver forecasting.
- No backend auto-optimization between batches in MVP; users must explicitly choose alternatives.
- `Cancel Ride` stays available until pickup begins; `Change Time` is allowed before dispatch on healthy rides and remains available in `matching_failed` and `driver_assignment_failed`; `Request Private Ride` from a scheduled failure creates a scheduled private ride for the same pickup time.
- Missed-ride penalty messaging is included in the status flow, but automatic no-show charging is out of scope.

-------------------------------------------------------------------------------.
