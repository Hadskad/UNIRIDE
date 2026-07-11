create index if not exists driver_offers_pending_created_idx
  on internal.driver_offers(created_at, id)
  where status = 'pending';

create or replace function api.get_driver_offer_by_id(
  p_offer_id uuid
) returns setof internal.driver_offers
language sql
security invoker
set search_path = ''
as $$
  select *
    from internal.driver_offers
   where id = p_offer_id
   limit 1;
$$;

create or replace function api.enqueue_missing_driver_offer_created_events(
  p_now bigint,
  p_limit integer default 500
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_due_count integer := 0;
  v_enqueued_count integer := 0;
begin
  with candidates as (
    select
      offers.id,
      offers.ride_id,
      offers.driver_id
    from internal.driver_offers as offers
    join public.rides as rides
      on rides.id = offers.ride_id
    where offers.status = 'pending'
      and rides.status = 'waiting'
      and not exists (
        select 1
          from internal.outbox_events as events
         where events.dedupe_key = 'driver_offer.created:' || offers.id::text
      )
    order by offers.created_at asc, offers.id asc
    limit v_limit
  ),
  enqueued as (
    select internal.enqueue_outbox_event(
      'driver_offer',
      candidates.id::text,
      'driver_offer.created',
      pg_catalog.jsonb_build_object(
        'rideId', candidates.ride_id,
        'offerId', candidates.id::text,
        'driverId', candidates.driver_id
      ),
      'driver_offer.created:' || candidates.id::text,
      p_now,
      p_now
    ) as event_id
    from candidates
  )
  select
    (select count(*)::integer from candidates),
    (select count(*)::integer from enqueued)
    into v_due_count, v_enqueued_count;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'dueCount', coalesce(v_due_count, 0),
    'enqueuedCount', coalesce(v_enqueued_count, 0)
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
      x.ride_type,
      x.seat_count,
      x.passenger_count,
      x.seat_capacity,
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
      ride_type text,
      seat_count integer,
      passenger_count integer,
      seat_capacity integer,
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
      ride_type,
      seat_count,
      passenger_count,
      seat_capacity,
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
      coalesce(requested_offers.ride_type, 'private'),
      coalesce(requested_offers.seat_count, 1),
      coalesce(requested_offers.passenger_count, 1),
      coalesce(requested_offers.seat_capacity, 1),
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
  delivery_events as (
    select internal.enqueue_outbox_event(
      'driver_offer',
      inserted.id::text,
      'driver_offer.created',
      pg_catalog.jsonb_build_object(
        'rideId', inserted.ride_id,
        'offerId', inserted.id::text,
        'driverId', inserted.driver_id
      ),
      'driver_offer.created:' || inserted.id::text,
      p_updated_at,
      p_updated_at
    ) as event_id
    from inserted
  ),
  aggregate_delivery_events as (
    select count(*)::integer as delivery_event_count
      from delivery_events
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
            'rideType', coalesce(inserted.ride_type, 'private'),
            'seatCount', coalesce(inserted.seat_count, 1),
            'passengerCount', coalesce(inserted.passenger_count, 1),
            'seatCapacity', coalesce(inserted.seat_capacity, 1),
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
    cross join aggregate_delivery_events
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

revoke all on function api.get_driver_offer_by_id(uuid)
  from public, anon, authenticated;
revoke all on function api.enqueue_missing_driver_offer_created_events(bigint, integer)
  from public, anon, authenticated;

grant execute on function api.get_driver_offer_by_id(uuid)
  to service_role;
grant execute on function api.enqueue_missing_driver_offer_created_events(bigint, integer)
  to service_role;
grant execute on function api.apply_search_dispatch(
  text, text, integer, double precision, bigint, bigint, bigint, integer, bigint, jsonb
) to service_role;
