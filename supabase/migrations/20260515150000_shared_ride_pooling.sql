alter table public.rides
  add column if not exists ride_type text not null default 'private',
  add column if not exists seat_count integer not null default 1,
  add column if not exists seat_capacity integer not null default 1,
  add column if not exists passenger_count integer not null default 1;

alter table public.rides
  drop constraint if exists rides_status_check;

alter table public.rides
  add constraint rides_status_check
  check (
    status in (
      'waiting_for_match',
      'waiting',
      'accepted',
      'picked_up',
      'in_progress',
      'completed',
      'cancelled'
    )
  );

create table if not exists public.ride_passengers (
  id uuid primary key default extensions.gen_random_uuid(),
  ride_id text not null references public.rides(id) on delete cascade,
  student_id text,
  student_name text,
  student_phone text,
  seat_count integer not null check (seat_count > 0),
  status text not null check (status in ('active', 'cancelled', 'switched_private', 'completed')),
  created_at bigint not null,
  updated_at bigint not null
);

alter table internal.driver_offers
  add column if not exists ride_type text not null default 'private',
  add column if not exists seat_count integer not null default 1,
  add column if not exists passenger_count integer not null default 1,
  add column if not exists seat_capacity integer not null default 1;

create index if not exists rides_shared_match_idx
  on public.rides(pickup_id, destination_id, status, created_at)
  where ride_type = 'shared' and status = 'waiting_for_match';

create index if not exists ride_passengers_ride_status_idx
  on public.ride_passengers(ride_id, status);

create index if not exists ride_passengers_student_status_idx
  on public.ride_passengers(student_id, status, updated_at desc)
  where student_id is not null;

create unique index if not exists ride_passengers_active_student_unique_idx
  on public.ride_passengers(student_id)
  where student_id is not null and status = 'active';

drop index if exists rides_active_student_unique_idx;
create unique index if not exists rides_active_student_unique_idx
  on public.rides(student_id)
  where student_id is not null
    and status in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress');

create or replace function public.authorize_uniride_realtime_read(
  p_topic text
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with caller as (
    select
      auth.jwt() ->> 'sub' as uid,
      auth.jwt() ->> 'app_role' as app_role,
      public.uniride_driver_offers_topic_uid(p_topic) as driver_topic_uid,
      public.uniride_ride_state_topic_ride_id(p_topic) as ride_topic_ride_id
  )
  select case
    when caller.uid is null then false
    when caller.driver_topic_uid is not null then
      caller.app_role = 'rider' and caller.driver_topic_uid = caller.uid
    when caller.ride_topic_ride_id is not null then
      exists (
        select 1
          from public.rides as rides
         where rides.id = caller.ride_topic_ride_id
           and (
             rides.student_id = caller.uid
             or rides.driver_id = caller.uid
             or exists (
               select 1
                 from public.ride_passengers as passengers
                where passengers.ride_id = rides.id
                  and passengers.student_id = caller.uid
                  and passengers.status = 'active'
             )
           )
      )
    else false
  end
  from caller;
$$;

create or replace function api.list_ride_passengers(
  p_ride_id text
) returns setof public.ride_passengers
language sql
security invoker
set search_path = ''
as $$
  select *
    from public.ride_passengers
   where ride_id = p_ride_id
   order by created_at asc;
$$;

create or replace function api.cancel_shared_seat(
  p_ride_id text,
  p_student_id text,
  p_updated_at bigint,
  p_cancelled_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_passenger public.ride_passengers%rowtype;
  v_seats integer;
  v_passengers integer;
begin
  perform 1
    from public.rides
   where id = p_ride_id
     and ride_type = 'shared'
     and status = 'waiting_for_match'
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_waiting_for_match', 'rideId', p_ride_id);
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and student_id = p_student_id
     and status = 'active'
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'passenger_not_found', 'rideId', p_ride_id);
  end if;

  update public.ride_passengers
     set status = 'cancelled',
         updated_at = p_updated_at
   where id = v_passenger.id;

  select coalesce(sum(seat_count), 0), count(*)
    into v_seats, v_passengers
    from public.ride_passengers
   where ride_id = p_ride_id
     and status = 'active';

  if v_passengers = 0 then
    update public.rides
       set status = 'cancelled',
           cancelled_at = p_cancelled_at,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;
  else
    update public.rides
       set seat_count = v_seats,
           passenger_count = v_passengers,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;

    perform internal.enqueue_outbox_event(
      'ride',
      p_ride_id,
      'ride.status_changed',
      jsonb_build_object('rideId', p_ride_id, 'status', 'waiting_for_match', 'updatedAt', p_updated_at),
      'ride.shared_cancel_seat:' || p_ride_id || ':' || p_student_id || ':' || p_updated_at::text,
      p_updated_at,
      p_updated_at
    );
  end if;

  return jsonb_build_object('ok', true, 'rideId', p_ride_id);
end;
$$;

grant select, insert, update on public.ride_passengers to service_role;
revoke all on public.ride_passengers from anon, authenticated;
grant execute on function api.list_ride_passengers(text) to service_role;
grant execute on function api.cancel_shared_seat(text, text, bigint, bigint) to service_role;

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
  p_step_interval_ms integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing_active_id text;
  v_ride public.rides%rowtype;
  v_group public.rides%rowtype;
  v_search record;
  v_total_seats integer;
  v_passenger_count integer;
  v_ride_type text := case when p_ride_type = 'shared' then 'shared' else 'private' end;
  v_seat_count integer := greatest(1, coalesce(p_seat_count, 1));
  v_seat_capacity integer := greatest(1, coalesce(p_seat_capacity, 1));
begin
  if p_student_id is not null then
    select r.id
      into v_existing_active_id
      from public.rides as r
     where r.student_id = p_student_id
       and r.status in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress')
     order by r.updated_at desc, r.created_at desc
     limit 1;

    if v_existing_active_id is null then
      select r.id
        into v_existing_active_id
        from public.ride_passengers as rp
        join public.rides as r on r.id = rp.ride_id
       where rp.student_id = p_student_id
         and rp.status = 'active'
         and r.status in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress')
       order by r.updated_at desc, r.created_at desc
       limit 1;
    end if;

    if v_existing_active_id is not null then
      return jsonb_build_object('ok', false, 'reason', 'active_ride_exists', 'rideId', v_existing_active_id);
    end if;
  end if;

  if exists(select 1 from public.rides where id = p_ride_id) then
    return jsonb_build_object('ok', false, 'reason', 'duplicate_ride_id', 'rideId', p_ride_id);
  end if;

  if v_ride_type = 'shared' then
    if p_pickup_id is null or p_destination_id is null or v_seat_count > v_seat_capacity then
      return jsonb_build_object('ok', false, 'reason', 'invalid_shared_request', 'rideId', p_ride_id);
    end if;

    select *
      into v_group
      from public.rides
     where ride_type = 'shared'
       and status = 'waiting_for_match'
       and pickup_id = p_pickup_id
       and destination_id = p_destination_id
       and seat_capacity - seat_count >= v_seat_count
     order by created_at asc, updated_at asc
     limit 1
     for update skip locked;

    if not found then
      insert into public.rides (
        id, pickup_id, pickup_name, pickup_lat, pickup_lng, pickup_geog,
        destination_id, dest_lat, dest_lng, destination_name, status,
        ride_type, seat_count, seat_capacity, passenger_count,
        student_id, student_name, student_phone, scheduled_time_label,
        created_at, updated_at
      ) values (
        p_ride_id, p_pickup_id, p_pickup_name, p_pickup_lat, p_pickup_lng,
        ('SRID=4326;POINT(' || p_pickup_lng::text || ' ' || p_pickup_lat::text || ')')::extensions.geography,
        p_destination_id, p_dest_lat, p_dest_lng, p_destination_name, 'waiting_for_match',
        'shared', 0, v_seat_capacity, 0,
        null, null, null, p_scheduled_time_label,
        p_created_at, p_updated_at
      )
      returning * into v_group;
    end if;

    insert into public.ride_passengers (
      ride_id, student_id, student_name, student_phone, seat_count, status, created_at, updated_at
    ) values (
      v_group.id, p_student_id, p_student_name, p_student_phone, v_seat_count, 'active', p_created_at, p_updated_at
    );

    select coalesce(sum(seat_count), 0), count(*)
      into v_total_seats, v_passenger_count
      from public.ride_passengers
     where ride_id = v_group.id
       and status = 'active';

    update public.rides
       set seat_count = v_total_seats,
           passenger_count = v_passenger_count,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = v_group.id;

    if v_total_seats >= v_group.seat_capacity then
      update public.rides
         set status = 'waiting',
             updated_at = p_updated_at,
             ride_state_version = ride_state_version + 1
       where id = v_group.id;

      select *
        into v_search
        from internal.compute_search_window(p_created_at, p_updated_at, p_step_meters, p_max_meters, p_step_interval_ms);

      insert into internal.ride_search_state (
        ride_id, status, current_step, max_step, current_radius_meters,
        max_radius_meters, notified_drivers_count, next_expansion_at,
        created_at, updated_at
      ) values (
        v_group.id, 'searching', v_search.current_step, v_search.max_step,
        v_search.current_radius_meters, v_search.max_radius_meters, 0,
        v_search.next_expansion_at, p_created_at, p_updated_at
      );

      perform internal.enqueue_outbox_event(
        'ride', v_group.id, 'ride.requested',
        jsonb_build_object('rideId', v_group.id, 'studentId', null, 'pickupLat', p_pickup_lat, 'pickupLng', p_pickup_lng, 'pickupName', p_pickup_name, 'destinationName', p_destination_name, 'destLat', p_dest_lat, 'destLng', p_dest_lng, 'scheduledTimeLabel', p_scheduled_time_label, 'createdAt', p_created_at),
        'ride.requested:' || v_group.id, p_updated_at, p_updated_at
      );

      return jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'waiting');
    end if;

    perform internal.enqueue_outbox_event(
      'ride', v_group.id, 'ride.status_changed',
      jsonb_build_object('rideId', v_group.id, 'status', 'waiting_for_match', 'updatedAt', p_updated_at),
      'ride.shared_matching:' || v_group.id || ':' || p_updated_at::text,
      p_updated_at, p_updated_at
    );

    return jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'waiting_for_match');
  end if;

  insert into public.rides (
    id, pickup_id, pickup_name, pickup_lat, pickup_lng, pickup_geog,
    destination_id, dest_lat, dest_lng, destination_name, status,
    ride_type, seat_count, seat_capacity, passenger_count,
    student_id, student_name, student_phone, scheduled_time_label,
    created_at, updated_at
  ) values (
    p_ride_id, p_pickup_id, p_pickup_name, p_pickup_lat, p_pickup_lng,
    ('SRID=4326;POINT(' || p_pickup_lng::text || ' ' || p_pickup_lat::text || ')')::extensions.geography,
    p_destination_id, p_dest_lat, p_dest_lng, p_destination_name, 'waiting',
    'private', 1, 1, 1,
    p_student_id, p_student_name, p_student_phone, p_scheduled_time_label,
    p_created_at, p_updated_at
  );

  select *
    into v_search
    from internal.compute_search_window(p_created_at, p_created_at, p_step_meters, p_max_meters, p_step_interval_ms);

  insert into internal.ride_search_state (
    ride_id, status, current_step, max_step, current_radius_meters,
    max_radius_meters, notified_drivers_count, next_expansion_at,
    created_at, updated_at
  ) values (
    p_ride_id, 'searching', v_search.current_step, v_search.max_step,
    v_search.current_radius_meters, v_search.max_radius_meters, 0,
    v_search.next_expansion_at, p_created_at, p_updated_at
  );

  perform internal.enqueue_outbox_event(
    'ride', p_ride_id, 'ride.requested',
    jsonb_build_object('rideId', p_ride_id, 'studentId', p_student_id, 'pickupLat', p_pickup_lat, 'pickupLng', p_pickup_lng, 'pickupName', p_pickup_name, 'destinationName', p_destination_name, 'destLat', p_dest_lat, 'destLng', p_dest_lng, 'scheduledTimeLabel', p_scheduled_time_label, 'createdAt', p_created_at),
    'ride.requested:' || p_ride_id, p_created_at, p_created_at
  );

  return jsonb_build_object('ok', true, 'rideId', p_ride_id, 'status', 'waiting');
end;
$$;

revoke all on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer
) from public, anon, authenticated;

grant execute on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer
) to service_role;

create or replace function api.switch_shared_seat_to_private(
  p_ride_id text,
  p_private_ride_id text,
  p_student_id text,
  p_updated_at bigint,
  p_cancelled_at bigint,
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
  v_passenger public.ride_passengers%rowtype;
  v_search record;
  v_seats integer;
  v_passengers integer;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
     and ride_type = 'shared'
     and status = 'waiting_for_match'
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_waiting_for_match', 'rideId', p_ride_id);
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and student_id = p_student_id
     and status = 'active'
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'passenger_not_found', 'rideId', p_ride_id);
  end if;

  update public.ride_passengers
     set status = 'switched_private',
         updated_at = p_updated_at
   where id = v_passenger.id;

  select coalesce(sum(seat_count), 0), count(*)
    into v_seats, v_passengers
    from public.ride_passengers
   where ride_id = p_ride_id
     and status = 'active';

  if v_passengers = 0 then
    update public.rides
       set status = 'cancelled',
           cancelled_at = p_cancelled_at,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;
  else
    update public.rides
       set seat_count = v_seats,
           passenger_count = v_passengers,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;
  end if;

  insert into public.rides (
    id, pickup_id, pickup_name, pickup_lat, pickup_lng, pickup_geog,
    destination_id, dest_lat, dest_lng, destination_name, status,
    ride_type, seat_count, seat_capacity, passenger_count,
    student_id, student_name, student_phone, scheduled_time_label,
    created_at, updated_at
  ) values (
    p_private_ride_id, v_ride.pickup_id, v_ride.pickup_name, v_ride.pickup_lat, v_ride.pickup_lng,
    ('SRID=4326;POINT(' || v_ride.pickup_lng::text || ' ' || v_ride.pickup_lat::text || ')')::extensions.geography,
    v_ride.destination_id, v_ride.dest_lat, v_ride.dest_lng, v_ride.destination_name, 'waiting',
    'private', v_passenger.seat_count, v_passenger.seat_count, 1,
    p_student_id, v_passenger.student_name, v_passenger.student_phone, v_ride.scheduled_time_label,
    p_updated_at, p_updated_at
  );

  select *
    into v_search
    from internal.compute_search_window(p_updated_at, p_updated_at, p_step_meters, p_max_meters, p_step_interval_ms);

  insert into internal.ride_search_state (
    ride_id, status, current_step, max_step, current_radius_meters,
    max_radius_meters, notified_drivers_count, next_expansion_at,
    created_at, updated_at
  ) values (
    p_private_ride_id, 'searching', v_search.current_step, v_search.max_step,
    v_search.current_radius_meters, v_search.max_radius_meters, 0,
    v_search.next_expansion_at, p_updated_at, p_updated_at
  );

  perform internal.enqueue_outbox_event(
    'ride', p_private_ride_id, 'ride.requested',
    jsonb_build_object('rideId', p_private_ride_id, 'studentId', p_student_id, 'pickupLat', v_ride.pickup_lat, 'pickupLng', v_ride.pickup_lng, 'pickupName', v_ride.pickup_name, 'destinationName', v_ride.destination_name, 'destLat', v_ride.dest_lat, 'destLng', v_ride.dest_lng, 'scheduledTimeLabel', v_ride.scheduled_time_label, 'createdAt', p_updated_at),
    'ride.requested:' || p_private_ride_id, p_updated_at, p_updated_at
  );

  return jsonb_build_object('ok', true, 'rideId', p_ride_id, 'privateRideId', p_private_ride_id, 'status', 'waiting');
end;
$$;

grant execute on function api.switch_shared_seat_to_private(
  text, text, text, bigint, bigint, integer, integer, integer
) to service_role;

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

  update public.ride_passengers
     set status = 'cancelled',
         updated_at = p_updated_at
   where ride_id = p_ride_id
     and status = 'active';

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

grant execute on function api.cancel_waiting_or_accepted_ride(
  text, text, bigint, bigint
) to service_role;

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

  update public.ride_passengers
     set status = 'completed',
         updated_at = p_updated_at
   where ride_id = p_ride_id
     and status = 'active';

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

grant execute on function api.complete_active_ride(
  text, text, bigint, bigint
) to service_role;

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

  if p_status = 'completed' or p_status = 'cancelled' then
    update public.ride_passengers
       set status = p_status,
           updated_at = p_updated_at
     where ride_id = p_ride_id
       and status = 'active';
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', p_status
  );
end;
$$;

grant execute on function api.legacy_update_ride_status(
  text, text, bigint, bigint, bigint
) to service_role;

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
    'rideType', coalesce(v_ride.ride_type, 'private'),
    'seatCount', coalesce(v_ride.seat_count, 1),
    'seatCapacity', coalesce(v_ride.seat_capacity, 1),
    'passengerCount', coalesce(v_ride.passenger_count, 1),
    'matchingStatus', case when v_ride.status = 'waiting_for_match' then 'waiting_for_match' else null end,
    'studentName', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_name else null end,
    'studentPhone', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_phone else null end,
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

grant execute on function api.apply_search_dispatch(
  text, text, integer, double precision, bigint, bigint, bigint, integer, bigint, jsonb
) to service_role;
