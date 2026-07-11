alter table public.rides
  add column if not exists student_status_detail text,
  add column if not exists grace_window_ends_at bigint;

alter table public.rides
  drop constraint if exists rides_status_check;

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
      'cancelled',
      'missed'
    )
  );

create index if not exists rides_scheduled_grace_window_due_idx
  on public.rides(schedule_type, status, grace_window_ends_at, updated_at)
  where schedule_type = 'scheduled'
    and status = 'accepted'
    and student_status_detail = 'grace_window'
    and grace_window_ends_at is not null;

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
         student_status_detail = case
           when p_status = 'missed' then 'missed_ride'
           else null
         end,
         grace_window_ends_at = case
           when p_status = 'missed' then null
           else grace_window_ends_at
         end,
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

  if p_status in ('completed', 'cancelled', 'missed') then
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

create or replace function api.mark_student_no_show(
  p_ride_id text,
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
begin
  update public.rides
     set student_status_detail = 'grace_window',
         grace_window_ends_at = p_grace_window_ends_at,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'accepted'
     and schedule_type = 'scheduled'
     and driver_id = p_driver_id
     and scheduled_departure_at is not null
     and scheduled_departure_at <= p_updated_at
  returning * into v_ride;

  if v_ride.id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_no_show_eligible',
      'rideId', p_ride_id
    );
  end if;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.grace_window_started',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'driverId', p_driver_id,
      'graceWindowEndsAt', p_grace_window_ends_at,
      'updatedAt', p_updated_at
    ),
    'ride.grace_window_started:' || p_ride_id || ':' || p_grace_window_ends_at::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'accepted',
    'studentStatusDetail', 'grace_window',
    'graceWindowEndsAt', p_grace_window_ends_at
  );
end;
$$;

revoke all on function api.mark_student_no_show(text, text, bigint, bigint)
  from public, anon, authenticated;
grant execute on function api.mark_student_no_show(text, text, bigint, bigint)
  to service_role;

create or replace function api.expire_scheduled_grace_windows(
  p_now bigint,
  p_limit integer default 100
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 100)));
  v_claimed_count integer := 0;
  v_missed_count integer := 0;
  v_ride_ids text[] := array[]::text[];
begin
  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.schedule_type = 'scheduled'
         and rides.status = 'accepted'
         and rides.student_status_detail = 'grace_window'
         and rides.grace_window_ends_at is not null
         and rides.grace_window_ends_at <= p_now
       order by rides.grace_window_ends_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set status = 'missed',
           student_status_detail = 'missed_ride',
           grace_window_ends_at = null,
           updated_at = p_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = 'accepted'
       and rides.student_status_detail = 'grace_window'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_missed_count := v_missed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);

    update internal.ride_search_state
       set status = 'missed',
           next_expansion_at = null,
           updated_at = p_now
     where ride_id = v_ride.id;

    update public.ride_passengers
       set status = 'missed',
           updated_at = p_now
     where ride_id = v_ride.id
       and status = 'active';

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.missed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'actorId', v_ride.driver_id,
        'missedAt', p_now
      ),
      'ride.missed:' || v_ride.id || ':' || p_now::text,
      p_now,
      p_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'claimedCount', v_claimed_count,
    'missedCount', v_missed_count,
    'rideIds', coalesce(to_jsonb(v_ride_ids), '[]'::jsonb)
  );
end;
$$;

revoke all on function api.expire_scheduled_grace_windows(bigint, integer)
  from public, anon, authenticated;
grant execute on function api.expire_scheduled_grace_windows(bigint, integer)
  to service_role;
