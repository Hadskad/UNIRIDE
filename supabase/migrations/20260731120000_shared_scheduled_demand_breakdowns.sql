alter table internal.shared_scheduled_booking_attempts
  add column if not exists pickup_id text,
  add column if not exists pickup_name text,
  add column if not exists destination_id text,
  add column if not exists destination_name text,
  add column if not exists scheduled_time_label text;

update internal.shared_scheduled_booking_attempts as attempt
   set pickup_id = coalesce(attempt.pickup_id, ride.pickup_id),
       pickup_name = coalesce(attempt.pickup_name, ride.pickup_name),
       destination_id = coalesce(attempt.destination_id, ride.destination_id),
       destination_name = coalesce(attempt.destination_name, ride.destination_name),
       scheduled_time_label = coalesce(
         attempt.scheduled_time_label,
         ride.scheduled_time_label
       )
  from public.rides as ride
 where attempt.ride_id = ride.id
   and (
     attempt.pickup_id is null
     or attempt.pickup_name is null
     or attempt.destination_id is null
     or attempt.destination_name is null
     or attempt.scheduled_time_label is null
   );

create or replace function api.create_ride_request(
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
  p_ride_type text,
  p_seat_count integer,
  p_seat_capacity integer,
  p_created_at bigint,
  p_updated_at bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer,
  p_schedule_type text,
  p_scheduled_date text,
  p_scheduled_departure_at bigint,
  p_latest_arrival_at bigint,
  p_dispatch_at bigint,
  p_schedule_group_key text,
  p_scheduled_batch_capacity integer,
  p_scheduled_dispatch_lead_minutes integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_result_ride_id text;
  v_passenger_id uuid;
  v_attempted_at bigint := coalesce(
    p_created_at,
    (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
  );
  v_updated_at bigint := coalesce(p_updated_at, v_attempted_at);
  v_grouped_at bigint;
begin
  v_result := api.create_ride_request_without_metrics(
    p_ride_id, p_pickup_id, p_pickup_name, p_pickup_lat, p_pickup_lng,
    p_destination_id, p_dest_lat, p_dest_lng, p_destination_name,
    p_student_id, p_student_name, p_student_phone, p_scheduled_time_label,
    p_ride_type, p_seat_count, p_seat_capacity, p_created_at, p_updated_at,
    p_step_meters, p_max_meters, p_step_interval_ms, p_schedule_type,
    p_scheduled_date, p_scheduled_departure_at, p_latest_arrival_at,
    p_dispatch_at, p_schedule_group_key, p_scheduled_batch_capacity,
    p_scheduled_dispatch_lead_minutes
  );

  if p_ride_type = 'shared'
     and p_schedule_type = 'scheduled'
     and p_scheduled_departure_at is not null then
    if coalesce((v_result->>'ok')::boolean, false) then
      v_result_ride_id := nullif(pg_catalog.btrim(v_result->>'rideId'), '');

      select passenger.id
        into v_passenger_id
        from public.ride_passengers as passenger
       where passenger.ride_id = v_result_ride_id
         and passenger.student_id is not distinct from p_student_id
       order by passenger.created_at desc, passenger.id desc
       limit 1;

      if v_result_ride_id is null or v_passenger_id is null then
        raise exception 'Admitted shared scheduled request is missing passenger evidence.';
      end if;

      if coalesce(v_result->>'status', '') in (
        'scheduled_confirmed', 'scheduled_dispatching', 'waiting', 'accepted',
        'picked_up', 'in_progress', 'completed'
      ) then
        v_grouped_at := v_updated_at;
      end if;

      insert into internal.shared_scheduled_booking_attempts (
        request_id, student_id, ride_id, passenger_id, attempted_at,
        scheduled_departure_at, outcome, grouped_at, pickup_id, pickup_name,
        destination_id, destination_name, scheduled_time_label, created_at,
        updated_at
      ) values (
        p_ride_id, p_student_id, v_result_ride_id, v_passenger_id,
        v_attempted_at, p_scheduled_departure_at, 'admitted', v_grouped_at,
        p_pickup_id, p_pickup_name, p_destination_id, p_destination_name,
        p_scheduled_time_label, v_attempted_at, v_updated_at
      );
    elsif v_result->>'reason' = 'scheduled_batch_full' then
      insert into internal.shared_scheduled_booking_attempts (
        request_id, student_id, attempted_at, scheduled_departure_at, outcome,
        pickup_id, pickup_name, destination_id, destination_name,
        scheduled_time_label, created_at, updated_at
      ) values (
        p_ride_id, p_student_id, v_attempted_at, p_scheduled_departure_at,
        'batch_full', p_pickup_id, p_pickup_name, p_destination_id,
        p_destination_name, p_scheduled_time_label, v_attempted_at, v_updated_at
      );
    end if;
  end if;

  return v_result;
end;
$$;

create or replace function api.get_shared_scheduled_demand_metrics(
  p_from bigint,
  p_to bigint,
  p_as_of bigint,
  p_route_offset integer default 0,
  p_route_limit integer default 50
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if p_to <= p_from or p_as_of < 0 then
    raise exception 'Invalid shared scheduled metrics range.';
  end if;
  if p_route_offset < 0 or p_route_limit < 1 or p_route_limit > 100 then
    raise exception 'Invalid route pagination.';
  end if;

  with metadata as (
    select tracking_complete_from
      from internal.shared_scheduled_metrics_metadata
     where singleton = true
  ),
  bounds as (
    select
      tracking_complete_from,
      greatest(p_from, tracking_complete_from) as effective_from
    from metadata
  ),
  cohort as materialized (
    select
      attempt.*,
      extract(isodow from (
        pg_catalog.to_timestamp(attempt.scheduled_departure_at / 1000.0)
        at time zone 'Africa/Lagos'
      ))::integer as weekday,
      (
        extract(hour from (
          pg_catalog.to_timestamp(attempt.scheduled_departure_at / 1000.0)
          at time zone 'Africa/Lagos'
        ))::integer * 60
        + extract(minute from (
          pg_catalog.to_timestamp(attempt.scheduled_departure_at / 1000.0)
          at time zone 'Africa/Lagos'
        ))::integer
      ) as slot_minutes
    from internal.shared_scheduled_booking_attempts as attempt
    cross join bounds
    where attempt.attempted_at >= bounds.effective_from
      and attempt.attempted_at < p_to
  ),
  summary as (
    select
      count(*)::bigint as total_ride_requests,
      count(*) filter (where completed_at is not null)::bigint as served_count,
      count(*) filter (where grouped_at is not null)::bigint as grouped_count,
      count(*) filter (
        where outcome = 'admitted'
          and grouped_at is null
          and cancelled_before_grouping_at is null
          and (matching_failed_at is not null or scheduled_departure_at <= p_as_of)
      )::bigint as grouping_failure_count,
      count(*) filter (where outcome = 'batch_full')::bigint
        as batch_full_error_count,
      count(*) filter (
        where nullif(pg_catalog.btrim(pickup_name), '') is null
          or nullif(pg_catalog.btrim(destination_name), '') is null
      )::bigint as unattributed_request_count
    from cohort
  ),
  route_groups as (
    select
      weekday,
      slot_minutes,
      coalesce(pickup_id, '') as pickup_id,
      coalesce(nullif(pg_catalog.btrim(pickup_name), ''), 'Unknown route')
        as pickup_name,
      coalesce(destination_id, '') as destination_id,
      coalesce(nullif(pg_catalog.btrim(destination_name), ''), 'Unknown route')
        as destination_name,
      count(*)::bigint as requested_count,
      count(*) filter (where grouped_at is not null)::bigint as grouped_count
    from cohort
    group by weekday, slot_minutes, coalesce(pickup_id, ''),
      coalesce(nullif(pg_catalog.btrim(pickup_name), ''), 'Unknown route'),
      coalesce(destination_id, ''),
      coalesce(nullif(pg_catalog.btrim(destination_name), ''), 'Unknown route')
  ),
  route_page as (
    select *
      from route_groups
     order by weekday, slot_minutes, pickup_name, destination_name,
       pickup_id, destination_id
     offset p_route_offset
     limit p_route_limit
  ),
  time_groups as (
    select
      weekday,
      slot_minutes,
      count(*)::bigint as requested_count,
      count(*) filter (where completed_at is not null)::bigint as served_count,
      count(*) filter (where outcome = 'batch_full')::bigint as batch_full_count
    from cohort
    group by weekday, slot_minutes
  )
  select pg_catalog.jsonb_build_object(
    'totalRideRequests', summary.total_ride_requests,
    'servedCount', summary.served_count,
    'groupedCount', summary.grouped_count,
    'groupingFailureCount', summary.grouping_failure_count,
    'batchFullErrorCount', summary.batch_full_error_count,
    'notGroupedCount', summary.total_ride_requests - summary.grouped_count,
    'trackingCompleteFrom', bounds.tracking_complete_from,
    'effectiveFrom', bounds.effective_from,
    'coverageComplete', p_from >= bounds.tracking_complete_from,
    'calculatedAt', p_as_of,
    'unattributedRequestCount', summary.unattributed_request_count,
    'routeTotalRows', (select count(*) from route_groups),
    'demandByRoute', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'weekday', weekday,
        'slotMinutes', slot_minutes,
        'pickupId', pickup_id,
        'pickupName', pickup_name,
        'destinationId', destination_id,
        'destinationName', destination_name,
        'requested', requested_count,
        'grouped', grouped_count,
        'notGrouped', requested_count - grouped_count
      ) order by weekday, slot_minutes, pickup_name, destination_name,
        pickup_id, destination_id)
      from route_page
    ), '[]'::jsonb),
    'demandByTime', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'weekday', weekday,
        'slotMinutes', slot_minutes,
        'requested', requested_count,
        'served', served_count,
        'batchFull', batch_full_count
      ) order by weekday, slot_minutes)
      from time_groups
    ), '[]'::jsonb)
  ) into v_result
  from summary
  cross join bounds;

  return v_result;
end;
$$;

revoke all on function api.get_shared_scheduled_demand_metrics(
  bigint, bigint, bigint, integer, integer
) from public, anon, authenticated;

grant execute on function api.get_shared_scheduled_demand_metrics(
  bigint, bigint, bigint, integer, integer
) to service_role;
