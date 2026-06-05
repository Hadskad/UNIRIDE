# Shared Scheduled Rides Implementation Plan

## Summary
Implement shared scheduled rides as an extension of the existing shared on-demand pooling engine. The core rule is: shared on-demand groups by route and dispatches immediately when full; shared scheduled groups by route plus scheduled departure, holds full pools until `dispatch_at`, then reuses the existing driver search, durable driver offers, accept race protection, realtime, and active ride flow.

## Public Interfaces And Data Model
- Add ride schedule fields across DB, backend DTOs, mobile models, snapshots, driver offers, sessions, and local cache:
  `scheduleType`, `scheduledDate`, `scheduledDepartureAt`, `latestArrivalAt`, `dispatchAt`, `scheduleGroupKey`.
- Add ride statuses:
  `scheduled_confirmed` and `scheduled_dispatching`; keep existing `waiting_for_match`, `waiting`, `accepted`, `picked_up`, `in_progress`, `completed`, `cancelled`.
- Extend `POST /ride-requests` payload for shared scheduled rides:
  `rideType: "shared"`, `scheduleType: "scheduled"`, `scheduledDate`, `scheduledTimeLabel`, `scheduledDepartureAt`, `latestArrivalAt`, `seatCount`.
- Add backend config defaults:
  `SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES=15`, `SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH=10`; batch capacity = `maxDriversPerBatch * sharedRideSeatCapacity`.
- Keep MVP without a separate `scheduled_batches` table. A batch is represented by grouped ride pools sharing `pickupId + destinationId + scheduledDepartureAt`.

## Phase 1: Schema And Contract Foundation
- Create a Supabase migration adding schedule fields to `public.rides` and schedule metadata to `internal.driver_offers` where needed.
- Update ride status constraints, indexes, and active-ride checks so `scheduled_confirmed` and `scheduled_dispatching` count as active rides for students/passengers.
- Add indexes for:
  shared scheduled open pool lookup by `schedule_type, pickup_id, destination_id, scheduled_departure_at, status`;
  scheduled dispatch lookup by `status, dispatch_at`;
  debug lookup by `schedule_group_key`.
- Extend Supabase RPC signatures and store adapters for create, ride snapshot, driver offer snapshot, current ride, admin ride listing, and local SQLite parity.
- Preserve backward compatibility: missing `scheduleType` defaults to `on_demand`; missing schedule timestamps are allowed only for on-demand rides.

## Phase 2: Mobile Request UX And Payload

Keep the existing shared/schedule controls, but make shared scheduled booking collect real scheduling data, not only scheduledTimeLabel.

For shared scheduled rides, collect:
- schedule date
- selected batch time

Compute:
- scheduledDepartureAt from schedule date + selected batch time in Africa/Lagos local time
- scheduledDate as YYYY-MM-DD
- dispatchAt = scheduledDepartureAt - 15 minutes

Validate on-device before submission:
- pickup and destination are fixed hubs
- departure is in the future
- requested seats are within shared seat capacity
- scheduledDepartureAt, scheduledDate, and dispatchAt exist for scheduled rides

Extend RideRequest, SyncService, RideService, realtime models, recovery models, and local DB serialization to carry:
- scheduleType
- scheduledDate
- scheduledTimeLabel
- scheduledDepartureAt
- dispatchAt

After a shared scheduled booking, route the student to a scheduled status surface instead of the generic “Waiting for driver” screen.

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
- When a scheduled pool fills, set it to `scheduled_confirmed`, set schedule fields, and enqueue a scheduled status event only. Do not create `ride_search_state` and do not enqueue `ride.requested` yet.
- Allow multiple ride pools per batch. If one pool is full, later passengers for the same batch should create/fill another pool until batch capacity is reached.

## Phase 4: Batch Capacity, Overflow, And Alternatives
- Add a backend capacity check for `pickupId + destinationId + scheduledDepartureAt` using active passenger seats across all non-cancelled pools in that batch.
- If the selected batch is full, return a structured error such as `SCHEDULED_BATCH_FULL` with nearby available batch options on the same route.
- Mobile behavior:
  show “6:00 AM is full”;
  list alternatives such as `6:20 AM` and `6:40 AM`;
  require explicit user selection before switching.
- Do not auto-move users between schedule times in MVP.
- Treat waitlist as optional v1.1 unless product explicitly requires it before launch; if included, add a simple `scheduled_ride_waitlist` table keyed by student + route + scheduled departure, without automatic reassignment.

## Phase 5: Scheduled Dispatch Worker
- Add a scheduled dispatch RPC that atomically claims due rides:
  `status = scheduled_confirmed`, `dispatch_at <= now`.
- For each claimed pool:
  set `scheduled_dispatching`;
  create `ride_search_state` using the existing matching window logic;
  set status to `waiting`;
  enqueue the existing `ride.requested` event.
- Wire a worker/reconciler that runs every minute and calls this RPC.
- Ensure idempotency: repeated worker runs must not create duplicate search states or duplicate `ride.requested` events.
- After this point, reuse existing worker flow: `ride.requested` finds drivers, `apply_search_dispatch` creates durable offers, `driver_offer.created` publishes realtime/FCM, and `/available-rides` returns pending offers.

## Phase 6: Student, Driver, Realtime, And Recovery States
- Student UI states:
  `waiting_for_match`: seat reserved, waiting for pool to fill;
  `scheduled_confirmed`: batch confirmed, driver assignment starts around dispatch time;
  `scheduled_dispatching`/`waiting`: finding driver;
  `accepted`: driver assigned.
- Include batch details in student surfaces:
  pickup, destination, scheduled departure, passenger count, seat capacity, estimated dispatch start.
- Driver UI remains MVP-simple: drivers only see scheduled rides after dispatch opens, with offer text showing pickup time and passenger count.
- Update ride state snapshots so schedule fields and `matchingStatus` are visible to students while hiding passenger PII from drivers until acceptance as currently intended.
- Update recovery/fallback polling so scheduled statuses survive app restart, auth refresh, missed realtime, and offline-to-online transitions.

## Phase 7: Acceptance And Post-Acceptance Reuse
- Keep existing `claim_ride_acceptance` atomic behavior, but allow acceptance only once the scheduled ride has reached `waiting`.
- Preserve race guarantees:
  first accepting driver moves ride to `accepted`;
  winning offer becomes `accepted`;
  other pending offers become `withdrawn`;
  search state becomes `matched`.
- Keep fare calculation at acceptance time, using driver-to-pickup distance and route base fare.
- Ensure accepted responses include passengers and schedule fields so driver active ride and student matched screens render the scheduled context.

## Phase 8: Tests And Rollout
- Database tests:
  shared scheduled groups only by same route + same departure timestamp;
  different dates/times create separate pools;
  multiple full pools can exist in one batch;
  full scheduled pool does not enqueue `ride.requested` immediately;
  due dispatch creates search state and enqueues exactly one `ride.requested`;
  capacity-full response returns alternatives;
  accept race still allows only one driver.
- Backend tests:
  request validation, DTO compatibility, scheduled dispatch worker idempotency, driver offers after dispatch, `/available-rides` snapshot recovery, accepted ride payloads.
- Flutter tests:
  schedule date/time validation, payload serialization, scheduled status screen copy, fallback recovery into scheduled states, driver offer rendering with pickup time/passenger count.
- Rollout:
  gate backend behavior behind a feature flag;
  deploy schema first with backward-compatible defaults;
  enable mobile payload support;
  enable scheduled dispatch worker;
  monitor scheduled-confirmed backlog, dispatch failures, duplicate outbox dedupe, offer creation counts, and accept conflicts.

## Assumptions
- Times are computed in Africa/Lagos local time for MVP.
- Dispatch lead time is 15 minutes unless config overrides it.
- Shared scheduled ride pool capacity equals existing shared ride seat capacity.
- Batch capacity is an admin-configured upper bound, not live driver forecasting.
- No backend auto-optimization between batches in MVP; users must explicitly choose alternatives.

-------------------------------------------------------------------------------.