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
      ride.status as current_ride_status,
      ride.student_status_detail as current_student_status_detail,
      ride.driver_id as current_driver_id,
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
    left join public.rides as ride on ride.id = attempt.ride_id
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
      count(*) filter (where grouped_at is not null)::bigint as grouped_count,
      count(*) filter (
        where grouped_at is not null
          and current_ride_status in ('scheduled_dispatching', 'waiting')
          and current_student_status_detail is distinct from
            'driver_assignment_failed'
          and nullif(pg_catalog.btrim(current_driver_id), '') is null
      )::bigint as assigning_driver_count,
      count(*) filter (
        where grouped_at is not null
          and current_ride_status in ('accepted', 'picked_up', 'in_progress')
          and nullif(pg_catalog.btrim(current_driver_id), '') is not null
      )::bigint as driver_assigned_count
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
        'assigningDriver', assigning_driver_count,
        'driverAssigned', driver_assigned_count,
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
