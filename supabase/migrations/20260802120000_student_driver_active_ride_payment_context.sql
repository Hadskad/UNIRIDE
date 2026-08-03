create or replace function api.get_student_driver_active_ride_payment_context(
  p_student_id text,
  p_driver_id text,
  p_active_statuses text[]
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with candidate_rides as (
    select
      r.id,
      r.status,
      r.updated_at,
      r.created_at
    from public.rides r
    where r.student_id = p_student_id
      and r.driver_id = p_driver_id
      and r.status = any(p_active_statuses)

    union all

    select
      r.id,
      r.status,
      r.updated_at,
      r.created_at
    from public.ride_passengers rp
    join public.rides r on r.id = rp.ride_id
    where rp.student_id = p_student_id
      and rp.status = 'active'
      and r.driver_id = p_driver_id
      and r.status = any(p_active_statuses)
  ), latest as (
    select id, status
    from candidate_rides
    order by updated_at desc nulls last, created_at desc nulls last, id desc
    limit 1
  )
  select coalesce(
    (
      select jsonb_build_object(
        'hasActiveRide', true,
        'rideId', id,
        'rideStatus', status
      )
      from latest
    ),
    jsonb_build_object(
      'hasActiveRide', false,
      'rideId', null,
      'rideStatus', null
    )
  );
$$;

revoke all on function api.get_student_driver_active_ride_payment_context(
  text,
  text,
  text[]
)
from public;

grant execute on function api.get_student_driver_active_ride_payment_context(
  text,
  text,
  text[]
)
to service_role;
