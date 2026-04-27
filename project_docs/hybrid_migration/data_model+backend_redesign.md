# Phase 2: Data Model And Backend Redesign

This document finalizes phase 2 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the data model and backend redesign needed to move UniRide from polling-heavy offer discovery to hybrid realtime delivery with polling fallback.

## Goal

Phase 2 introduces the durable backend structures and atomic write boundaries required for:

- targeted per-driver offer delivery
- durable ride search progression
- worker-driven async processing
- atomic ride lifecycle transitions that also update offer and search state
- backward-compatible snapshot endpoints during migration

This phase is additive. It does not remove fallback polling yet, and it does not change the user-facing `public.rides` contract.

## Official Guardrails

This phase is constrained by the following official Supabase guidance:

- Use **Broadcast** for custom realtime payloads and topic-based delivery.
- Use **Realtime Authorization** with private channels and policies on `realtime.messages`.
- Keep internal workflow tables in a **non-exposed schema**.
- Prefer an **exposed custom schema** for RPC routines instead of expanding the surface of `public`.
- Use **Database Functions** for atomic, multi-row, data-intensive workflows.
- Prefer `security invoker` by default for functions. If `security definer` is ever required later, set `search_path` explicitly.

Official references:

- Broadcast: https://supabase.com/docs/guides/realtime/broadcast
- Realtime authorization: https://supabase.com/docs/guides/realtime/authorization
- Firebase third-party auth: https://supabase.com/docs/guides/auth/third-party/firebase-auth
- Database functions: https://supabase.com/docs/guides/database/functions
- RPC: https://supabase.com/docs/client/rpc
- Hardening the Data API: https://supabase.com/docs/guides/database/hardening-data-api
- Using custom schemas: https://supabase.com/docs/guides/api/using-custom-schemas

## Current Baseline

### Current durable workflow state

Today the backend has:

- one authoritative ride lifecycle table: `public.rides`
- one driver presence/location table: `public.driver_locations`
- one notification dedupe/history table: `public.ride_notifications`
- no durable offer model
- no durable search-state model
- no durable outbox/event queue

### Current request path

Today the request path works like this:

- `createRideRequest` inserts a `public.rides` row, then fire-and-forgets initial driver notification fanout from the API path
- `notificationService` computes nearby drivers from `public.driver_locations`, sends FCM, and records only `public.ride_notifications`
- a `setInterval` sweep expands search over time
- `postDriverLocation` can trigger catch-up notification work inline
- `/available-rides` derives offers by scanning waiting rides and filtering in-process
- student `searchProgress` is derived from `public.ride_notifications`, not from first-class search state

### Current durable tables that remain authoritative

These remain in place:

- `public.rides`
- `public.driver_locations`
- `public.user_fcm_tokens`
- current fallback snapshot endpoints
- Render API as the write path

## Locked Phase 2 Decisions

These decisions are now locked for phase 2:

- Timestamp strategy: keep `bigint` epoch-millisecond timestamps everywhere for consistency with the existing schema, handlers, and client models.
- Offer history retention: keep inactive `driver_offers` rows for audit and debugging. Cleanup happens asynchronously after a retention window.
- Fare preview in pre-accept offers: do not include fare preview in phase 2.
- Atomic lifecycle workflows: use Postgres database functions called through Supabase RPC.
- Internal workflow tables live in a private `internal` schema and are not exposed through the Data API.
- Server-only RPC routines live in an exposed `api` schema, not in `public`.
- Requeue behavior preserves current age-based matching semantics. Requeued rides resume search using ride age, not a hard reset to step 1.
- `public.ride_notifications` becomes legacy compatibility state and is no longer the primary workflow table.

## Target Schema Layout

Phase 2 uses three schema roles:

- `public`
  - existing source-of-truth ride and location tables
  - existing tables already used by the backend
- `api`
  - exposed custom schema for backend-only RPC routines
  - no client should call these routines directly
- `internal`
  - non-exposed schema for workflow tables
  - worker and backend only

### Schema creation

```sql
create schema if not exists api;
create schema if not exists internal;
```

### Exposure and privilege policy

`internal` must remain non-exposed in Supabase API settings.

`api` must be exposed so the backend can call RPC routines through Supabase, but execution must be limited to the backend role:

```sql
revoke all on schema api from anon, authenticated;
revoke all on schema internal from anon, authenticated;

grant usage on schema api to service_role;
grant usage on schema internal to service_role;
```

For routines in `api`, phase 2 should grant execute only to `service_role` and not to `anon` or `authenticated`.

Important operational note:

- If the current project still depends on Data API access to tables in `public`, do not remove `public` from exposed schemas during phase 2.
- The hardening target is still to keep new workflow internals out of `public` and to isolate new RPC routines in `api`.

## Final Data Model

### Existing table changes

#### `public.rides`

Keep the existing table shape. Add only indexes in phase 2.

```sql
create index if not exists rides_student_status_updated_idx
  on public.rides(student_id, status, updated_at desc);

create index if not exists rides_driver_status_updated_idx
  on public.rides(driver_id, status, updated_at desc);

create index if not exists rides_student_completed_idx
  on public.rides(student_id, status)
  where status = 'completed';

create index if not exists rides_waiting_updated_idx
  on public.rides(status, updated_at desc, created_at desc)
  where status = 'waiting';
```

#### `public.driver_locations`

Keep the existing table shape. Add one extra index for fresh available-driver scans.

```sql
create index if not exists driver_locations_available_updated_idx
  on public.driver_locations(available, updated_at desc);
```

### New table: `internal.driver_offers`

Purpose:

- durable per-driver pre-accept offer assignments
- canonical source for driver realtime offer delivery
- canonical source for `/available-rides` fallback snapshots after cutover

Definition:

```sql
create table if not exists internal.driver_offers (
  id uuid primary key default gen_random_uuid(),
  ride_id text not null references public.rides(id) on delete cascade,
  driver_id text not null,
  status text not null check (status in (
    'pending',
    'accepted',
    'dismissed',
    'withdrawn'
  )),
  search_step integer not null check (search_step >= 1),
  distance_meters double precision not null check (distance_meters >= 0),

  pickup_name text not null,
  pickup_lat double precision not null,
  pickup_lng double precision not null,
  destination_name text not null,
  dest_lat double precision not null,
  dest_lng double precision not null,
  scheduled_time_label text,

  fare_preview_naira bigint,
  fare_preview_message text,

  created_at bigint not null,
  updated_at bigint not null,
  accepted_at bigint,
  dismissed_at bigint,
  withdrawn_at bigint
);
```

Indexes and constraints:

```sql
create index if not exists driver_offers_driver_status_created_idx
  on internal.driver_offers(driver_id, status, created_at desc);

create index if not exists driver_offers_ride_status_created_idx
  on internal.driver_offers(ride_id, status, created_at desc);

create unique index if not exists driver_offers_active_unique_idx
  on internal.driver_offers(ride_id, driver_id)
  where status = 'pending';
```

Interpretation rules:

- `pending` means currently visible/eligible for driver action
- `accepted` means the winning driver accepted this offer
- `dismissed` means the driver explicitly hid/rejected the offer
- `withdrawn` means the platform invalidated the offer because the ride moved on

Offer visibility rule:

- phase 2 does not use time-based auto-expiry for driver offers
- a driver offer remains `pending` until it is accepted, dismissed, or withdrawn by a real ride-state change
- this preserves the current product behavior where a driver can still accept later as long as the ride is still available

### New table: `internal.ride_search_state`

Purpose:

- durable search lifecycle and progression for each ride
- canonical source for student-facing `searchProgress`
- scheduling anchor for search expansion

Definition:

```sql
create table if not exists internal.ride_search_state (
  ride_id text primary key references public.rides(id) on delete cascade,
  status text not null check (status in (
    'searching',
    'matched',
    'cancelled',
    'completed',
    'exhausted'
  )),
  current_step integer not null check (current_step >= 1),
  max_step integer not null check (max_step >= 1),
  current_radius_meters double precision not null check (current_radius_meters >= 0),
  max_radius_meters double precision not null check (max_radius_meters >= 0),
  notified_drivers_count integer not null default 0 check (notified_drivers_count >= 0),

  last_notified_at bigint,
  last_notified_step integer,
  last_expanded_at bigint,
  next_expansion_at bigint,

  created_at bigint not null,
  updated_at bigint not null,

  constraint ride_search_state_step_order_chk
    check (max_step >= current_step),
  constraint ride_search_state_radius_order_chk
    check (max_radius_meters >= current_radius_meters)
);
```

Indexes:

```sql
create index if not exists ride_search_state_status_next_expansion_idx
  on internal.ride_search_state(status, next_expansion_at);

create index if not exists ride_search_state_status_updated_idx
  on internal.ride_search_state(status, updated_at desc);
```

Interpretation rules:

- `notified_drivers_count` is the cumulative count of distinct drivers ever targeted for the ride
- `last_notified_at` is the latest time any offer batch was created for the ride
- `last_notified_step` is the search step that most recently produced offers
- `next_expansion_at` is null once the ride reaches a terminal state or max search step

### New table: `internal.outbox_events`

Purpose:

- durable async queue for worker processing
- replay and retry boundary
- idempotency anchor for side effects

Definition:

```sql
create table if not exists internal.outbox_events (
  id uuid primary key default gen_random_uuid(),
  aggregate_type text not null,
  aggregate_id text not null,
  event_type text not null,
  payload_json jsonb not null,

  dedupe_key text,
  status text not null check (status in (
    'pending',
    'processing',
    'processed',
    'failed'
  )),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  available_at bigint not null,
  locked_at bigint,
  locked_by text,
  last_error text,
  created_at bigint not null,
  processed_at bigint
);
```

Indexes:

```sql
create index if not exists outbox_events_status_available_created_idx
  on internal.outbox_events(status, available_at, created_at);

create index if not exists outbox_events_aggregate_idx
  on internal.outbox_events(aggregate_type, aggregate_id, created_at desc);

create unique index if not exists outbox_events_dedupe_key_unique_idx
  on internal.outbox_events(dedupe_key)
  where dedupe_key is not null;
```

## State Machines

### `internal.driver_offers.status`

Allowed transitions:

- `pending -> accepted`
- `pending -> dismissed`
- `pending -> withdrawn`

Terminal states:

- `accepted`
- `dismissed`
- `withdrawn`

Rules:

- only one `pending` row may exist for the same `(ride_id, driver_id)`
- dismissed or withdrawn offers are never reactivated; a new offer gets a new row
- when a ride is accepted, sibling `pending` offers for that ride transition to `withdrawn`

### `internal.ride_search_state.status`

Allowed transitions:

- `searching -> matched`
- `searching -> cancelled`
- `searching -> completed`
- `searching -> exhausted`
- `matched -> searching`
- `matched -> cancelled`
- `matched -> completed`

Terminal states:

- `cancelled`
- `completed`
- `exhausted`

Rules:

- only rides whose `public.rides.status = 'waiting'` may have `ride_search_state.status = 'searching'`
- `matched -> searching` is only for the assigned-driver requeue path
- requeue resumes age-based search progression rather than resetting to step 1

## Backend RPC Surface

Phase 2 uses backend-only RPC functions in schema `api` as the atomic workflow boundary.

All functions in this section should be created as `security invoker`.

Recommended definition pattern:

```sql
create or replace function api.example(...)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  ...
end;
$$;
```

`set search_path = ''` is included as the defensive pattern recommended for functions in Supabase docs.

### 1. `api.create_ride_request`

Purpose:

- atomically insert the ride row
- initialize `internal.ride_search_state`
- enqueue `ride.requested`

Signature:

```sql
api.create_ride_request(
  p_ride_id text,
  p_pickup_id text,
  p_pickup_name text,
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_destination_id text,
  p_dest_lat double precision,
  p_dest_lng double precision,
  p_destination_name text,
  p_student_id text,
  p_student_name text,
  p_student_phone text,
  p_scheduled_time_label text,
  p_created_at bigint,
  p_updated_at bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns jsonb
```

Return shape:

```json
{
  "ok": true,
  "rideId": "ride_123",
  "status": "waiting"
}
```

Failure shapes:

```json
{
  "ok": false,
  "reason": "active_ride_exists",
  "rideId": "ride_456"
}
```

```json
{
  "ok": false,
  "reason": "duplicate_ride_id",
  "rideId": "ride_123"
}
```

Behavior:

- enforce the existing one-active-ride-per-student constraint
- insert `public.rides`
- compute age-based `current_step` and `current_radius_meters` from ride age and matching config
- insert `internal.ride_search_state`
- insert `internal.outbox_events` with:
  - `aggregate_type = 'ride'`
  - `aggregate_id = p_ride_id`
  - `event_type = 'ride.requested'`
  - `dedupe_key = 'ride.requested:' || p_ride_id`

### 2. `api.claim_ride_acceptance`

Purpose:

- atomically claim a waiting ride
- update the winning offer
- withdraw sibling offers
- mark search as matched
- enqueue `ride.accepted`

Signature:

```sql
api.claim_ride_acceptance(
  p_ride_id text,
  p_driver_id text,
  p_driver_name text,
  p_driver_phone text,
  p_vehicle_info text,
  p_updated_at bigint
) returns jsonb
```

Return shape:

```json
{
  "ok": true,
  "rideId": "ride_123",
  "status": "accepted",
  "driverId": "driver_1"
}
```

Failure shape:

```json
{
  "ok": false,
  "reason": "not_waiting",
  "rideId": "ride_123"
}
```

Behavior:

- update `public.rides` from `waiting -> accepted` only
- set assigned driver fields
- mark the matching `internal.driver_offers` row `accepted` if present
- mark sibling `pending` offers for the same ride `withdrawn`
- set `internal.ride_search_state.status = 'matched'`
- insert `internal.outbox_events` with dedupe key `ride.accepted:{ride_id}:{driver_id}`

### 3. `api.requeue_accepted_ride`

Purpose:

- atomically revert an accepted ride back to waiting
- clear assigned driver and fare fields
- reopen search using current ride age
- enqueue `ride.requeued`

Signature:

```sql
api.requeue_accepted_ride(
  p_ride_id text,
  p_driver_id text,
  p_updated_at bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns jsonb
```

Behavior:

- update `public.rides` from `accepted -> waiting` only if `driver_id = p_driver_id`
- clear driver and fare fields already cleared by current `revertAcceptedToWaiting`
- recompute current step and current radius from ride age
- update `internal.ride_search_state` to `searching`
- preserve historical `driver_offers`
- insert `internal.outbox_events` with dedupe key `ride.requeued:{ride_id}:{updated_at}`

### 4. `api.cancel_waiting_or_accepted_ride`

Purpose:

- atomically cancel a waiting or accepted ride
- close search
- withdraw pending offers
- enqueue `ride.cancelled`

Signature:

```sql
api.cancel_waiting_or_accepted_ride(
  p_ride_id text,
  p_cancelled_by text,
  p_updated_at bigint,
  p_cancelled_at bigint
) returns jsonb
```

Behavior:

- update `public.rides.status = 'cancelled'`
- set `cancelled_at`
- set `internal.ride_search_state.status = 'cancelled'`
- mark `pending` offers `withdrawn`
- insert `internal.outbox_events` with dedupe key `ride.cancelled:{ride_id}:{cancelled_at}`

### 5. `api.complete_active_ride`

Purpose:

- atomically complete an accepted, picked-up, or in-progress ride
- close search
- close any remaining pending offers
- enqueue `ride.completed`

Signature:

```sql
api.complete_active_ride(
  p_ride_id text,
  p_driver_id text,
  p_updated_at bigint,
  p_completed_at bigint
) returns jsonb
```

Behavior:

- update `public.rides.status = 'completed'` only if current status is `accepted`, `picked_up`, or `in_progress`
- validate the ride is assigned to `p_driver_id`
- set `completed_at`
- set `internal.ride_search_state.status = 'completed'`
- mark any `pending` offers `withdrawn`
- insert `internal.outbox_events` with dedupe key `ride.completed:{ride_id}:{completed_at}`

### 6. `api.update_active_ride_progress`

Purpose:

- atomically update an accepted or in-progress ride to `picked_up` or `in_progress`
- enqueue a ride-state event for later realtime delivery

Signature:

```sql
api.update_active_ride_progress(
  p_ride_id text,
  p_driver_id text,
  p_status text,
  p_updated_at bigint
) returns jsonb
```

Behavior:

- allow only `p_status in ('picked_up', 'in_progress')`
- update `public.rides.status = p_status` only if:
  - current status is one of `accepted`, `picked_up`, `in_progress`
  - ride is assigned to `p_driver_id`
- insert `internal.outbox_events` with dedupe key `ride.status_changed:{ride_id}:{p_status}:{updated_at}`

### 7. `api.claim_outbox_batch`

Purpose:

- atomically claim pending outbox work for a worker
- avoid race conditions between multiple workers

Signature:

```sql
api.claim_outbox_batch(
  p_worker_id text,
  p_now bigint,
  p_limit integer
) returns setof internal.outbox_events
```

Behavior:

- select rows from `internal.outbox_events`
- only claim rows where:
  - `status in ('pending', 'failed')`
  - `available_at <= p_now`
- claim in `created_at asc` order
- set:
  - `status = 'processing'`
  - `locked_at = p_now`
  - `locked_by = p_worker_id`
  - `attempt_count = attempt_count + 1`

### 8. `api.complete_outbox_event`

Purpose:

- mark a claimed event processed

Signature:

```sql
api.complete_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_processed_at bigint
) returns jsonb
```

Behavior:

- update only if `locked_by = p_worker_id`
- set:
  - `status = 'processed'`
  - `processed_at = p_processed_at`

### 9. `api.fail_outbox_event`

Purpose:

- mark a claimed event failed and reschedule it

Signature:

```sql
api.fail_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_available_at bigint,
  p_last_error text
) returns jsonb
```

Behavior:

- update only if `locked_by = p_worker_id`
- set:
  - `status = 'failed'`
  - `available_at = p_available_at`
  - `last_error = p_last_error`
  - `locked_at = null`
  - `locked_by = null`

## Event Catalog

There are two event layers:

- internal outbox events
- client-facing Broadcast events

### Internal outbox events

These drive worker behavior and retries.

#### `ride.requested`

Producer:

- `api.create_ride_request`

Payload:

```json
{
  "rideId": "ride_123",
  "studentId": "uid_1",
  "pickupLat": 11.85,
  "pickupLng": 13.16,
  "pickupName": "Female Hostel",
  "destinationName": "Library",
  "destLat": 11.86,
  "destLng": 13.17,
  "scheduledTimeLabel": "8:30 AM",
  "createdAt": 1714123456789,
  "matching": {
    "stepMeters": 1000,
    "maxMeters": 20000,
    "stepIntervalMs": 10000
  }
}
```

#### `search.expansion_due`

Producer:

- worker, when `ride_search_state.next_expansion_at` is reached and search is still open
- dedupe key: `search.expansion_due:{ride_id}:{expected_step}`

Payload:

```json
{
  "rideId": "ride_123",
  "expectedStep": 2,
  "nowMs": 1714123466789
}
```

#### `driver.availability.refreshed`

Producer:

- `POST /driver-location`, after a location upsert makes the driver eligible for immediate catch-up search
- dedupe key: `driver.availability.refreshed:{driver_id}:{updated_at}`

Payload:

```json
{
  "driverId": "driver_1",
  "lat": 11.85,
  "lng": 13.16,
  "sampledAt": 1714123456000,
  "updatedAt": 1714123457000,
  "available": true
}
```

#### `ride.accepted`

Producer:

- `api.claim_ride_acceptance`

Payload:

```json
{
  "rideId": "ride_123",
  "driverId": "driver_1",
  "acceptedAt": 1714123470000
}
```

#### `ride.requeued`

Producer:

- `api.requeue_accepted_ride`

Payload:

```json
{
  "rideId": "ride_123",
  "driverId": "driver_1",
  "requeuedAt": 1714123480000
}
```

#### `ride.cancelled`

Producer:

- `api.cancel_waiting_or_accepted_ride`

Payload:

```json
{
  "rideId": "ride_123",
  "cancelledBy": "student",
  "cancelledAt": 1714123490000
}
```

#### `ride.completed`

Producer:

- `api.complete_active_ride`

Payload:

```json
{
  "rideId": "ride_123",
  "driverId": "driver_1",
  "completedAt": 1714123500000
}
```

#### `ride.status_changed`

Producer:

- `api.update_active_ride_progress`

Payload:

```json
{
  "rideId": "ride_123",
  "driverId": "driver_1",
  "status": "picked_up",
  "updatedAt": 1714123510000
}
```

### Broadcast channel model

- Driver offers channel: `driver:{uid}:offers`
- Ride state channel: `ride:{rideId}:state`

### Driver Broadcast events

Event names:

- `offer.created`
- `offer.withdrawn`
- `offer.accepted_elsewhere`

#### `offer.created`

```json
{
  "offerId": "uuid",
  "rideId": "ride_123",
  "status": "pending",
  "pickupName": "Female Hostel",
  "pickupLat": 11.85,
  "pickupLng": 13.16,
  "destinationName": "Library",
  "destLat": 11.86,
  "destLng": 13.17,
  "scheduledTimeLabel": "8:30 AM",
  "distanceMeters": 620,
  "farePreviewNaira": null,
  "farePreviewMessage": null,
  "searchStep": 1
}
```

#### `offer.withdrawn`

```json
{
  "offerId": "uuid",
  "rideId": "ride_123",
  "status": "withdrawn"
}
```

#### `offer.accepted_elsewhere`

```json
{
  "offerId": "uuid",
  "rideId": "ride_123",
  "status": "withdrawn"
}
```

### Ride Broadcast events

Event names:

- `ride.waiting`
- `ride.search_progress`
- `ride.accepted`
- `ride.status_changed`
- `ride.cancelled`
- `ride.completed`

#### `ride.search_progress`

```json
{
  "rideId": "ride_123",
  "status": "waiting",
  "searchProgress": {
    "notifiedDriversCount": 12,
    "currentStep": 2,
    "maxStep": 20,
    "currentRadiusMeters": 2000,
    "maxRadiusMeters": 20000,
    "lastNotifiedAt": 1714123467000,
    "lastNotifiedStep": 2
  }
}
```

#### `ride.waiting`

```json
{
  "rideId": "ride_123",
  "status": "waiting",
  "searchProgress": {
    "notifiedDriversCount": 0,
    "currentStep": 2,
    "maxStep": 20,
    "currentRadiusMeters": 2000,
    "maxRadiusMeters": 20000,
    "lastNotifiedAt": null,
    "lastNotifiedStep": null
  }
}
```

#### `ride.accepted`

```json
{
  "rideId": "ride_123",
  "status": "accepted",
  "driverId": "driver_1",
  "driverName": "Driver One",
  "driverPhone": "+2348...",
  "vehicleInfo": "ABC-123",
  "scheduledTimeLabel": "8:30 AM",
  "driverToPickupMeters": 850,
  "routeBaseFareNaira": 1800,
  "driverPickupSurchargeNaira": 600,
  "fareNaira": 2400,
  "fareMessage": null
}
```

#### `ride.status_changed`

```json
{
  "rideId": "ride_123",
  "status": "picked_up"
}
```

#### `ride.cancelled`

```json
{
  "rideId": "ride_123",
  "status": "cancelled"
}
```

#### `ride.completed`

```json
{
  "rideId": "ride_123",
  "status": "completed"
}
```

## Handler-By-Handler Backend Changes

### `POST /ride-requests`

Current behavior:

- validates request body
- checks active ride and entitlement rules
- inserts `public.rides`
- schedules initial notification fanout in-process

Phase 2 target:

- keep request validation and entitlement logic in Node
- replace direct `rides.insertRide(...)` with `api.create_ride_request(...)`
- translate function conflicts into the current API semantics:
  - active ride conflict -> `409`
  - duplicate id conflict -> `409`
- return the created ride snapshot immediately
- remove direct initial-notification scheduling from the request path

### `GET /available-rides`

Current behavior:

- loads waiting rides
- filters by distance in Node

Phase 2 target:

- becomes a fallback snapshot endpoint over `internal.driver_offers`
- reads only this driver's `pending` offers
- sorts by `created_at desc` or `distance_meters asc`
- returns the existing `RideOffer`-compatible payload shape

### `POST /driver-location`

Current behavior:

- upserts `public.driver_locations`
- may trigger catch-up matching/notification work inline

Phase 2 target:

- keep the existing location upsert
- remove inline catch-up matching
- when the driver transitions from not-eligible to eligible for catch-up search, insert an outbox row:
  - `aggregate_type = 'driver'`
  - `aggregate_id = driver_id`
  - `event_type = 'driver.availability.refreshed'`
  - `dedupe_key = 'driver.availability.refreshed:' || driver_id || ':' || updated_at`

### `POST /accept-ride`

Current behavior:

- validates request
- claims the ride with `rides.acceptRide(...)`
- calculates fare
- notifies the student inline

Phase 2 target:

- keep auth and request validation in Node
- replace direct `rides.acceptRide(...)` with `api.claim_ride_acceptance(...)`
- if function returns `ok: false`, translate to `409`
- keep fare calculation after successful claim
- keep student notification behavior for now
- do not implement offer-withdrawal logic in Node

### `POST /ride-status-update`

Current behavior:

- updates `public.rides`
- can revert accepted rides back to waiting
- notifies the student inline

Phase 2 target:

- `cancelled` path calls `api.cancel_waiting_or_accepted_ride(...)`
- `waiting` requeue path calls `api.requeue_accepted_ride(...)`
- `completed` path calls `api.complete_active_ride(...)`
- `picked_up` and `in_progress` call `api.update_active_ride_progress(...)`
- keep auth and lifecycle validation in Node before calling functions
- keep student notification behavior after successful transition for now

### `GET /ride-status/:rideId`

Current behavior:

- reads `public.rides`
- derives search progress from `public.ride_notifications`

Phase 2 target:

- read `public.rides`
- if ride is `waiting`, read `internal.ride_search_state`
- build the response `searchProgress` from `internal.ride_search_state`
- stop deriving user-visible search progress from `public.ride_notifications`

### `GET /rides/current`

Phase 2 target:

- unchanged
- remains the authoritative student fallback snapshot

### `GET /rides/current-driver`

Phase 2 target:

- unchanged
- remains the authoritative driver fallback snapshot

## Worker Contract

Phase 2 locks the worker contract even if worker implementation lands incrementally.

### Worker responsibilities

- claim work from `internal.outbox_events`
- create `internal.driver_offers`
- update `internal.ride_search_state`
- send FCM where still needed
- publish Broadcast messages using `realtime.send()`
- retry idempotently

### Event handling rules

#### On `ride.requested`

- verify the ride still exists and is still `waiting`
- compute current step and radius from ride age
- find eligible drivers
- create `pending` `driver_offers` rows for newly targeted drivers only
- update:
  - `notified_drivers_count`
  - `last_notified_at`
  - `last_notified_step`
  - `next_expansion_at`
- publish:
  - `offer.created` to targeted driver channels
  - `ride.search_progress` to the ride channel

#### On `search.expansion_due`

- verify the ride still exists and is still `waiting`
- verify `ride_search_state.status = 'searching'`
- verify the event is not stale against current step
- compute the next age-based step
- create new `pending` offers only for drivers without an active pending offer for that ride
- update search state
- publish:
  - new `offer.created` events
  - updated `ride.search_progress`

#### On `driver.availability.refreshed`

- verify the driver is still fresh and available
- find waiting rides whose current search radius includes the driver
- create `pending` offers only where no active pending offer exists for `(ride_id, driver_id)`
- publish `offer.created` to the driver channel
- update affected `ride_search_state`

#### On `ride.accepted`

- publish `ride.accepted` to `ride:{rideId}:state`
- publish `offer.accepted_elsewhere` to sibling driver channels whose pending offers were withdrawn

#### On `ride.requeued`

- publish `ride.waiting`
- create immediate offers for the recalculated current step
- publish `offer.created` to targeted drivers

#### On `ride.cancelled`

- publish `ride.cancelled`
- publish `offer.withdrawn` to any affected pending-offer drivers

#### On `ride.completed`

- publish `ride.completed`

#### On `ride.status_changed`

- publish `ride.status_changed` with the current ride status

### Idempotency rules

- outbox dedupe keys must prevent duplicate logical events
- offer creation relies on the partial unique index for active pending offers
- worker retries must be safe to rerun without duplicate pending offers
- terminal ride events must be safe to replay
- worker completion and failure paths must validate `locked_by` before mutating an outbox row

## Migration, Backfill, And Cutover

### Migration 1: schema and RPC only

- add `api` schema
- add `internal` schema
- add `internal.driver_offers`
- add `internal.ride_search_state`
- add `internal.outbox_events`
- add new indexes on `public.rides` and `public.driver_locations`
- add backend-only RPC functions in `api`

No runtime behavior changes.

### Migration 2: create path cutover

- `POST /ride-requests` switches to `api.create_ride_request(...)`
- keep legacy notification fanout temporarily if needed during shadow validation

### Migration 3: lifecycle transition cutover

- `accept-ride`, `requeue`, `cancel`, `complete`, `picked_up`, and `in_progress` switch to RPC routines
- keep legacy student notification side effects after successful function calls

### Migration 4: worker shadow mode

- worker consumes outbox events
- worker writes `driver_offers` and `ride_search_state`
- clients still use legacy polling-derived flows
- compare worker output against current behavior

### Migration 5: fallback endpoint cutover

- switch `/available-rides` to `internal.driver_offers`
- switch student `searchProgress` to `internal.ride_search_state`

### Migration 6: retire legacy workflow dependency

- stop using `public.ride_notifications` as the source of search progress
- disable old inline catch-up logic
- disable the old periodic notification sweep only after worker-driven results are validated

### Rollback posture

Rollback remains practical until migration 6 because:

- `public.rides` remains authoritative throughout
- current fallback snapshot endpoints remain intact
- legacy notification logic is removed only after shadow validation succeeds

## Non-Goals For Phase 2

These are out of scope here:

- PostGIS or full geospatial redesign
- replacing Firebase Cloud Messaging
- removing polling from mobile clients
- client-side realtime subscription implementation
- final realtime RLS policy SQL

## Implementation Summary

Phase 2 is now locked to this shape:

- keep `public.rides` as ride truth
- add `internal.driver_offers` as offer-delivery truth
- add `internal.ride_search_state` as search-progress truth
- add `internal.outbox_events` as async truth
- add backend-only RPC functions in `api`
- move multi-row lifecycle transitions into database functions
- move offer generation and search progression into the worker path
- cut snapshot endpoints over only after dual-run validation

This is the implementation-ready backend and data foundation for the later worker and realtime phases.
