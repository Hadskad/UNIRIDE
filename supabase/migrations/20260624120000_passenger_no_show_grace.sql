alter table public.ride_passengers
  add column if not exists no_show_grace_started_at bigint,
  add column if not exists no_show_grace_ends_at bigint;

alter table public.ride_passengers
  drop constraint if exists ride_passengers_status_check;

alter table public.ride_passengers
  add constraint ride_passengers_status_check
  check (status in ('active', 'cancelled', 'switched_private', 'completed', 'missed'));

create index if not exists ride_passengers_no_show_grace_idx
  on public.ride_passengers(ride_id, status, no_show_grace_ends_at)
  where status = 'active' and no_show_grace_ends_at is not null;

create or replace function api.start_passenger_no_show_grace(
  p_ride_id text,
  p_passenger_id uuid,
  p_driver_id text,
  p_updated_at bigint,
  p_grace_window_ends_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_passenger public.ride_passengers%rowtype;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
   for update;

  if v_ride.id is null then
    return jsonb_build_object('ok', false, 'reason', 'ride_not_found');
  end if;
  if v_ride.ride_type <> 'shared'
     or v_ride.schedule_type <> 'scheduled'
     or v_ride.status <> 'accepted'
     or v_ride.driver_id is distinct from p_driver_id
     or v_ride.scheduled_departure_at is null
     or v_ride.scheduled_departure_at > p_updated_at then
    return jsonb_build_object('ok', false, 'reason', 'not_no_show_eligible');
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and id = p_passenger_id
   for update;

  if v_passenger.id is null then
    return jsonb_build_object('ok', false, 'reason', 'passenger_not_found');
  end if;
  if v_passenger.status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'passenger_not_active');
  end if;
  if v_passenger.no_show_grace_ends_at is not null then
    return jsonb_build_object(
      'ok', true,
      'alreadyStarted', true,
      'graceWindowEndsAt', v_passenger.no_show_grace_ends_at
    );
  end if;

  update public.ride_passengers
     set no_show_grace_started_at = p_updated_at,
         no_show_grace_ends_at = p_grace_window_ends_at,
         updated_at = p_updated_at
   where id = p_passenger_id;

  update public.rides
     set updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id;

  return jsonb_build_object(
    'ok', true,
    'alreadyStarted', false,
    'graceWindowEndsAt', p_grace_window_ends_at
  );
end;
$$;

create or replace function api.mark_passenger_no_show(
  p_ride_id text,
  p_passenger_id uuid,
  p_driver_id text,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_passenger public.ride_passengers%rowtype;
  v_active_count integer := 0;
  v_terminal_ride boolean := false;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
   for update;

  if v_ride.id is null then
    return jsonb_build_object('ok', false, 'reason', 'ride_not_found');
  end if;
  if v_ride.ride_type <> 'shared'
     or v_ride.schedule_type <> 'scheduled'
     or v_ride.status <> 'accepted'
     or v_ride.driver_id is distinct from p_driver_id then
    return jsonb_build_object('ok', false, 'reason', 'not_no_show_eligible');
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and id = p_passenger_id
   for update;

  if v_passenger.id is null then
    return jsonb_build_object('ok', false, 'reason', 'passenger_not_found');
  end if;
  if v_passenger.status <> 'active'
     or v_passenger.no_show_grace_ends_at is null
     or v_passenger.no_show_grace_ends_at > p_updated_at then
    return jsonb_build_object('ok', false, 'reason', 'no_show_not_eligible');
  end if;

  update public.ride_passengers
     set status = 'missed',
         updated_at = p_updated_at
   where id = p_passenger_id;

  select count(*)
    into v_active_count
    from public.ride_passengers
   where ride_id = p_ride_id
     and status = 'active';

  if v_active_count = 0 then
    update public.rides
       set status = 'missed',
           student_status_detail = 'missed_ride',
           grace_window_ends_at = null,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
    where id = p_ride_id;
    v_terminal_ride := true;
  else
    with active_summary as (
      select
        coalesce(sum(seat_count), 0)::integer as total_seats,
        count(*)::integer as passenger_count
      from public.ride_passengers
      where ride_id = p_ride_id
        and status = 'active'
    ),
    primary_passenger as (
      select student_id, student_name, student_phone
      from public.ride_passengers
      where ride_id = p_ride_id
        and status = 'active'
      order by created_at asc
      limit 1
    )
    update public.rides
       set seat_count = active_summary.total_seats,
           passenger_count = active_summary.passenger_count,
           student_id = primary_passenger.student_id,
           student_name = primary_passenger.student_name,
           student_phone = primary_passenger.student_phone,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
      from active_summary, primary_passenger
     where id = p_ride_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'terminalRide', v_terminal_ride
  );
end;
$$;

revoke all on function api.start_passenger_no_show_grace(text, uuid, text, bigint, bigint)
  from public, anon, authenticated;
revoke all on function api.mark_passenger_no_show(text, uuid, text, bigint)
  from public, anon, authenticated;
grant execute on function api.start_passenger_no_show_grace(text, uuid, text, bigint, bigint)
  to service_role;
grant execute on function api.mark_passenger_no_show(text, uuid, text, bigint)
  to service_role;

create or replace function api.get_current_or_latest_scheduled_ride(
  p_student_id text
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with candidates as (
    select
      rides.*,
      null::uuid as passenger_id,
      null::text as passenger_status,
      null::integer as passenger_seat_count,
      null::text as passenger_student_name,
      null::text as passenger_student_phone,
      null::bigint as passenger_no_show_grace_started_at,
      null::bigint as passenger_no_show_grace_ends_at,
      null::bigint as passenger_created_at,
      null::bigint as passenger_updated_at,
      greatest(coalesce(rides.updated_at, 0), coalesce(rides.created_at, 0)) as sort_updated_at,
      coalesce(rides.created_at, 0) as sort_created_at
    from public.rides as rides
    where rides.student_id = p_student_id
      and rides.schedule_type = 'scheduled'

    union all

    select
      rides.*,
      passengers.id as passenger_id,
      passengers.status as passenger_status,
      passengers.seat_count as passenger_seat_count,
      passengers.student_name as passenger_student_name,
      passengers.student_phone as passenger_student_phone,
      passengers.no_show_grace_started_at as passenger_no_show_grace_started_at,
      passengers.no_show_grace_ends_at as passenger_no_show_grace_ends_at,
      passengers.created_at as passenger_created_at,
      passengers.updated_at as passenger_updated_at,
      greatest(
        coalesce(rides.updated_at, 0),
        coalesce(passengers.updated_at, 0),
        coalesce(rides.created_at, 0),
        coalesce(passengers.created_at, 0)
      ) as sort_updated_at,
      greatest(
        coalesce(rides.created_at, 0),
        coalesce(passengers.created_at, 0)
      ) as sort_created_at
    from public.ride_passengers as passengers
    join public.rides as rides
      on rides.id = passengers.ride_id
    where passengers.student_id = p_student_id
      and rides.schedule_type = 'scheduled'
  )
  select coalesce(
    (
      select to_jsonb(candidates) - 'sort_updated_at' - 'sort_created_at'
      from candidates
      order by sort_updated_at desc, sort_created_at desc, id desc
      limit 1
    ),
    'null'::jsonb
  );
$$;

revoke all on function api.get_current_or_latest_scheduled_ride(text)
  from public, anon, authenticated;
grant execute on function api.get_current_or_latest_scheduled_ride(text)
  to service_role;
