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
  if v_ride_type = 'shared' then
    if p_pickup_id is null or p_destination_id is null or v_seat_count > v_seat_capacity then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_shared_request', 'rideId', p_ride_id);
    end if;

    -- Reject obvious conflicts before waiting behind a hot route lock.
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
        return pg_catalog.jsonb_build_object('ok', false, 'reason', 'active_ride_exists', 'rideId', v_existing_active_id);
      end if;
    end if;

    if exists(select 1 from public.rides where id = p_ride_id) then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'duplicate_ride_id', 'rideId', p_ride_id);
    end if;

    perform pg_catalog.set_config('lock_timeout', '5s', true);
    perform pg_catalog.pg_advisory_xact_lock(
      internal.shared_route_lock_key(p_pickup_id, p_destination_id)
    );
  end if;

  v_existing_active_id := null;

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
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'active_ride_exists', 'rideId', v_existing_active_id);
    end if;
  end if;

  if exists(select 1 from public.rides where id = p_ride_id) then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'duplicate_ride_id', 'rideId', p_ride_id);
  end if;

  if v_ride_type = 'shared' then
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
     for update;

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
        pg_catalog.jsonb_build_object('rideId', v_group.id, 'studentId', null, 'pickupLat', p_pickup_lat, 'pickupLng', p_pickup_lng, 'pickupName', p_pickup_name, 'destinationName', p_destination_name, 'destLat', p_dest_lat, 'destLng', p_dest_lng, 'scheduledTimeLabel', p_scheduled_time_label, 'createdAt', p_created_at),
        'ride.requested:' || v_group.id, p_updated_at, p_updated_at
      );

      return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'waiting');
    end if;

    perform internal.enqueue_outbox_event(
      'ride', v_group.id, 'ride.status_changed',
      pg_catalog.jsonb_build_object('rideId', v_group.id, 'status', 'waiting_for_match', 'updatedAt', p_updated_at),
      'ride.shared_matching:' || v_group.id || ':' || p_updated_at::text,
      p_updated_at, p_updated_at
    );

    return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'waiting_for_match');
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
    pg_catalog.jsonb_build_object('rideId', p_ride_id, 'studentId', p_student_id, 'pickupLat', p_pickup_lat, 'pickupLng', p_pickup_lng, 'pickupName', p_pickup_name, 'destinationName', p_destination_name, 'destLat', p_dest_lat, 'destLng', p_dest_lng, 'scheduledTimeLabel', p_scheduled_time_label, 'createdAt', p_created_at),
    'ride.requested:' || p_ride_id, p_created_at, p_created_at
  );

  return pg_catalog.jsonb_build_object('ok', true, 'rideId', p_ride_id, 'status', 'waiting');
exception
  when lock_not_available then
    if v_ride_type = 'shared' then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'shared_route_busy',
        'rideId', p_ride_id
      );
    end if;
    raise;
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
