create or replace function api.claim_ride_acceptance(
  p_ride_id text,
  p_driver_id text,
  p_driver_name text,
  p_driver_phone text,
  p_vehicle_info text,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride_id text;
  v_active_ride_count integer := 0;
  v_max_active_ride_count integer := 3;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'uniride:driver_acceptance:' || coalesce(p_driver_id, ''),
      0
    )
  );

  select count(*)::integer
    into v_active_ride_count
    from public.rides
   where driver_id = p_driver_id
     and status in ('accepted', 'picked_up', 'in_progress');

  if v_active_ride_count >= v_max_active_ride_count then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'driver_active_ride_limit_reached',
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'activeRideCount', v_active_ride_count,
      'maxActiveRideCount', v_max_active_ride_count
    );
  end if;

  update public.rides
     set status = 'accepted',
         student_status_detail = case
           when schedule_type = 'scheduled' then 'driver_assigned'
           else null
         end,
         keep_waiting_until = null,
         driver_assignment_failure_started_at = null,
         keep_waiting_closed_at = null,
         suggested_alternatives = '[]'::jsonb,
         driver_id = p_driver_id,
         driver_name = p_driver_name,
         driver_phone = p_driver_phone,
         vehicle_info = p_vehicle_info,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'waiting'
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_waiting',
      'rideId', p_ride_id
    );
  end if;

  update internal.driver_offers
     set status = 'accepted',
         updated_at = p_updated_at,
         accepted_at = p_updated_at
   where ride_id = p_ride_id
     and driver_id = p_driver_id
     and status = 'pending';

  update internal.driver_offers
     set status = 'withdrawn',
         updated_at = p_updated_at,
         withdrawn_at = p_updated_at
   where ride_id = p_ride_id
     and driver_id <> p_driver_id
     and status = 'pending';

  update internal.ride_search_state
     set status = 'matched',
         updated_at = p_updated_at,
         next_expansion_at = null
   where ride_id = p_ride_id;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.accepted',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'driverName', p_driver_name,
      'driverPhone', p_driver_phone,
      'vehicleInfo', p_vehicle_info,
      'updatedAt', p_updated_at
    ),
    'ride.accepted:' || p_ride_id || ':' || p_driver_id || ':' || p_updated_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'accepted',
    'driverId', p_driver_id
  );
end;
$$;

revoke all on function api.claim_ride_acceptance(
  text, text, text, text, text, bigint
) from public, anon, authenticated;

grant execute on function api.claim_ride_acceptance(
  text, text, text, text, text, bigint
) to service_role;
