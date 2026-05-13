create or replace function api.broadcast_ride_state_snapshot(
  p_ride_id text,
  p_event_type text,
  p_event_id text,
  p_actor_id text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_search internal.ride_search_state%rowtype;
  v_topic text;
  v_payload jsonb;
begin
  if p_ride_id is null or pg_catalog.btrim(p_ride_id) = '' then
    raise exception 'p_ride_id is required.';
  end if;

  if p_event_type is null or pg_catalog.btrim(p_event_type) = '' then
    raise exception 'p_event_type is required.';
  end if;

  select *
    into v_ride
    from public.rides
   where id = p_ride_id
   limit 1;

  if not found then
    raise exception 'Ride % not found.', p_ride_id;
  end if;

  if p_event_type = 'ride.accepted'
     and v_ride.status = 'accepted'
     and v_ride.fare_calculated_at is null then
    raise exception 'Accepted ride % is not finalized for broadcast.', p_ride_id;
  end if;

  select *
    into v_search
    from internal.ride_search_state
   where ride_id = p_ride_id
   limit 1;

  v_topic := 'ride:' || p_ride_id || ':state';
  v_payload := pg_catalog.jsonb_build_object(
    'id', v_ride.id,
    'rideId', v_ride.id,
    'pickupId', v_ride.pickup_id,
    'pickupLat', v_ride.pickup_lat,
    'pickupLng', v_ride.pickup_lng,
    'pickupName', v_ride.pickup_name,
    'destinationId', v_ride.destination_id,
    'destLat', v_ride.dest_lat,
    'destLng', v_ride.dest_lng,
    'destinationName', v_ride.destination_name,
    'status', v_ride.status,
    'studentName', case when v_ride.status <> 'waiting' then v_ride.student_name else null end,
    'studentPhone', case when v_ride.status <> 'waiting' then v_ride.student_phone else null end,
    'driverId', v_ride.driver_id,
    'driverName', v_ride.driver_name,
    'driverPhone', v_ride.driver_phone,
    'vehicleInfo', v_ride.vehicle_info,
    'scheduledTimeLabel', v_ride.scheduled_time_label,
    'driverToPickupMeters', case when v_ride.status <> 'waiting' then v_ride.driver_to_pickup_meters else null end,
    'pickupToDestinationMeters', case when v_ride.status <> 'waiting' then v_ride.pickup_to_destination_meters else null end,
    'totalMeters', case when v_ride.status <> 'waiting' then v_ride.total_meters else null end,
    'routeBaseFareNaira', case when v_ride.status <> 'waiting' then v_ride.route_base_fare_naira else null end,
    'driverPickupSurchargeNaira', case when v_ride.status <> 'waiting' then v_ride.driver_pickup_surcharge_naira else null end,
    'fareNaira', case when v_ride.status <> 'waiting' then v_ride.fare_naira else null end,
    'fareMessage', case when v_ride.status <> 'waiting' then v_ride.fare_message else null end,
    'fareCalculatedAt', case when v_ride.status <> 'waiting' then v_ride.fare_calculated_at else null end,
    'completedAt', v_ride.completed_at,
    'cancelledAt', v_ride.cancelled_at,
    'createdAt', v_ride.created_at,
    'updatedAt', v_ride.updated_at,
    'stateVersion', v_ride.ride_state_version,
    'eventId', p_event_id,
    'eventType', p_event_type,
    'actorId', p_actor_id,
    'searchProgress', case
      when v_ride.status = 'waiting' and v_search.ride_id is not null then
        pg_catalog.jsonb_build_object(
          'notifiedDriversCount', v_search.notified_drivers_count,
          'currentStep', v_search.current_step,
          'maxStep', v_search.max_step,
          'currentRadiusMeters', v_search.current_radius_meters,
          'maxRadiusMeters', v_search.max_radius_meters,
          'lastNotifiedAt', v_search.last_notified_at,
          'lastNotifiedStep', v_search.last_notified_step
        )
      else null
    end
  );

  perform realtime.send(v_payload, p_event_type, v_topic, true);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'eventType', p_event_type,
    'topic', v_topic
  );
end;
$$;

revoke all on function api.broadcast_ride_state_snapshot(text, text, text, text)
  from public, anon, authenticated;

grant execute on function api.broadcast_ride_state_snapshot(text, text, text, text)
  to service_role;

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
begin
  update public.rides
     set status = 'accepted',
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
      'acceptedAt', p_updated_at
    ),
    'ride.accepted:' || p_ride_id || ':' || p_driver_id,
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

revoke all on function api.claim_ride_acceptance(text, text, text, text, text, bigint)
  from public, anon, authenticated;

grant execute on function api.claim_ride_acceptance(text, text, text, text, text, bigint)
  to service_role;

create or replace function api.set_ride_fare_details(
  p_ride_id text,
  p_driver_to_pickup_meters double precision,
  p_route_base_fare_naira bigint,
  p_driver_pickup_surcharge_naira bigint,
  p_fare_naira bigint,
  p_fare_message text,
  p_fare_calculated_at bigint,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_driver_id text;
  v_state_version bigint;
begin
  update public.rides
     set driver_to_pickup_meters = p_driver_to_pickup_meters,
         pickup_to_destination_meters = null,
         total_meters = null,
         route_base_fare_naira = p_route_base_fare_naira,
         driver_pickup_surcharge_naira = p_driver_pickup_surcharge_naira,
         fare_naira = p_fare_naira,
         fare_message = p_fare_message,
         fare_calculated_at = p_fare_calculated_at,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'accepted'
  returning driver_id, ride_state_version into v_driver_id, v_state_version;

  if v_state_version is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_accepted',
      'rideId', p_ride_id
    );
  end if;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.status_changed',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'status', 'accepted',
      'updatedAt', p_updated_at,
      'fareCalculatedAt', p_fare_calculated_at
    ),
    'ride.fare_finalized:' || p_ride_id || ':' || coalesce(p_fare_calculated_at, p_updated_at)::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'accepted',
    'rideStateVersion', v_state_version
  );
end;
$$;

revoke all on function api.set_ride_fare_details(
  text,
  double precision,
  bigint,
  bigint,
  bigint,
  text,
  bigint,
  bigint
) from public, anon, authenticated;

grant execute on function api.set_ride_fare_details(
  text,
  double precision,
  bigint,
  bigint,
  bigint,
  text,
  bigint,
  bigint
) to service_role;
