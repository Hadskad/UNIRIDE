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
  returning ride_state_version into v_state_version;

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

create or replace function api.legacy_accept_ride(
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

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'accepted'
  );
end;
$$;

create or replace function api.legacy_update_ride_status(
  p_ride_id text,
  p_status text,
  p_updated_at bigint,
  p_completed_at bigint,
  p_cancelled_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride_id text;
begin
  update public.rides
     set status = p_status,
         completed_at = coalesce(p_completed_at, completed_at),
         cancelled_at = coalesce(p_cancelled_at, cancelled_at),
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_found',
      'rideId', p_ride_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', p_status
  );
end;
$$;

create or replace function api.legacy_revert_accepted_to_waiting(
  p_ride_id text,
  p_driver_id text,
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
     set status = 'waiting',
         driver_id = null,
         driver_name = null,
         driver_phone = null,
         vehicle_info = null,
         driver_to_pickup_meters = null,
         pickup_to_destination_meters = null,
         total_meters = null,
         route_base_fare_naira = null,
         driver_pickup_surcharge_naira = null,
         fare_naira = null,
         fare_message = null,
         fare_calculated_at = null,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'accepted'
     and driver_id = p_driver_id
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_requeueable',
      'rideId', p_ride_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'waiting'
  );
end;
$$;

create or replace function api.apply_search_dispatch(
  p_ride_id text,
  p_search_status text,
  p_current_step integer,
  p_current_radius_meters double precision,
  p_next_expansion_at bigint,
  p_updated_at bigint,
  p_last_expanded_at bigint,
  p_notification_step integer,
  p_notification_at bigint,
  p_offers jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_inserted_count integer := 0;
  v_inserted_offers jsonb := '[]'::jsonb;
  v_state_updated boolean := false;
  v_state internal.ride_search_state%rowtype;
  v_ride_state_version bigint;
begin
  with requested_offers as (
    select
      x.driver_id,
      x.search_step,
      x.distance_meters,
      x.pickup_name,
      x.pickup_lat,
      x.pickup_lng,
      x.destination_name,
      x.dest_lat,
      x.dest_lng,
      x.scheduled_time_label,
      x.fare_preview_naira,
      x.fare_preview_message
    from jsonb_to_recordset(coalesce(p_offers, '[]'::jsonb)) as x(
      driver_id text,
      search_step integer,
      distance_meters double precision,
      pickup_name text,
      pickup_lat double precision,
      pickup_lng double precision,
      destination_name text,
      dest_lat double precision,
      dest_lng double precision,
      scheduled_time_label text,
      fare_preview_naira bigint,
      fare_preview_message text
    )
    where x.driver_id is not null
  ),
  inserted as (
    insert into internal.driver_offers (
      ride_id,
      driver_id,
      status,
      search_step,
      distance_meters,
      pickup_name,
      pickup_lat,
      pickup_lng,
      destination_name,
      dest_lat,
      dest_lng,
      scheduled_time_label,
      fare_preview_naira,
      fare_preview_message,
      created_at,
      updated_at
    )
    select
      p_ride_id,
      requested_offers.driver_id,
      'pending',
      requested_offers.search_step,
      requested_offers.distance_meters,
      requested_offers.pickup_name,
      requested_offers.pickup_lat,
      requested_offers.pickup_lng,
      requested_offers.destination_name,
      requested_offers.dest_lat,
      requested_offers.dest_lng,
      requested_offers.scheduled_time_label,
      requested_offers.fare_preview_naira,
      requested_offers.fare_preview_message,
      p_updated_at,
      p_updated_at
    from requested_offers
    where not exists (
      select 1
        from internal.driver_offers as existing
       where existing.ride_id = p_ride_id
         and existing.driver_id = requested_offers.driver_id
         and existing.status = 'pending'
    )
    returning *
  ),
  aggregate_inserted as (
    select
      count(*)::integer as inserted_count,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', inserted.id,
            'rideId', inserted.ride_id,
            'driverId', inserted.driver_id,
            'status', inserted.status,
            'searchStep', inserted.search_step,
            'distanceMeters', inserted.distance_meters,
            'pickupName', inserted.pickup_name,
            'pickupLat', inserted.pickup_lat,
            'pickupLng', inserted.pickup_lng,
            'destinationName', inserted.destination_name,
            'destLat', inserted.dest_lat,
            'destLng', inserted.dest_lng,
            'scheduledTimeLabel', inserted.scheduled_time_label,
            'farePreviewNaira', inserted.fare_preview_naira,
            'farePreviewMessage', inserted.fare_preview_message,
            'createdAt', inserted.created_at,
            'updatedAt', inserted.updated_at
          )
          order by inserted.created_at asc, inserted.id asc
        ),
        '[]'::jsonb
      ) as inserted_offers
    from inserted
  ),
  updated as (
    update internal.ride_search_state as state
       set status = coalesce(p_search_status, state.status),
           current_step = p_current_step,
           current_radius_meters = p_current_radius_meters,
           notified_drivers_count = (
             select count(*)
               from internal.driver_offers as offers
              where offers.ride_id = p_ride_id
           ),
           last_notified_at = case
             when (select inserted_count from aggregate_inserted) > 0 then p_notification_at
             else state.last_notified_at
           end,
           last_notified_step = case
             when (select inserted_count from aggregate_inserted) > 0 then p_notification_step
             else state.last_notified_step
           end,
           last_expanded_at = coalesce(p_last_expanded_at, state.last_expanded_at),
           next_expansion_at = p_next_expansion_at,
           updated_at = p_updated_at
     where state.ride_id = p_ride_id
    returning state.*
  )
  select
    aggregate_inserted.inserted_count,
    aggregate_inserted.inserted_offers,
    exists(select 1 from updated)
    into
      v_inserted_count,
      v_inserted_offers,
      v_state_updated
    from aggregate_inserted
    left join updated on true;

  if not v_state_updated then
    raise exception 'Missing ride_search_state for ride %.', p_ride_id;
  end if;

  update public.rides
     set updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'waiting'
  returning ride_state_version into v_ride_state_version;

  if v_ride_state_version is null then
    raise exception 'Ride % is missing or no longer waiting.', p_ride_id;
  end if;

  select *
    into v_state
    from internal.ride_search_state
   where ride_id = p_ride_id
   limit 1;

  if not found then
    raise exception 'Missing ride_search_state for ride %.', p_ride_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'rideStateVersion', v_ride_state_version,
    'insertedCount', coalesce(v_inserted_count, 0),
    'insertedOffers', coalesce(v_inserted_offers, '[]'::jsonb),
    'searchState', jsonb_build_object(
      'rideId', v_state.ride_id,
      'status', v_state.status,
      'currentStep', v_state.current_step,
      'maxStep', v_state.max_step,
      'currentRadiusMeters', v_state.current_radius_meters,
      'maxRadiusMeters', v_state.max_radius_meters,
      'notifiedDriversCount', v_state.notified_drivers_count,
      'lastNotifiedAt', v_state.last_notified_at,
      'lastNotifiedStep', v_state.last_notified_step,
      'lastExpandedAt', v_state.last_expanded_at,
      'nextExpansionAt', v_state.next_expansion_at,
      'createdAt', v_state.created_at,
      'updatedAt', v_state.updated_at,
      'rideStateVersion', v_ride_state_version
    )
  );
end;
$$;

grant execute on all functions in schema api to service_role;
