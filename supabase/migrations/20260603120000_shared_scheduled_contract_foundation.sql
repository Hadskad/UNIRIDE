alter table public.rides
  add column if not exists schedule_type text not null default 'on_demand',
  add column if not exists scheduled_date text,
  add column if not exists scheduled_departure_at bigint,
  add column if not exists latest_arrival_at bigint,
  add column if not exists dispatch_at bigint,
  add column if not exists schedule_group_key text;

alter table public.rides
  drop constraint if exists rides_status_check,
  drop constraint if exists rides_schedule_type_check,
  drop constraint if exists rides_scheduled_required_fields_check;

alter table public.rides
  add constraint rides_status_check
  check (
    status in (
      'waiting_for_match',
      'scheduled_confirmed',
      'scheduled_dispatching',
      'waiting',
      'accepted',
      'picked_up',
      'in_progress',
      'completed',
      'cancelled'
    )
  ),
  add constraint rides_schedule_type_check
  check (schedule_type in ('on_demand', 'scheduled')),
  add constraint rides_scheduled_required_fields_check
  check (
    schedule_type <> 'scheduled'
    or (
      scheduled_date is not null
      and scheduled_departure_at is not null
      and latest_arrival_at is not null
      and dispatch_at is not null
      and schedule_group_key is not null
    )
  );

alter table internal.driver_offers
  add column if not exists schedule_type text not null default 'on_demand',
  add column if not exists scheduled_date text,
  add column if not exists scheduled_departure_at bigint,
  add column if not exists latest_arrival_at bigint,
  add column if not exists dispatch_at bigint,
  add column if not exists schedule_group_key text;

alter table internal.driver_offers
  drop constraint if exists driver_offers_schedule_type_check,
  drop constraint if exists driver_offers_scheduled_required_fields_check;

alter table internal.driver_offers
  add constraint driver_offers_schedule_type_check
  check (schedule_type in ('on_demand', 'scheduled')),
  add constraint driver_offers_scheduled_required_fields_check
  check (
    schedule_type <> 'scheduled'
    or (
      scheduled_date is not null
      and scheduled_departure_at is not null
      and latest_arrival_at is not null
      and dispatch_at is not null
      and schedule_group_key is not null
    )
  );

drop index if exists rides_active_student_unique_idx;
create unique index if not exists rides_active_student_unique_idx
  on public.rides(student_id)
  where student_id is not null
    and status in (
      'waiting_for_match',
      'scheduled_confirmed',
      'scheduled_dispatching',
      'waiting',
      'accepted',
      'picked_up',
      'in_progress'
    );

create index if not exists rides_shared_scheduled_open_pool_idx
  on public.rides(
    schedule_type,
    pickup_id,
    destination_id,
    scheduled_departure_at,
    status,
    created_at
  )
  where ride_type = 'shared'
    and schedule_type = 'scheduled';

create index if not exists rides_shared_scheduled_departure_pool_idx
  on public.rides(schedule_type, scheduled_departure_at, status, created_at)
  where ride_type = 'shared'
    and schedule_type = 'scheduled';

create index if not exists rides_scheduled_dispatch_due_idx
  on public.rides(status, dispatch_at)
  where schedule_type = 'scheduled'
    and status in ('scheduled_confirmed', 'scheduled_dispatching');

create index if not exists rides_schedule_group_key_idx
  on public.rides(schedule_group_key)
  where schedule_group_key is not null;

create or replace function internal.build_schedule_group_key(
  p_pickup_id text,
  p_destination_id text,
  p_scheduled_date text,
  p_scheduled_departure_at bigint
) returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
    when p_pickup_id is null
      or p_destination_id is null
      or p_scheduled_date is null
      or p_scheduled_departure_at is null
    then null
    else p_pickup_id || ':' || p_destination_id || ':' || p_scheduled_date || ':' || p_scheduled_departure_at::text
  end;
$$;

revoke all on function internal.build_schedule_group_key(text, text, text, bigint)
  from public, anon, authenticated;
grant execute on function internal.build_schedule_group_key(text, text, text, bigint)
  to service_role;

create or replace function internal.shared_schedule_lock_key(
  p_pickup_id text,
  p_destination_id text,
  p_schedule_type text,
  p_scheduled_departure_at bigint
) returns bigint
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.hashtextextended(
    case
      when p_schedule_type = 'scheduled'
      then 'uniride:scheduled_departure:' || coalesce(p_scheduled_departure_at::text, '')
      else
        'uniride:shared_route:' ||
        coalesce(p_pickup_id, '') ||
        '->' ||
        coalesce(p_destination_id, '') ||
        ':on_demand'
    end,
    0
  );
$$;

revoke all on function internal.shared_schedule_lock_key(text, text, text, bigint)
  from public, anon, authenticated;
grant execute on function internal.shared_schedule_lock_key(text, text, text, bigint)
  to service_role;

drop function if exists internal.shared_scheduled_batch_alternatives(
  text, text, text, bigint, integer, integer, integer, integer, integer
);

create or replace function internal.shared_scheduled_batch_alternatives(
  p_pickup_id text,
  p_destination_id text,
  p_scheduled_date text,
  p_scheduled_departure_at bigint,
  p_requested_seats integer,
  p_batch_capacity integer,
  p_seat_capacity integer,
  p_max_groups_per_batch integer,
  p_dispatch_lead_minutes integer,
  p_limit integer default 3
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  -- Shared scheduled policy. Keep interval/window/lead constants aligned with
  -- server/storage/sqliteStores.js and lib/ui/schedule_options.dart until this
  -- policy is served from config.
  with offsets(offset_index, offset_slots) as (
    values
      (1, 1),
      (2, 2),
      (3, 3),
      (4, -1),
      (5, -2),
      (6, -3)
  ),
  candidates as (
    select
      offsets.offset_index,
      (p_scheduled_departure_at + (offsets.offset_slots * 20 * 60 * 1000))::bigint as scheduled_departure_at
    from offsets
    where p_pickup_id is not null
      and p_destination_id is not null
      and p_scheduled_date is not null
      and p_scheduled_departure_at is not null
  ),
  candidate_slots as (
    select
      candidates.offset_index,
      candidates.scheduled_departure_at,
      to_timestamp(candidates.scheduled_departure_at / 1000.0) at time zone 'Africa/Lagos' as lagos_time
    from candidates
  ),
  booked as (
    select
      rides.scheduled_departure_at,
      coalesce(sum(passengers.seat_count), 0)::integer as booked_seats
    from public.rides
    join public.ride_passengers as passengers
      on passengers.ride_id = rides.id
    where rides.ride_type = 'shared'
      and rides.schedule_type = 'scheduled'
      and rides.pickup_id = p_pickup_id
      and rides.destination_id = p_destination_id
      and rides.scheduled_date = p_scheduled_date
      and rides.status <> 'cancelled'
      and passengers.status = 'active'
    group by rides.scheduled_departure_at
  ),
  active_group_counts as (
    select
      rides.scheduled_departure_at,
      count(*)::integer as active_groups
    from public.rides
    where rides.ride_type = 'shared'
      and rides.schedule_type = 'scheduled'
      and rides.scheduled_date = p_scheduled_date
      and rides.status <> 'cancelled'
    group by rides.scheduled_departure_at
  ),
  joinable as (
    select distinct on (rides.scheduled_departure_at)
      rides.scheduled_departure_at,
      greatest(0, rides.seat_capacity - rides.seat_count)::integer as remaining_seats
    from public.rides
    where rides.ride_type = 'shared'
      and rides.schedule_type = 'scheduled'
      and rides.status = 'waiting_for_match'
      and rides.pickup_id = p_pickup_id
      and rides.destination_id = p_destination_id
      and rides.scheduled_date = p_scheduled_date
      and rides.seat_capacity - rides.seat_count >= greatest(1, coalesce(p_requested_seats, 1))
    order by rides.scheduled_departure_at, rides.created_at asc, rides.updated_at asc
  ),
  available as (
    select
      candidate_slots.offset_index,
      candidate_slots.scheduled_departure_at,
      candidate_slots.lagos_time,
      coalesce(booked.booked_seats, 0)::integer as booked_seats,
      case
        when joinable.remaining_seats is not null then joinable.remaining_seats
        when coalesce(active_group_counts.active_groups, 0) < greatest(1, coalesce(p_max_groups_per_batch, 1))
          then greatest(1, coalesce(p_seat_capacity, 1))
        else 0
      end::integer as available_seats
    from candidate_slots
    left join booked
      on booked.scheduled_departure_at = candidate_slots.scheduled_departure_at
    left join active_group_counts
      on active_group_counts.scheduled_departure_at = candidate_slots.scheduled_departure_at
    left join joinable
      on joinable.scheduled_departure_at = candidate_slots.scheduled_departure_at
    where candidate_slots.scheduled_departure_at > (extract(epoch from now()) * 1000)::bigint
      and candidate_slots.scheduled_departure_at - (greatest(1, coalesce(p_dispatch_lead_minutes, 60)) * 60 * 1000) > (extract(epoch from now()) * 1000)::bigint
      and to_char(candidate_slots.lagos_time::date, 'YYYY-MM-DD') = p_scheduled_date
      and (
        extract(hour from candidate_slots.lagos_time)::integer * 60
        + extract(minute from candidate_slots.lagos_time)::integer
      ) between 360 and 1080
  ),
  limited as (
    select *
    from available
    where available_seats >= greatest(1, coalesce(p_requested_seats, 1))
    order by offset_index
    limit greatest(0, coalesce(p_limit, 3))
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'scheduledDate', p_scheduled_date,
        'scheduledTimeLabel', to_char(lagos_time, 'FMHH12:MI AM'),
        'scheduledDepartureAt', scheduled_departure_at,
        'latestArrivalAt', scheduled_departure_at + (40 * 60 * 1000),
        'dispatchAt', scheduled_departure_at - (greatest(1, coalesce(p_dispatch_lead_minutes, 60)) * 60 * 1000),
        'batchCapacity', coalesce(p_batch_capacity, 0),
        'bookedSeats', booked_seats,
        'availableSeats', available_seats
      )
      order by offset_index
    ),
    '[]'::jsonb
  )
  from limited;
$$;

revoke all on function internal.shared_scheduled_batch_alternatives(text, text, text, bigint, integer, integer, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function internal.shared_scheduled_batch_alternatives(text, text, text, bigint, integer, integer, integer, integer, integer, integer)
  to service_role;

create or replace function internal.normalize_ride_schedule_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.schedule_type := case
    when new.schedule_type = 'scheduled' then 'scheduled'
    else 'on_demand'
  end;

  if new.schedule_type = 'scheduled' and new.schedule_group_key is null then
    new.schedule_group_key := internal.build_schedule_group_key(
      new.pickup_id,
      new.destination_id,
      new.scheduled_date,
      new.scheduled_departure_at
    );
  end if;

  return new;
end;
$$;

drop trigger if exists normalize_ride_schedule_fields_trigger on public.rides;
create trigger normalize_ride_schedule_fields_trigger
before insert or update of schedule_type, pickup_id, destination_id, scheduled_date, scheduled_departure_at, schedule_group_key
on public.rides
for each row
execute function internal.normalize_ride_schedule_fields();

create or replace function internal.fill_driver_offer_schedule_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
begin
  select *
    into v_ride
    from public.rides
   where id = new.ride_id
   limit 1;

  new.schedule_type := coalesce(nullif(new.schedule_type, ''), coalesce(v_ride.schedule_type, 'on_demand'));
  if new.schedule_type <> 'scheduled' then
    new.schedule_type := 'on_demand';
  end if;

  if new.schedule_type = 'scheduled' then
    new.scheduled_date := coalesce(new.scheduled_date, v_ride.scheduled_date);
    new.scheduled_departure_at := coalesce(new.scheduled_departure_at, v_ride.scheduled_departure_at);
    new.latest_arrival_at := coalesce(new.latest_arrival_at, v_ride.latest_arrival_at);
    new.dispatch_at := coalesce(new.dispatch_at, v_ride.dispatch_at);
    new.schedule_group_key := coalesce(new.schedule_group_key, v_ride.schedule_group_key);
  end if;

  return new;
end;
$$;

drop trigger if exists fill_driver_offer_schedule_fields_trigger on internal.driver_offers;
create trigger fill_driver_offer_schedule_fields_trigger
before insert or update of schedule_type, scheduled_date, scheduled_departure_at, latest_arrival_at, dispatch_at, schedule_group_key
on internal.driver_offers
for each row
execute function internal.fill_driver_offer_schedule_fields();

drop function if exists api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text, integer
);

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
  v_ride_type text := case when p_ride_type = 'shared' then 'shared' else 'private' end;
  v_schedule_type text := case when p_schedule_type = 'scheduled' then 'scheduled' else 'on_demand' end;
  v_schedule_group_key text := p_schedule_group_key;
  v_seat_count integer := greatest(1, coalesce(p_seat_count, 1));
  v_seat_capacity integer := greatest(1, coalesce(p_seat_capacity, 1));
  v_scheduled_dispatch_lead_minutes integer := greatest(1, coalesce(p_scheduled_dispatch_lead_minutes, 60));
  v_scheduled_batch_capacity integer := greatest(
    greatest(1, coalesce(p_seat_capacity, 1)),
    coalesce(p_scheduled_batch_capacity, greatest(1, coalesce(p_seat_capacity, 1)) * 10)
  );
  v_effective_dispatch_at bigint := p_dispatch_at;
begin
  -- Keep the external batchCapacity contract, but enforce shared scheduled
  -- capacity as a departure-wide fleet cap across all route batches.
  v_max_groups_per_departure := greatest(
    1,
    floor(v_scheduled_batch_capacity::numeric / v_seat_capacity)::integer
  );

  if v_schedule_type = 'scheduled' and v_ride_type <> 'shared' then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'invalid_scheduled_private_ride',
      'rideId', p_ride_id
    );
  end if;

  if v_schedule_type = 'scheduled' then
    v_effective_dispatch_at := p_scheduled_departure_at - (v_scheduled_dispatch_lead_minutes * 60 * 1000);
    v_schedule_group_key := coalesce(
      v_schedule_group_key,
      internal.build_schedule_group_key(
        p_pickup_id,
        p_destination_id,
        p_scheduled_date,
        p_scheduled_departure_at
      )
    );

    if p_scheduled_date is null
      or p_scheduled_departure_at is null
      or p_latest_arrival_at is null
      or v_effective_dispatch_at is null
      or v_schedule_group_key is null
    then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'invalid_scheduled_request',
        'rideId', p_ride_id
      );
    end if;

    if v_effective_dispatch_at <= (extract(epoch from now()) * 1000)::bigint then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'reason', 'scheduled_dispatch_window_closed',
        'rideId', p_ride_id
      );
    end if;
  end if;

  if v_ride_type = 'shared' then
    if p_pickup_id is null or p_destination_id is null or v_seat_count > v_seat_capacity then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_shared_request', 'rideId', p_ride_id);
    end if;

    if p_student_id is not null then
      select r.id
        into v_existing_active_id
        from public.rides as r
       where r.student_id = p_student_id
         and r.status in (
           'waiting_for_match',
           'scheduled_confirmed',
           'scheduled_dispatching',
           'waiting',
           'accepted',
           'picked_up',
           'in_progress'
         )
       order by r.updated_at desc, r.created_at desc
       limit 1;

      if v_existing_active_id is null then
        select r.id
          into v_existing_active_id
          from public.ride_passengers as rp
          join public.rides as r on r.id = rp.ride_id
         where rp.student_id = p_student_id
           and rp.status = 'active'
           and r.status in (
             'waiting_for_match',
             'scheduled_confirmed',
             'scheduled_dispatching',
             'waiting',
             'accepted',
             'picked_up',
             'in_progress'
           )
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
      internal.shared_schedule_lock_key(
        p_pickup_id,
        p_destination_id,
        v_schedule_type,
        p_scheduled_departure_at
      )
    );
  end if;

  v_existing_active_id := null;

  if p_student_id is not null then
    select r.id
      into v_existing_active_id
      from public.rides as r
     where r.student_id = p_student_id
       and r.status in (
         'waiting_for_match',
         'scheduled_confirmed',
         'scheduled_dispatching',
         'waiting',
         'accepted',
         'picked_up',
         'in_progress'
       )
     order by r.updated_at desc, r.created_at desc
     limit 1;

    if v_existing_active_id is null then
      select r.id
        into v_existing_active_id
        from public.ride_passengers as rp
        join public.rides as r on r.id = rp.ride_id
       where rp.student_id = p_student_id
         and rp.status = 'active'
         and r.status in (
           'waiting_for_match',
           'scheduled_confirmed',
           'scheduled_dispatching',
           'waiting',
           'accepted',
           'picked_up',
           'in_progress'
         )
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
       and schedule_type = v_schedule_type
       and status = 'waiting_for_match'
       and pickup_id = p_pickup_id
       and destination_id = p_destination_id
       and (
         v_schedule_type = 'on_demand'
         or scheduled_departure_at = p_scheduled_departure_at
       )
       and seat_capacity - seat_count >= v_seat_count
     order by created_at asc, updated_at asc
     limit 1
     for update;

    if v_schedule_type = 'scheduled' then
      select count(*)::integer
        into v_active_departure_groups
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.scheduled_departure_at = p_scheduled_departure_at
         and rides.status <> 'cancelled';

      if v_group.id is null
         and coalesce(v_active_departure_groups, 0) >= v_max_groups_per_departure then
        select coalesce(sum(passengers.seat_count), 0)::integer
          into v_batch_seats
          from public.rides as rides
          join public.ride_passengers as passengers
            on passengers.ride_id = rides.id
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

    if v_group.id is null then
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
        p_destination_id, p_dest_lat, p_dest_lng, p_destination_name, 'waiting_for_match',
        'shared', 0, v_seat_capacity, 0,
        v_schedule_type, p_scheduled_date, p_scheduled_departure_at,
        p_latest_arrival_at, v_effective_dispatch_at, v_schedule_group_key,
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
      if v_schedule_type = 'scheduled' then
        update public.rides
           set status = 'scheduled_confirmed',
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
    p_latest_arrival_at, v_effective_dispatch_at, v_schedule_group_key,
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
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text, integer, integer
) from public, anon, authenticated;

grant execute on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text, integer, integer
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
  p_scheduled_batch_capacity integer
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select api.create_ride_request(
    p_ride_id,
    p_pickup_id,
    p_pickup_name,
    p_pickup_lat,
    p_pickup_lng,
    p_destination_id,
    p_dest_lat,
    p_dest_lng,
    p_destination_name,
    p_student_id,
    p_student_name,
    p_student_phone,
    p_scheduled_time_label,
    p_ride_type,
    p_seat_count,
    p_seat_capacity,
    p_created_at,
    p_updated_at,
    p_step_meters,
    p_max_meters,
    p_step_interval_ms,
    p_schedule_type,
    p_scheduled_date,
    p_scheduled_departure_at,
    p_latest_arrival_at,
    p_dispatch_at,
    p_schedule_group_key,
    p_scheduled_batch_capacity,
    60
  );
$$;

revoke all on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text, integer
) from public, anon, authenticated;

grant execute on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text, integer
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
  p_schedule_group_key text
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select api.create_ride_request(
    p_ride_id,
    p_pickup_id,
    p_pickup_name,
    p_pickup_lat,
    p_pickup_lng,
    p_destination_id,
    p_dest_lat,
    p_dest_lng,
    p_destination_name,
    p_student_id,
    p_student_name,
    p_student_phone,
    p_scheduled_time_label,
    p_ride_type,
    p_seat_count,
    p_seat_capacity,
    p_created_at,
    p_updated_at,
    p_step_meters,
    p_max_meters,
    p_step_interval_ms,
    p_schedule_type,
    p_scheduled_date,
    p_scheduled_departure_at,
    p_latest_arrival_at,
    p_dispatch_at,
    p_schedule_group_key,
    greatest(1, coalesce(p_seat_capacity, 1)) * 10,
    60
  );
$$;

revoke all on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text
) from public, anon, authenticated;

grant execute on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text,
  text, integer, integer, bigint, bigint, integer, integer, integer,
  text, text, bigint, bigint, bigint, text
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
  p_step_interval_ms integer
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select api.create_ride_request(
    p_ride_id,
    p_pickup_id,
    p_pickup_name,
    p_pickup_lat,
    p_pickup_lng,
    p_destination_id,
    p_dest_lat,
    p_dest_lng,
    p_destination_name,
    p_student_id,
    p_student_name,
    p_student_phone,
    p_scheduled_time_label,
    p_ride_type,
    p_seat_count,
    p_seat_capacity,
    p_created_at,
    p_updated_at,
    p_step_meters,
    p_max_meters,
    p_step_interval_ms,
    'on_demand',
    null::text,
    null::bigint,
    null::bigint,
    null::bigint,
    null::text,
    greatest(1, coalesce(p_seat_capacity, 1)) * 10,
    60
  );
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
  v_ride public.rides%rowtype;
  v_passenger public.ride_passengers%rowtype;
  v_seats integer;
  v_passengers integer;
  v_next_status text;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
     and ride_type = 'shared'
     and status in ('waiting_for_match', 'scheduled_confirmed')
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_waiting_for_match', 'rideId', p_ride_id);
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and student_id = p_student_id
     and status = 'active'
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'passenger_not_found', 'rideId', p_ride_id);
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
           seat_count = 0,
           passenger_count = 0,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;

    v_next_status := 'cancelled';
  else
    update public.rides
       set status = 'waiting_for_match',
           seat_count = v_seats,
           passenger_count = v_passengers,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;

    v_next_status := 'waiting_for_match';

    perform internal.enqueue_outbox_event(
      'ride',
      p_ride_id,
      'ride.status_changed',
      pg_catalog.jsonb_build_object('rideId', p_ride_id, 'status', v_next_status, 'updatedAt', p_updated_at),
      'ride.shared_cancel_seat:' || p_ride_id || ':' || p_student_id || ':' || p_updated_at::text,
      p_updated_at,
      p_updated_at
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', v_next_status
  );
end;
$$;

grant execute on function api.cancel_shared_seat(text, text, bigint, bigint)
  to service_role;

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
     and status in ('waiting', 'accepted', 'scheduled_confirmed', 'scheduled_dispatching')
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
    'matchingStatus', case
      when v_ride.status in ('waiting_for_match', 'scheduled_confirmed', 'scheduled_dispatching')
        or (v_ride.schedule_type = 'scheduled' and v_ride.status = 'waiting')
      then v_ride.status
      else null
    end,
    'studentName', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_name else null end,
    'studentPhone', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_phone else null end,
    'driverId', v_ride.driver_id,
    'driverName', v_ride.driver_name,
    'driverPhone', v_ride.driver_phone,
    'vehicleInfo', v_ride.vehicle_info,
    'scheduledTimeLabel', v_ride.scheduled_time_label,
    'scheduleType', coalesce(v_ride.schedule_type, 'on_demand'),
    'scheduledDate', v_ride.scheduled_date,
    'scheduledDepartureAt', v_ride.scheduled_departure_at,
    'latestArrivalAt', v_ride.latest_arrival_at,
    'dispatchAt', v_ride.dispatch_at,
    'scheduleGroupKey', v_ride.schedule_group_key,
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
    'topic', v_topic,
    'payload', v_payload
  );
end;
$$;
