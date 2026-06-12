alter table public.rides
  add column if not exists student_status_detail text,
  add column if not exists keep_waiting_until bigint,
  add column if not exists driver_assignment_failure_started_at bigint,
  add column if not exists keep_waiting_closed_at bigint,
  add column if not exists suggested_alternatives jsonb not null default '[]'::jsonb;

create or replace function api.dispatch_due_scheduled_rides(
  p_now bigint,
  p_limit integer,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_search record;
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 100)));
  v_claimed_count integer := 0;
  v_dispatched_count integer := 0;
  v_enqueued_count integer := 0;
  v_changed_count integer := 0;
  v_ride_ids text[] := array[]::text[];
begin
  for v_ride in
    with due as (
      select rides.*
        from public.rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status = 'scheduled_confirmed'
         and rides.dispatch_at <= p_now
       order by rides.dispatch_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set status = 'scheduled_dispatching',
           updated_at = p_now
      from due
     where rides.id = due.id
       and rides.status = 'scheduled_confirmed'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;

    select *
      into v_search
      from internal.compute_search_window(
        p_now,
        p_now,
        p_step_meters,
        p_max_meters,
        p_step_interval_ms
      );

    insert into internal.ride_search_state (
      ride_id,
      status,
      current_step,
      max_step,
      current_radius_meters,
      max_radius_meters,
      notified_drivers_count,
      next_expansion_at,
      created_at,
      updated_at
    ) values (
      v_ride.id,
      'searching',
      v_search.current_step,
      v_search.max_step,
      v_search.current_radius_meters,
      v_search.max_radius_meters,
      0,
      v_search.next_expansion_at,
      p_now,
      p_now
    )
    on conflict (ride_id) do update
       set status = 'searching',
           current_step = excluded.current_step,
           max_step = excluded.max_step,
           current_radius_meters = excluded.current_radius_meters,
           max_radius_meters = excluded.max_radius_meters,
           notified_drivers_count = 0,
           last_notified_at = null,
           last_notified_step = null,
           last_expanded_at = null,
           next_expansion_at = excluded.next_expansion_at,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at;

    update public.rides
       set status = 'waiting',
           student_status_detail = 'assigning_driver',
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           keep_waiting_closed_at = null,
           suggested_alternatives = '[]'::jsonb,
           updated_at = p_now,
           ride_state_version = ride_state_version + 1
     where id = v_ride.id
       and status = 'scheduled_dispatching';

    get diagnostics v_changed_count = row_count;
    if v_changed_count > 0 then
      v_dispatched_count := v_dispatched_count + 1;
      v_ride_ids := array_append(v_ride_ids, v_ride.id);

      perform internal.enqueue_outbox_event(
        'ride',
        v_ride.id,
        'ride.requested',
        pg_catalog.jsonb_build_object(
          'rideId', v_ride.id,
          'studentId', null,
          'pickupLat', v_ride.pickup_lat,
          'pickupLng', v_ride.pickup_lng,
          'pickupName', v_ride.pickup_name,
          'destinationName', v_ride.destination_name,
          'destLat', v_ride.dest_lat,
          'destLng', v_ride.dest_lng,
          'scheduledTimeLabel', v_ride.scheduled_time_label,
          'scheduleType', v_ride.schedule_type,
          'scheduledDate', v_ride.scheduled_date,
          'scheduledDepartureAt', v_ride.scheduled_departure_at,
          'latestArrivalAt', v_ride.latest_arrival_at,
          'dispatchAt', v_ride.dispatch_at,
          'scheduleGroupKey', v_ride.schedule_group_key,
          'createdAt', p_now,
          'matching', pg_catalog.jsonb_build_object(
            'stepMeters', p_step_meters,
            'maxMeters', p_max_meters,
            'stepIntervalMs', p_step_interval_ms
          )
        ),
        'ride.requested:' || v_ride.id,
        p_now,
        p_now
      );
      v_enqueued_count := v_enqueued_count + 1;
    end if;
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'claimedCount', v_claimed_count,
    'dispatchedCount', v_dispatched_count,
    'enqueuedCount', v_enqueued_count,
    'rideIds', coalesce(to_jsonb(v_ride_ids), '[]'::jsonb)
  );
end;
$$;

revoke all on function api.dispatch_due_scheduled_rides(
  bigint,
  integer,
  integer,
  integer,
  integer
) from public, anon, authenticated;

grant execute on function api.dispatch_due_scheduled_rides(
  bigint,
  integer,
  integer,
  integer,
  integer
) to service_role;
