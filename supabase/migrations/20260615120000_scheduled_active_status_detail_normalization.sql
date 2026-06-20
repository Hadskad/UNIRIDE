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
         student_status_detail = case
           when schedule_type = 'scheduled' then 'ride_completed'
           else student_status_detail
         end,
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
         student_status_detail = case
           when schedule_type = 'scheduled' then 'ride_active'
           else student_status_detail
         end,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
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
           when schedule_type = 'scheduled' and p_status in ('picked_up', 'in_progress') then 'ride_active'
           when schedule_type = 'scheduled' and p_status = 'completed' then 'ride_completed'
           when schedule_type = 'scheduled' and p_status = 'cancelled' then 'cancelled'
           when schedule_type = 'scheduled' and p_status = 'missed' then 'missed_ride'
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

grant execute on function api.complete_active_ride(
  text, text, bigint, bigint
) to service_role;

grant execute on function api.update_active_ride_progress(
  text, text, text, bigint
) to service_role;

grant execute on function api.legacy_update_ride_status(
  text, text, bigint, bigint, bigint
) to service_role;
