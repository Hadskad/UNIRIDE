alter table public.rides
  add column if not exists pickup_geog extensions.geography(Point, 4326);

do $$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'rides_pickup_lat_range_chk'
       and conrelid = 'public.rides'::regclass
  ) then
    alter table public.rides
      add constraint rides_pickup_lat_range_chk
      check (pickup_lat >= '-90'::double precision and pickup_lat <= '90'::double precision)
      not valid;
  end if;

  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conname = 'rides_pickup_lng_range_chk'
       and conrelid = 'public.rides'::regclass
  ) then
    alter table public.rides
      add constraint rides_pickup_lng_range_chk
      check (pickup_lng >= '-180'::double precision and pickup_lng <= '180'::double precision)
      not valid;
  end if;
end;
$$;

alter table public.rides
  validate constraint rides_pickup_lat_range_chk;

alter table public.rides
  validate constraint rides_pickup_lng_range_chk;

create or replace function internal.set_ride_pickup_geog()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.pickup_geog :=
    extensions.ST_SetSRID(extensions.ST_MakePoint(new.pickup_lng, new.pickup_lat), 4326)::extensions.geography;
  return new;
end;
$$;

update public.rides
   set pickup_geog =
     extensions.ST_SetSRID(extensions.ST_MakePoint(pickup_lng, pickup_lat), 4326)::extensions.geography
 where pickup_geog is null;

drop trigger if exists set_ride_pickup_geog on public.rides;

create trigger set_ride_pickup_geog
before insert or update of pickup_lat, pickup_lng
on public.rides
for each row
execute function internal.set_ride_pickup_geog();

create index if not exists rides_waiting_pickup_geog_gix
  on public.rides
  using gist (pickup_geog)
  where status = 'waiting';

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
    pickup_geog,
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
    extensions.ST_SetSRID(extensions.ST_MakePoint(p_pickup_lng, p_pickup_lat), 4326)::extensions.geography,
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

grant execute on function api.create_ride_request(
  text,
  text,
  text,
  double precision,
  double precision,
  text,
  double precision,
  double precision,
  text,
  text,
  text,
  text,
  text,
  bigint,
  bigint,
  integer,
  integer,
  integer
) to service_role;
