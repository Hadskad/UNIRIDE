insert into public.app_config (key, value_text, value_int, updated_at) values
  ('shared_ride_seat_capacity', null, 6, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_enabled', null, 1, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_timezone', 'Africa/Lagos', null, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_utc_offset_minutes', null, 60, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_start_minutes', null, 360, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_end_minutes', null, 1080, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_interval_minutes', null, 20, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_booking_days_ahead', null, 1, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_dispatch_lead_minutes', null, 60, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_booking_cutoff_buffer_minutes', null, 5, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_latest_arrival_window_minutes', null, 40, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_max_drivers_per_departure', null, 10, (extract(epoch from now()) * 1000)::bigint),
  ('shared_scheduled_alternative_limit', null, 3, (extract(epoch from now()) * 1000)::bigint)
on conflict (key) do nothing;

create or replace function internal.app_config_int(
  p_key text,
  p_fallback integer,
  p_min integer,
  p_max integer
) returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select candidate.value::integer
      from (
        select coalesce(
          config.value_int::numeric,
          case
            when coalesce(config.value_text, '') ~ '^-?\d+$'
            then config.value_text::numeric
            else null
          end
        ) as value
        from public.app_config as config
        where config.key = p_key
        limit 1
      ) as candidate
      where candidate.value between p_min and p_max
    ),
    p_fallback
  );
$$;
revoke all on function internal.app_config_int(text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function internal.app_config_int(text, integer, integer, integer)
  to service_role;

create or replace function internal.app_config_bool(
  p_key text,
  p_fallback boolean
) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select case
        when value_int is not null then value_int <> 0
        when pg_catalog.lower(pg_catalog.btrim(coalesce(value_text, ''))) in ('true', '1', 'yes', 'on') then true
        when pg_catalog.lower(pg_catalog.btrim(coalesce(value_text, ''))) in ('false', '0', 'no', 'off') then false
        else null
      end
      from public.app_config
      where key = p_key
      limit 1
    ),
    p_fallback
  );
$$;

revoke all on function internal.app_config_bool(text, boolean)
  from public, anon, authenticated;
grant execute on function internal.app_config_bool(text, boolean)
  to service_role;

create or replace function internal.shared_scheduled_batch_alternatives(
  p_pickup_id text,
  p_destination_id text,
  p_scheduled_date text,
  p_scheduled_departure_at bigint,
  p_requested_seats integer,
  p_batch_capacity integer,
  p_seat_capacity integer,
  p_max_groups_per_departure integer,
  p_dispatch_lead_minutes integer,
  p_limit integer default 3
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_offsets integer[] := array[
    1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6,
    7, -7, 8, -8, 9, -9, 10, -10, 11, -11, 12, -12,
    13, -13, 14, -14, 15, -15, 16, -16, 17, -17, 18, -18,
    19, -19, 20, -20, 21, -21, 22, -22, 23, -23, 24, -24
  ];
  v_offset integer;
  v_departure bigint;
  v_dispatch bigint;
  v_available integer;
  v_booked integer;
  v_groups integer;
  v_utc_offset_minutes integer := internal.app_config_int('shared_scheduled_utc_offset_minutes', 60, -840, 840);
  v_start_minutes integer := internal.app_config_int('shared_scheduled_start_minutes', 360, 0, 1439);
  v_end_minutes integer := internal.app_config_int('shared_scheduled_end_minutes', 1080, 0, 1439);
  v_departure_minutes integer;
  v_local_departure timestamp without time zone;
  v_results jsonb := '[]'::jsonb;
begin
  foreach v_offset in array v_offsets loop
    exit when pg_catalog.jsonb_array_length(v_results) >= greatest(1, coalesce(internal.app_config_int('shared_scheduled_alternative_limit', null, 1, 24), p_limit, 3));
    v_departure := p_scheduled_departure_at + (v_offset * internal.app_config_int('shared_scheduled_interval_minutes', 20, 1, 240) * 60 * 1000);
    v_dispatch := v_departure - (greatest(1, coalesce(internal.app_config_int('shared_scheduled_dispatch_lead_minutes', null, 1, 1440), p_dispatch_lead_minutes, 60)) * 60 * 1000);

    if v_departure <= (extract(epoch from now()) * 1000)::bigint
       or v_dispatch - (internal.app_config_int('shared_scheduled_booking_cutoff_buffer_minutes', 5, 0, 1440) * 60 * 1000) <= (extract(epoch from now()) * 1000)::bigint then
      continue;
    end if;

    v_local_departure :=
      (pg_catalog.to_timestamp(v_departure / 1000.0) at time zone 'UTC')
      + pg_catalog.make_interval(mins => v_utc_offset_minutes);
    v_departure_minutes :=
      (extract(hour from v_local_departure)::integer * 60)
      + extract(minute from v_local_departure)::integer;
    if pg_catalog.to_char(v_local_departure, 'YYYY-MM-DD') <> p_scheduled_date
      or v_end_minutes < v_start_minutes
      or v_departure_minutes < v_start_minutes
      or v_departure_minutes > v_end_minutes
    then
      continue;
    end if;

    select coalesce(sum(passengers.seat_count), 0)::integer
      into v_booked
      from public.rides as rides
      join public.ride_passengers as passengers on passengers.ride_id = rides.id
     where rides.ride_type = 'shared'
       and rides.schedule_type = 'scheduled'
       and rides.pickup_id = p_pickup_id
       and rides.destination_id = p_destination_id
       and rides.scheduled_departure_at = v_departure
       and rides.status <> 'cancelled'
       and passengers.status = 'active';

    select active_group_count
      into v_groups
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = v_departure;

    select max(rides.seat_capacity - rides.seat_count)
      into v_available
      from public.rides as rides
     where rides.ride_type = 'shared'
       and rides.schedule_type = 'scheduled'
       and rides.pickup_id = p_pickup_id
       and rides.destination_id = p_destination_id
       and rides.scheduled_departure_at = v_departure
       and rides.status in ('accepted', 'waiting', 'scheduled_dispatching', 'waiting_for_match')
       and coalesce(rides.student_status_detail, '') <> 'grace_window'
       and rides.seat_capacity - rides.seat_count >= p_requested_seats;

    v_available := coalesce(
      v_available,
      case
        when coalesce(v_groups, 0) < greatest(1, coalesce(p_max_groups_per_departure, 1))
        then greatest(1, coalesce(p_seat_capacity, 1))
        else 0
      end
    );

    if v_available < p_requested_seats then
      continue;
    end if;

    v_results := v_results || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'scheduledDate', p_scheduled_date,
        'scheduledTimeLabel', pg_catalog.to_char(v_local_departure, 'FMHH12:MI AM'),
        'scheduledDepartureAt', v_departure,
        'latestArrivalAt', v_departure + (internal.app_config_int('shared_scheduled_latest_arrival_window_minutes', 40, 1, 1440) * 60 * 1000),
        'dispatchAt', v_dispatch,
        'batchCapacity', p_batch_capacity,
        'bookedSeats', coalesce(v_booked, 0),
        'availableSeats', v_available
      )
    );
  end loop;

  return v_results;
end;
$$;

revoke all on function internal.shared_scheduled_batch_alternatives(
  text, text, text, bigint, integer, integer, integer, integer, integer, integer
) from public, anon, authenticated;

grant execute on function internal.shared_scheduled_batch_alternatives(
  text, text, text, bigint, integer, integer, integer, integer, integer, integer
) to service_role;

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
  p_step_interval_ms integer,
  p_schedule_type text,
  p_scheduled_date text,
  p_scheduled_departure_at bigint,
  p_latest_arrival_at bigint,
  p_dispatch_at bigint,
  p_schedule_group_key text,
  p_scheduled_batch_capacity integer,
  p_scheduled_dispatch_lead_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing_active_id text;
  v_group public.rides%rowtype;
  v_search record;
  v_batch_seats integer;
  v_active_departure_groups integer;
  v_max_groups_per_departure integer;
  v_total_seats integer;
  v_passenger_count integer;
  v_group_created boolean := false;
  v_group_status text;
  v_ride_type text := case when p_ride_type = 'shared' then 'shared' else 'private' end;
  v_schedule_type text := case when p_schedule_type = 'scheduled' then 'scheduled' else 'on_demand' end;
  v_schedule_group_key text := p_schedule_group_key;
  v_seat_count integer := greatest(1, coalesce(p_seat_count, 1));
  v_seat_capacity integer;
  v_scheduled_dispatch_lead_minutes integer;
  v_scheduled_booking_cutoff_buffer_minutes integer;
  v_scheduled_latest_arrival_window_minutes integer;
  v_scheduled_batch_capacity integer;
  v_effective_dispatch_at bigint := p_dispatch_at;
  v_latest_arrival_at bigint := p_latest_arrival_at;
  v_request_time bigint := coalesce(
    p_created_at,
    (extract(epoch from now()) * 1000)::bigint
  );
  v_utc_offset_minutes integer;
  v_start_minutes integer;
  v_end_minutes integer;
  v_interval_minutes integer;
  v_booking_days_ahead integer;
  v_departure_minutes integer;
  v_local_departure timestamp without time zone;
  v_local_request timestamp without time zone;
begin
  v_seat_capacity := internal.app_config_int('shared_ride_seat_capacity', 5, 1, 20);
  v_scheduled_dispatch_lead_minutes := internal.app_config_int('shared_scheduled_dispatch_lead_minutes', 60, 1, 1440);
  v_scheduled_booking_cutoff_buffer_minutes := internal.app_config_int('shared_scheduled_booking_cutoff_buffer_minutes', 5, 0, 1440);
  v_scheduled_latest_arrival_window_minutes := internal.app_config_int('shared_scheduled_latest_arrival_window_minutes', 40, 1, 1440);
  v_max_groups_per_departure := internal.app_config_int('shared_scheduled_max_drivers_per_departure', 10, 1, 500);
  v_scheduled_batch_capacity := v_seat_capacity * v_max_groups_per_departure;
  v_utc_offset_minutes := internal.app_config_int('shared_scheduled_utc_offset_minutes', 60, -840, 840);
  v_start_minutes := internal.app_config_int('shared_scheduled_start_minutes', 360, 0, 1439);
  v_end_minutes := internal.app_config_int('shared_scheduled_end_minutes', 1080, 0, 1439);
  v_interval_minutes := internal.app_config_int('shared_scheduled_interval_minutes', 20, 1, 240);
  v_booking_days_ahead := internal.app_config_int('shared_scheduled_booking_days_ahead', 1, 0, 30);

  if v_schedule_type = 'scheduled' and v_ride_type <> 'shared' then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_scheduled_private_ride', 'rideId', p_ride_id);
  end if;

  if v_schedule_type = 'scheduled' then
    if not internal.app_config_bool('shared_scheduled_enabled', true) then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'scheduled_policy_disabled', 'rideId', p_ride_id);
    end if;

    if p_scheduled_date is null
      or p_scheduled_time_label is null
      or p_scheduled_departure_at is null
    then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_scheduled_request', 'rideId', p_ride_id);
    end if;

    v_effective_dispatch_at := p_scheduled_departure_at - (v_scheduled_dispatch_lead_minutes * 60 * 1000);
    v_latest_arrival_at := p_scheduled_departure_at + (v_scheduled_latest_arrival_window_minutes * 60 * 1000);
    v_schedule_group_key := coalesce(
      v_schedule_group_key,
      internal.build_schedule_group_key(p_pickup_id, p_destination_id, p_scheduled_date, p_scheduled_departure_at)
    );
    v_local_departure :=
      (pg_catalog.to_timestamp(p_scheduled_departure_at / 1000.0) at time zone 'UTC')
      + pg_catalog.make_interval(mins => v_utc_offset_minutes);
    v_local_request :=
      (pg_catalog.to_timestamp(v_request_time / 1000.0) at time zone 'UTC')
      + pg_catalog.make_interval(mins => v_utc_offset_minutes);
    v_departure_minutes :=
      (extract(hour from v_local_departure)::integer * 60)
      + extract(minute from v_local_departure)::integer;

    if v_schedule_group_key is null
      or p_scheduled_date <> pg_catalog.to_char(v_local_departure, 'YYYY-MM-DD')
      or p_scheduled_time_label <> pg_catalog.to_char(v_local_departure, 'FMHH12:MI AM')
      or v_end_minutes < v_start_minutes
      or v_departure_minutes < v_start_minutes
      or v_departure_minutes > v_end_minutes
      or pg_catalog.mod(v_departure_minutes - v_start_minutes, v_interval_minutes) <> 0
      or (v_local_departure::date - v_local_request::date) < 0
      or (v_local_departure::date - v_local_request::date) > v_booking_days_ahead
    then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_scheduled_policy', 'rideId', p_ride_id);
    end if;

    if v_effective_dispatch_at - (v_scheduled_booking_cutoff_buffer_minutes * 60 * 1000) <= v_request_time then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'scheduled_dispatch_window_closed', 'rideId', p_ride_id);
    end if;
  end if;
  if p_student_id is not null then
    update public.ride_passengers as rp
       set status = case r.status
             when 'completed' then 'completed'
             when 'cancelled' then 'cancelled'
             when 'missed' then 'missed'
             else rp.status
           end,
           updated_at = greatest(
             coalesce(rp.updated_at, v_request_time),
             coalesce(r.updated_at, v_request_time),
             v_request_time
           )
      from public.rides as r
     where rp.ride_id = r.id
       and rp.student_id = p_student_id
       and rp.status = 'active'
       and r.status in ('completed', 'cancelled', 'missed');

    select r.id
      into v_existing_active_id
      from public.rides as r
     where r.student_id = p_student_id
       and r.status in ('waiting_for_match', 'scheduled_confirmed', 'scheduled_dispatching', 'waiting', 'accepted', 'picked_up', 'in_progress')
     order by r.updated_at desc, r.created_at desc
     limit 1;

    if v_existing_active_id is null then
      select r.id
        into v_existing_active_id
        from public.ride_passengers as rp
        join public.rides as r on r.id = rp.ride_id
       where rp.student_id = p_student_id
         and rp.status = 'active'
         and r.status in ('waiting_for_match', 'scheduled_confirmed', 'scheduled_dispatching', 'waiting', 'accepted', 'picked_up', 'in_progress')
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
    if p_pickup_id is null or p_destination_id is null or v_seat_count > v_seat_capacity then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'invalid_shared_request',
        'rideId', p_ride_id,
        'seatCapacity', v_seat_capacity,
        'requestedSeats', v_seat_count
      );
    end if;

    perform pg_catalog.set_config('lock_timeout', '5s', true);

    if v_schedule_type = 'scheduled' then
      select *
        into v_group
        from public.rides
       where ride_type = 'shared'
         and schedule_type = 'scheduled'
         and pickup_id = p_pickup_id
         and destination_id = p_destination_id
         and scheduled_departure_at = p_scheduled_departure_at
         and seat_capacity - seat_count >= v_seat_count
         and status in ('accepted', 'waiting', 'scheduled_dispatching', 'waiting_for_match')
         and coalesce(student_status_detail, '') <> 'grace_window'
       order by
         case status
           when 'accepted' then 0
           when 'waiting' then 1
           when 'scheduled_dispatching' then 2
           when 'waiting_for_match' then 3
           else 4
         end,
         created_at asc,
         updated_at asc
       limit 1
       for update;

      if v_group.id is null then
        select internal.lock_scheduled_departure_capacity(
          p_scheduled_departure_at,
          coalesce(p_updated_at, v_request_time)
        )
          into v_active_departure_groups;

        select *
          into v_group
          from public.rides
         where ride_type = 'shared'
           and schedule_type = 'scheduled'
           and pickup_id = p_pickup_id
           and destination_id = p_destination_id
           and scheduled_departure_at = p_scheduled_departure_at
           and seat_capacity - seat_count >= v_seat_count
           and status in ('accepted', 'waiting', 'scheduled_dispatching', 'waiting_for_match')
           and coalesce(student_status_detail, '') <> 'grace_window'
         order by
           case status
             when 'accepted' then 0
             when 'waiting' then 1
             when 'scheduled_dispatching' then 2
             when 'waiting_for_match' then 3
             else 4
           end,
           created_at asc,
           updated_at asc
         limit 1
         for update;

        if v_group.id is null
           and coalesce(v_active_departure_groups, 0) >= v_max_groups_per_departure then
          select coalesce(sum(passengers.seat_count), 0)::integer
            into v_batch_seats
            from public.rides as rides
            join public.ride_passengers as passengers on passengers.ride_id = rides.id
           where rides.ride_type = 'shared'
             and rides.schedule_type = 'scheduled'
             and rides.pickup_id = p_pickup_id
             and rides.destination_id = p_destination_id
             and rides.scheduled_departure_at = p_scheduled_departure_at
             and rides.status <> 'cancelled'
             and passengers.status = 'active';

          return pg_catalog.jsonb_build_object(
            'ok', false,
            'reason', 'scheduled_batch_full',
            'rideId', p_ride_id,
            'batchCapacity', v_scheduled_batch_capacity,
            'bookedSeats', coalesce(v_batch_seats, 0),
            'requestedSeats', v_seat_count,
            'alternatives', internal.shared_scheduled_batch_alternatives(
              p_pickup_id,
              p_destination_id,
              p_scheduled_date,
              p_scheduled_departure_at,
              v_seat_count,
              v_scheduled_batch_capacity,
              v_seat_capacity,
              v_max_groups_per_departure,
              v_scheduled_dispatch_lead_minutes,
              3
            )
          );
        end if;
      end if;
    else
      perform pg_catalog.pg_advisory_xact_lock(
        internal.shared_schedule_lock_key(
          p_pickup_id,
          p_destination_id,
          v_schedule_type,
          p_scheduled_departure_at
        )
      );

      select *
        into v_group
        from public.rides
       where ride_type = 'shared'
         and schedule_type = 'on_demand'
         and status = 'waiting_for_match'
         and pickup_id = p_pickup_id
         and destination_id = p_destination_id
         and seat_capacity - seat_count >= v_seat_count
       order by created_at asc, updated_at asc
       limit 1
       for update;
    end if;

    if v_group.id is null then
      insert into public.rides (
        id, pickup_id, pickup_name, pickup_lat, pickup_lng, pickup_geog,
        destination_id, dest_lat, dest_lng, destination_name, status,
        ride_type, seat_count, seat_capacity, passenger_count,
        schedule_type, scheduled_date, scheduled_departure_at,
        latest_arrival_at, dispatch_at, schedule_group_key,
        student_status_detail, suggested_alternatives,
        student_id, student_name, student_phone, scheduled_time_label,
        created_at, updated_at
      ) values (
        p_ride_id, p_pickup_id, p_pickup_name, p_pickup_lat, p_pickup_lng,
        ('SRID=4326;POINT(' || p_pickup_lng::text || ' ' || p_pickup_lat::text || ')')::extensions.geography,
        p_destination_id, p_dest_lat, p_dest_lng, p_destination_name, 'waiting_for_match',
        'shared', 0, v_seat_capacity, 0,
        v_schedule_type, p_scheduled_date, p_scheduled_departure_at,
        v_latest_arrival_at, v_effective_dispatch_at, v_schedule_group_key,
        case when v_schedule_type = 'scheduled' then 'seat_reserved' else null end,
        '[]'::jsonb,
        null, null, null, p_scheduled_time_label,
        p_created_at, p_updated_at
      )
      returning * into v_group;
      v_group_created := true;
    end if;

    v_group_status := v_group.status;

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
      if v_schedule_type = 'scheduled' and v_group_status = 'waiting_for_match' then
        update public.rides
           set status = 'scheduled_confirmed',
               student_status_detail = 'driver_assignment_pending',
               suggested_alternatives = '[]'::jsonb,
               updated_at = p_updated_at,
               ride_state_version = ride_state_version + 1
         where id = v_group.id;

        perform internal.enqueue_outbox_event(
          'ride', v_group.id, 'ride.status_changed',
          pg_catalog.jsonb_build_object('rideId', v_group.id, 'status', 'scheduled_confirmed', 'updatedAt', p_updated_at),
          'ride.scheduled_confirmed:' || v_group.id || ':' || p_updated_at::text,
          p_updated_at, p_updated_at
        );

        return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'scheduled_confirmed');
      end if;

      if v_schedule_type = 'scheduled' then
        perform internal.refresh_pending_driver_offer_snapshots(
          v_group.id,
          p_updated_at,
          'shared_join:' || coalesce(p_student_id, 'anonymous') || ':' || p_updated_at::text
        );

        perform internal.enqueue_outbox_event(
          'ride', v_group.id, 'ride.status_changed',
          pg_catalog.jsonb_build_object('rideId', v_group.id, 'status', v_group_status, 'updatedAt', p_updated_at),
          'ride.shared_join:' || v_group.id || ':' || coalesce(p_student_id, 'anonymous') || ':' || p_updated_at::text,
          p_updated_at, p_updated_at
        );

        return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', v_group_status);
      end if;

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

    if v_schedule_type = 'scheduled' and v_group_status <> 'waiting_for_match' then
      perform internal.refresh_pending_driver_offer_snapshots(
        v_group.id,
        p_updated_at,
        'shared_join:' || coalesce(p_student_id, 'anonymous') || ':' || p_updated_at::text
      );

      perform internal.enqueue_outbox_event(
        'ride', v_group.id, 'ride.status_changed',
        pg_catalog.jsonb_build_object('rideId', v_group.id, 'status', v_group_status, 'updatedAt', p_updated_at),
        'ride.shared_join:' || v_group.id || ':' || coalesce(p_student_id, 'anonymous') || ':' || p_updated_at::text,
        p_updated_at, p_updated_at
      );
      return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', v_group_status);
    elsif not v_group_created then
      perform internal.enqueue_outbox_event(
        'ride', v_group.id, 'ride.status_changed',
        pg_catalog.jsonb_build_object('rideId', v_group.id, 'status', 'waiting_for_match', 'updatedAt', p_updated_at),
        'ride.shared_matching:' || v_group.id || ':' || p_updated_at::text,
        p_updated_at, p_updated_at
      );
    end if;

    return pg_catalog.jsonb_build_object('ok', true, 'rideId', v_group.id, 'status', 'waiting_for_match');
  end if;

  insert into public.rides (
    id, pickup_id, pickup_name, pickup_lat, pickup_lng, pickup_geog,
    destination_id, dest_lat, dest_lng, destination_name, status,
    ride_type, seat_count, seat_capacity, passenger_count,
    schedule_type, scheduled_date, scheduled_departure_at,
    latest_arrival_at, dispatch_at, schedule_group_key,
    student_id, student_name, student_phone, scheduled_time_label,
    created_at, updated_at
  ) values (
    p_ride_id, p_pickup_id, p_pickup_name, p_pickup_lat, p_pickup_lng,
    ('SRID=4326;POINT(' || p_pickup_lng::text || ' ' || p_pickup_lat::text || ')')::extensions.geography,
    p_destination_id, p_dest_lat, p_dest_lng, p_destination_name, 'waiting',
    'private', 1, 1, 1,
    v_schedule_type, p_scheduled_date, p_scheduled_departure_at,
    v_latest_arrival_at, v_effective_dispatch_at, v_schedule_group_key,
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
    v_search.next_expansion_at, p_created_at, p_created_at
  );

  perform internal.enqueue_outbox_event(
    'ride', p_ride_id, 'ride.requested',
    pg_catalog.jsonb_build_object('rideId', p_ride_id, 'studentId', p_student_id, 'pickupLat', p_pickup_lat, 'pickupLng', p_pickup_lng, 'pickupName', p_pickup_name, 'destinationName', p_destination_name, 'destLat', p_dest_lat, 'destLng', p_dest_lng, 'scheduledTimeLabel', p_scheduled_time_label, 'createdAt', p_created_at),
    'ride.requested:' || p_ride_id, p_created_at, p_created_at
  );

  return pg_catalog.jsonb_build_object('ok', true, 'rideId', p_ride_id, 'status', 'waiting');
end;
$$;

revoke all on function api.create_ride_request(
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
  text,
  integer,
  integer,
  bigint,
  bigint,
  integer,
  integer,
  integer,
  text,
  text,
  bigint,
  bigint,
  bigint,
  text,
  integer,
  integer
) from public, anon, authenticated;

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
  text,
  integer,
  integer,
  bigint,
  bigint,
  integer,
  integer,
  integer,
  text,
  text,
  bigint,
  bigint,
  bigint,
  text,
  integer,
  integer
) to service_role;
