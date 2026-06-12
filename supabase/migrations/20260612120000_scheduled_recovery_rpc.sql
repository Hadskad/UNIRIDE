create index if not exists rides_student_scheduled_updated_idx
  on public.rides(student_id, schedule_type, updated_at desc, created_at desc)
  where student_id is not null
    and schedule_type = 'scheduled';

create index if not exists ride_passengers_student_updated_idx
  on public.ride_passengers(student_id, updated_at desc, created_at desc)
  where student_id is not null;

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
