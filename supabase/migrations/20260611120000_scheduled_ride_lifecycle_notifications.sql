create index if not exists rides_scheduled_lifecycle_accepted_due_idx
  on public.rides(schedule_type, status, scheduled_departure_at, updated_at, created_at)
  where schedule_type = 'scheduled'
    and status = 'accepted';

create index if not exists rides_shared_scheduled_lifecycle_failure_due_idx
  on public.rides(ride_type, schedule_type, status, scheduled_departure_at, updated_at, created_at)
  where ride_type = 'shared'
    and schedule_type = 'scheduled'
    and status in ('waiting_for_match', 'scheduled_dispatching', 'waiting');

create index if not exists rides_shared_scheduled_keep_waiting_close_due_idx
  on public.rides(ride_type, schedule_type, status, keep_waiting_until, updated_at, created_at)
  where ride_type = 'shared'
    and schedule_type = 'scheduled'
    and status in ('scheduled_dispatching', 'waiting')
    and student_status_detail = 'driver_assignment_failed'
    and keep_waiting_closed_at is null;

drop function if exists api.advance_scheduled_ride_lifecycle(bigint, integer);

create or replace function api.advance_scheduled_ride_lifecycle(
  p_now bigint,
  p_limit integer default 100,
  p_scheduled_batch_capacity integer default null,
  p_scheduled_dispatch_lead_minutes integer default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 100)));
  v_claimed_count integer := 0;
  v_enqueued_count integer := 0;
  v_duplicate_count integer := 0;
  v_pickup_20_count integer := 0;
  v_pickup_10_count integer := 0;
  v_matching_failed_count integer := 0;
  v_driver_failed_count integer := 0;
  v_keep_waiting_closed_count integer := 0;
  v_ride_ids text[] := array[]::text[];
  v_now bigint := coalesce(p_now, (extract(epoch from now()) * 1000)::bigint);
  v_dispatch_lead_minutes integer := greatest(1, coalesce(p_scheduled_dispatch_lead_minutes, 60));
  v_dedupe_key text;
begin
  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.schedule_type = 'scheduled'
         and rides.status = 'accepted'
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at - (10 * 60 * 1000) <= v_now
         and rides.scheduled_departure_at > v_now
         and coalesce(rides.student_status_detail, '') not in (
           'pickup_approaching_10m',
           'grace_window',
           'missed_ride',
           'ride_completed',
           'cancelled'
         )
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'pickup_approaching_10m',
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           keep_waiting_closed_at = null,
           suggested_alternatives = '[]'::jsonb,
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'pickup_approaching_10m'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_pickup_10_count := v_pickup_10_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.pickup_approaching_10m:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.pickup_approaching_10m',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.pickup_approaching_10m',
        'studentStatusDetail', 'pickup_approaching_10m',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.schedule_type = 'scheduled'
         and rides.status = 'accepted'
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at - (20 * 60 * 1000) <= v_now
         and rides.scheduled_departure_at - (10 * 60 * 1000) > v_now
         and coalesce(rides.student_status_detail, '') not in (
           'pickup_approaching_20m',
           'pickup_approaching_10m',
           'grace_window',
           'missed_ride',
           'ride_completed',
           'cancelled'
         )
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'pickup_approaching_20m',
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           keep_waiting_closed_at = null,
           suggested_alternatives = '[]'::jsonb,
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'pickup_approaching_20m'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_pickup_20_count := v_pickup_20_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.pickup_approaching_20m:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.pickup_approaching_20m',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.pickup_approaching_20m',
        'studentStatusDetail', 'pickup_approaching_20m',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status = 'waiting_for_match'
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at - (30 * 60 * 1000) <= v_now
         and coalesce(rides.student_status_detail, '') <> 'matching_failed'
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'matching_failed',
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           keep_waiting_closed_at = null,
           suggested_alternatives = internal.shared_scheduled_batch_alternatives(
             rides.pickup_id,
             rides.destination_id,
             rides.scheduled_date,
             rides.scheduled_departure_at,
             greatest(1, coalesce(rides.seat_count, 1)),
             greatest(
               greatest(1, coalesce(rides.seat_capacity, 1)),
               coalesce(
                 p_scheduled_batch_capacity,
                 greatest(1, coalesce(rides.seat_capacity, 1)) * 10
               )
             ),
             greatest(1, coalesce(rides.seat_capacity, 1)),
             greatest(
               1,
               floor(
                 greatest(
                   greatest(1, coalesce(rides.seat_capacity, 1)),
                   coalesce(
                     p_scheduled_batch_capacity,
                     greatest(1, coalesce(rides.seat_capacity, 1)) * 10
                   )
                 )::numeric / greatest(1, coalesce(rides.seat_capacity, 1))
               )::integer
             ),
             v_dispatch_lead_minutes,
             3
           ),
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'matching_failed'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_matching_failed_count := v_matching_failed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.matching_failed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.matching_failed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.matching_failed',
        'studentStatusDetail', 'matching_failed',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'suggestedAlternatives', coalesce(v_ride.suggested_alternatives, '[]'::jsonb),
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status in ('scheduled_dispatching', 'waiting')
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at - (30 * 60 * 1000) <= v_now
         and coalesce(rides.student_status_detail, '') <> 'driver_assignment_failed'
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'driver_assignment_failed',
           driver_assignment_failure_started_at = rides.scheduled_departure_at - (30 * 60 * 1000),
           keep_waiting_until = rides.scheduled_departure_at - (20 * 60 * 1000),
           keep_waiting_closed_at = null,
           suggested_alternatives = internal.shared_scheduled_batch_alternatives(
             rides.pickup_id,
             rides.destination_id,
             rides.scheduled_date,
             rides.scheduled_departure_at,
             greatest(1, coalesce(rides.seat_count, 1)),
             greatest(
               greatest(1, coalesce(rides.seat_capacity, 1)),
               coalesce(
                 p_scheduled_batch_capacity,
                 greatest(1, coalesce(rides.seat_capacity, 1)) * 10
               )
             ),
             greatest(1, coalesce(rides.seat_capacity, 1)),
             greatest(
               1,
               floor(
                 greatest(
                   greatest(1, coalesce(rides.seat_capacity, 1)),
                   coalesce(
                     p_scheduled_batch_capacity,
                     greatest(1, coalesce(rides.seat_capacity, 1)) * 10
                   )
                 )::numeric / greatest(1, coalesce(rides.seat_capacity, 1))
               )::integer
             ),
             v_dispatch_lead_minutes,
             3
           ),
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'driver_assignment_failed'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_driver_failed_count := v_driver_failed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.driver_assignment_failed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.driver_assignment_failed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.driver_assignment_failed',
        'studentStatusDetail', 'driver_assignment_failed',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'suggestedAlternatives', coalesce(v_ride.suggested_alternatives, '[]'::jsonb),
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status in ('scheduled_dispatching', 'waiting')
         and rides.student_status_detail = 'driver_assignment_failed'
         and rides.keep_waiting_until is not null
         and rides.keep_waiting_until <= v_now
         and rides.keep_waiting_closed_at is null
       order by rides.keep_waiting_until asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set keep_waiting_closed_at = v_now,
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and rides.keep_waiting_closed_at is null
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_keep_waiting_closed_count := v_keep_waiting_closed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.keep_waiting_closed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.keep_waiting_window_closed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'studentStatusDetail', 'driver_assignment_failed',
        'keepWaitingClosedAt', v_now,
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'claimedCount', v_claimed_count,
    'enqueuedCount', v_enqueued_count,
    'duplicateCount', v_duplicate_count,
    'pickupApproaching20mCount', v_pickup_20_count,
    'pickupApproaching10mCount', v_pickup_10_count,
    'matchingFailedCount', v_matching_failed_count,
    'driverAssignmentFailedCount', v_driver_failed_count,
    'keepWaitingClosedCount', v_keep_waiting_closed_count,
    'rideIds', v_ride_ids
  );
end;
$$;

revoke all on function api.advance_scheduled_ride_lifecycle(bigint, integer, integer, integer)
from public, anon, authenticated;

grant execute on function api.advance_scheduled_ride_lifecycle(bigint, integer, integer, integer)
to service_role;
