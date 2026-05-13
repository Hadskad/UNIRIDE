alter table public.rides
  add column if not exists ride_state_version bigint not null default 0;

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

create or replace function api.requeue_accepted_ride(
  p_ride_id text,
  p_driver_id text,
  p_updated_at bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_created_at bigint;
  v_search record;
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
  returning created_at into v_created_at;

  if v_created_at is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_requeueable',
      'rideId', p_ride_id
    );
  end if;

  select *
    into v_search
    from internal.compute_search_window(
      v_created_at,
      p_updated_at,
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
    last_notified_at,
    last_notified_step,
    last_expanded_at,
    next_expansion_at,
    created_at,
    updated_at
  ) values (
    p_ride_id,
    'searching',
    v_search.current_step,
    v_search.max_step,
    v_search.current_radius_meters,
    v_search.max_radius_meters,
    0,
    null,
    null,
    null,
    v_search.next_expansion_at,
    v_created_at,
    p_updated_at
  )
  on conflict (ride_id) do update
    set status = 'searching',
        current_step = excluded.current_step,
        max_step = excluded.max_step,
        current_radius_meters = excluded.current_radius_meters,
        max_radius_meters = excluded.max_radius_meters,
        updated_at = excluded.updated_at,
        next_expansion_at = excluded.next_expansion_at;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.requeued',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'requeuedAt', p_updated_at
    ),
    'ride.requeued:' || p_ride_id || ':' || p_updated_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'waiting'
  );
end;
$$;

create or replace function api.cancel_waiting_or_accepted_ride(
  p_ride_id text,
  p_cancelled_by text,
  p_updated_at bigint,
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
     set status = 'cancelled',
         updated_at = p_updated_at,
         cancelled_at = p_cancelled_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status in ('waiting', 'accepted')
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_cancellable',
      'rideId', p_ride_id
    );
  end if;

  update internal.ride_search_state
     set status = 'cancelled',
         updated_at = p_updated_at,
         next_expansion_at = null
   where ride_id = p_ride_id;

  update internal.driver_offers
     set status = 'withdrawn',
         updated_at = p_updated_at,
         withdrawn_at = p_cancelled_at
   where ride_id = p_ride_id
     and status = 'pending';

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.cancelled',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'cancelledBy', p_cancelled_by,
      'cancelledAt', p_cancelled_at
    ),
    'ride.cancelled:' || p_ride_id || ':' || p_cancelled_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'cancelled'
  );
end;
$$;

create or replace function api.complete_active_ride(
  p_ride_id text,
  p_driver_id text,
  p_updated_at bigint,
  p_completed_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride_id text;
begin
  update public.rides
     set status = 'completed',
         updated_at = p_updated_at,
         completed_at = p_completed_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and driver_id = p_driver_id
     and status in ('accepted', 'picked_up', 'in_progress')
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_completable',
      'rideId', p_ride_id
    );
  end if;

  update internal.ride_search_state
     set status = 'completed',
         updated_at = p_updated_at,
         next_expansion_at = null
   where ride_id = p_ride_id;

  update internal.driver_offers
     set status = 'withdrawn',
         updated_at = p_updated_at,
         withdrawn_at = p_completed_at
   where ride_id = p_ride_id
     and status = 'pending';

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.completed',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'completedAt', p_completed_at
    ),
    'ride.completed:' || p_ride_id || ':' || p_completed_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'completed'
  );
end;
$$;

create or replace function api.update_active_ride_progress(
  p_ride_id text,
  p_driver_id text,
  p_status text,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride_id text;
begin
  if p_status not in ('picked_up', 'in_progress') then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'invalid_status',
      'rideId', p_ride_id,
      'status', p_status
    );
  end if;

  update public.rides
     set status = p_status,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and driver_id = p_driver_id
     and status in ('accepted', 'picked_up', 'in_progress')
  returning id into v_ride_id;

  if v_ride_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_progressable',
      'rideId', p_ride_id
    );
  end if;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.status_changed',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'status', p_status,
      'updatedAt', p_updated_at
    ),
    'ride.status_changed:' || p_ride_id || ':' || p_status || ':' || p_updated_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', p_status
  );
end;
$$;
