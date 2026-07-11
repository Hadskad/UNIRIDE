create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists api;
create schema if not exists internal;

revoke all on schema api from anon, authenticated;
revoke all on schema internal from anon, authenticated;

grant usage on schema api to service_role;
grant usage on schema internal to service_role;
grant usage on schema extensions to service_role;
grant execute on function extensions.gen_random_uuid() to service_role;

revoke all on all tables in schema internal from anon, authenticated;
grant select, insert, update, delete on all tables in schema internal to service_role;

alter default privileges in schema internal revoke all on tables from anon, authenticated;
alter default privileges in schema internal grant select, insert, update, delete on tables to service_role;

revoke all on all functions in schema api from public;
revoke all on all functions in schema api from anon, authenticated;
grant execute on all functions in schema api to service_role;

alter default privileges in schema api revoke execute on functions from public;
alter default privileges in schema api revoke execute on functions from anon, authenticated;
alter default privileges in schema api grant execute on functions to service_role;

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

create index if not exists driver_locations_available_updated_idx
  on public.driver_locations(available, updated_at desc);

create table if not exists internal.driver_offers (
  id uuid primary key default extensions.gen_random_uuid(),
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

create index if not exists driver_offers_driver_status_created_idx
  on internal.driver_offers(driver_id, status, created_at desc);

create index if not exists driver_offers_ride_status_created_idx
  on internal.driver_offers(ride_id, status, created_at desc);

create unique index if not exists driver_offers_active_unique_idx
  on internal.driver_offers(ride_id, driver_id)
  where status = 'pending';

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

create index if not exists ride_search_state_status_next_expansion_idx
  on internal.ride_search_state(status, next_expansion_at);

create index if not exists ride_search_state_status_updated_idx
  on internal.ride_search_state(status, updated_at desc);

create table if not exists internal.outbox_events (
  id uuid primary key default extensions.gen_random_uuid(),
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

create index if not exists outbox_events_status_available_created_idx
  on internal.outbox_events(status, available_at, created_at);

create index if not exists outbox_events_aggregate_idx
  on internal.outbox_events(aggregate_type, aggregate_id, created_at desc);

create unique index if not exists outbox_events_dedupe_key_unique_idx
  on internal.outbox_events(dedupe_key)
  where dedupe_key is not null;

grant select, insert, update, delete on all tables in schema internal to service_role;

create or replace function internal.compute_search_window(
  p_created_at bigint,
  p_now bigint,
  p_step_meters integer,
  p_max_meters integer,
  p_step_interval_ms integer
) returns table (
  current_step integer,
  max_step integer,
  current_radius_meters double precision,
  max_radius_meters double precision,
  next_expansion_at bigint
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_elapsed bigint;
begin
  if p_step_meters is null or p_step_meters <= 0 then
    raise exception 'p_step_meters must be > 0';
  end if;
  if p_max_meters is null or p_max_meters <= 0 then
    raise exception 'p_max_meters must be > 0';
  end if;
  if p_step_interval_ms is null or p_step_interval_ms <= 0 then
    raise exception 'p_step_interval_ms must be > 0';
  end if;
  if p_created_at is null or p_now is null then
    raise exception 'p_created_at and p_now are required';
  end if;

  v_elapsed := greatest(p_now - p_created_at, 0::bigint);
  max_step := greatest(
    1,
    pg_catalog.ceil(p_max_meters::numeric / p_step_meters::numeric)::integer
  );
  current_step := least(
    max_step,
    greatest(
      1,
      pg_catalog.floor(v_elapsed::numeric / p_step_interval_ms::numeric)::integer + 1
    )
  );
  max_radius_meters := p_max_meters::double precision;
  current_radius_meters := least(
    (current_step * p_step_meters)::double precision,
    p_max_meters::double precision
  );

  if current_step < max_step then
    next_expansion_at := p_created_at + (current_step::bigint * p_step_interval_ms::bigint);
  else
    next_expansion_at := null;
  end if;

  return next;
end;
$$;

create or replace function internal.enqueue_outbox_event(
  p_aggregate_type text,
  p_aggregate_id text,
  p_event_type text,
  p_payload_json jsonb,
  p_dedupe_key text,
  p_available_at bigint,
  p_created_at bigint
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  begin
    insert into internal.outbox_events (
      aggregate_type,
      aggregate_id,
      event_type,
      payload_json,
      dedupe_key,
      status,
      attempt_count,
      available_at,
      created_at
    ) values (
      p_aggregate_type,
      p_aggregate_id,
      p_event_type,
      p_payload_json,
      p_dedupe_key,
      'pending',
      0,
      p_available_at,
      p_created_at
    )
    returning id into v_event_id;
  exception
    when unique_violation then
      if p_dedupe_key is not null then
        select e.id
          into v_event_id
          from internal.outbox_events as e
         where e.dedupe_key = p_dedupe_key
         order by e.created_at desc
         limit 1;
      else
        raise;
      end if;
  end;

  return v_event_id;
end;
$$;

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
  p_created_at bigint,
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
  v_existing_active_id text;
  v_search record;
begin
  if p_student_id is not null then
    select r.id
      into v_existing_active_id
      from public.rides as r
     where r.student_id = p_student_id
       and r.status in ('waiting', 'accepted', 'picked_up', 'in_progress')
     order by r.updated_at desc, r.created_at desc
     limit 1;

    if v_existing_active_id is not null then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'active_ride_exists',
        'rideId', v_existing_active_id
      );
    end if;
  end if;

  if exists(select 1 from public.rides where id = p_ride_id) then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'duplicate_ride_id',
      'rideId', p_ride_id
    );
  end if;

  insert into public.rides (
    id,
    pickup_id,
    pickup_name,
    pickup_lat,
    pickup_lng,
    destination_id,
    dest_lat,
    dest_lng,
    destination_name,
    status,
    student_id,
    student_name,
    student_phone,
    scheduled_time_label,
    driver_id,
    driver_name,
    driver_phone,
    vehicle_info,
    created_at,
    updated_at
  ) values (
    p_ride_id,
    p_pickup_id,
    p_pickup_name,
    p_pickup_lat,
    p_pickup_lng,
    p_destination_id,
    p_dest_lat,
    p_dest_lng,
    p_destination_name,
    'waiting',
    p_student_id,
    p_student_name,
    p_student_phone,
    p_scheduled_time_label,
    null,
    null,
    null,
    null,
    p_created_at,
    p_updated_at
  );

  select *
    into v_search
    from internal.compute_search_window(
      p_created_at,
      p_created_at,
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
    p_created_at,
    p_updated_at
  );

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.requested',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'studentId', p_student_id,
      'pickupLat', p_pickup_lat,
      'pickupLng', p_pickup_lng,
      'pickupName', p_pickup_name,
      'destinationName', p_destination_name,
      'destLat', p_dest_lat,
      'destLng', p_dest_lng,
      'scheduledTimeLabel', p_scheduled_time_label,
      'createdAt', p_created_at,
      'matching', pg_catalog.jsonb_build_object(
        'stepMeters', p_step_meters,
        'maxMeters', p_max_meters,
        'stepIntervalMs', p_step_interval_ms
      )
    ),
    'ride.requested:' || p_ride_id,
    p_created_at,
    p_created_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'waiting'
  );
exception
  when unique_violation then
    if exists(select 1 from public.rides where id = p_ride_id) then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'duplicate_ride_id',
        'rideId', p_ride_id
      );
    end if;

    if p_student_id is not null then
      select r.id
        into v_existing_active_id
        from public.rides as r
       where r.student_id = p_student_id
         and r.status in ('waiting', 'accepted', 'picked_up', 'in_progress')
       order by r.updated_at desc, r.created_at desc
       limit 1;

      if v_existing_active_id is not null then
        return pg_catalog.jsonb_build_object(
          'ok', false,
          'reason', 'active_ride_exists',
          'rideId', v_existing_active_id
        );
      end if;
    end if;

    raise;
end;
$$;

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
         updated_at = p_updated_at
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
         updated_at = p_updated_at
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
         cancelled_at = p_cancelled_at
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
         completed_at = p_completed_at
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
         updated_at = p_updated_at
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

create or replace function api.claim_outbox_batch(
  p_worker_id text,
  p_now bigint,
  p_limit integer
) returns setof internal.outbox_events
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_limit is null or p_limit <= 0 then
    return;
  end if;

  return query
  with candidates as (
    select e.id
      from internal.outbox_events as e
     where e.status in ('pending', 'failed')
       and e.available_at <= p_now
     order by e.created_at asc
     limit p_limit
     for update skip locked
  ),
  claimed as (
    update internal.outbox_events as e
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           attempt_count = e.attempt_count + 1,
           last_error = null
      from candidates as c
     where e.id = c.id
    returning e.*
  )
  select *
    from claimed
   order by created_at asc;
end;
$$;

create or replace function api.complete_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_processed_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  update internal.outbox_events
     set status = 'processed',
         processed_at = p_processed_at,
         locked_at = null,
         locked_by = null
   where id = p_event_id
     and locked_by = p_worker_id
  returning id into v_event_id;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_claimed_by_worker',
      'eventId', p_event_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'eventId', p_event_id
  );
end;
$$;

create or replace function api.fail_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_available_at bigint,
  p_last_error text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  update internal.outbox_events
     set status = 'failed',
         available_at = p_available_at,
         last_error = p_last_error,
         locked_at = null,
         locked_by = null,
         processed_at = null
   where id = p_event_id
     and locked_by = p_worker_id
  returning id into v_event_id;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_claimed_by_worker',
      'eventId', p_event_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'eventId', p_event_id
  );
end;
$$;

revoke all on all functions in schema api from public;
revoke all on all functions in schema api from anon, authenticated;
grant execute on all functions in schema api to service_role;
