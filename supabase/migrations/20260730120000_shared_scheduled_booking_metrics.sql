create table if not exists internal.shared_scheduled_booking_attempts (
  id uuid primary key default extensions.gen_random_uuid(),
  request_id text not null,
  student_id text,
  ride_id text,
  passenger_id uuid,
  attempted_at bigint not null,
  scheduled_departure_at bigint not null,
  outcome text not null check (outcome in ('admitted', 'batch_full')),
  grouped_at bigint,
  matching_failed_at bigint,
  cancelled_before_grouping_at bigint,
  completed_at bigint,
  created_at bigint not null,
  updated_at bigint not null,
  check (
    (outcome = 'admitted' and ride_id is not null and passenger_id is not null)
    or
    (outcome = 'batch_full' and ride_id is null and passenger_id is null)
  )
);

create index if not exists shared_scheduled_attempts_attempted_idx
  on internal.shared_scheduled_booking_attempts(attempted_at desc);

create index if not exists shared_scheduled_attempts_outcome_attempted_idx
  on internal.shared_scheduled_booking_attempts(outcome, attempted_at desc);

create index if not exists shared_scheduled_attempts_ride_idx
  on internal.shared_scheduled_booking_attempts(ride_id)
  where ride_id is not null;

create index if not exists shared_scheduled_attempts_passenger_idx
  on internal.shared_scheduled_booking_attempts(passenger_id)
  where passenger_id is not null;

create table if not exists internal.shared_scheduled_metrics_metadata (
  singleton boolean primary key default true check (singleton),
  tracking_complete_from bigint not null,
  updated_at bigint not null
);

insert into internal.shared_scheduled_metrics_metadata (
  singleton,
  tracking_complete_from,
  updated_at
) values (
  true,
  (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint,
  (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
)
on conflict (singleton) do nothing;

alter function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text, text,
  integer, integer, bigint, bigint, integer, integer, integer, text, text,
  bigint, bigint, bigint, text, integer, integer
) rename to create_ride_request_without_metrics;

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
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
  v_result_ride_id text;
  v_passenger_id uuid;
  v_attempted_at bigint := coalesce(
    p_created_at,
    (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
  );
  v_updated_at bigint := coalesce(p_updated_at, v_attempted_at);
  v_grouped_at bigint;
begin
  v_result := api.create_ride_request_without_metrics(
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
    p_scheduled_dispatch_lead_minutes
  );

  if p_ride_type = 'shared'
     and p_schedule_type = 'scheduled'
     and p_scheduled_departure_at is not null then
    if coalesce((v_result->>'ok')::boolean, false) then
      v_result_ride_id := nullif(pg_catalog.btrim(v_result->>'rideId'), '');

      select passenger.id
        into v_passenger_id
        from public.ride_passengers as passenger
       where passenger.ride_id = v_result_ride_id
         and passenger.student_id is not distinct from p_student_id
       order by passenger.created_at desc, passenger.id desc
       limit 1;

      if v_result_ride_id is null or v_passenger_id is null then
        raise exception 'Admitted shared scheduled request is missing passenger evidence.';
      end if;

      if coalesce(v_result->>'status', '') in (
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'picked_up',
        'in_progress',
        'completed'
      ) then
        v_grouped_at := v_updated_at;
      end if;

      insert into internal.shared_scheduled_booking_attempts (
        request_id,
        student_id,
        ride_id,
        passenger_id,
        attempted_at,
        scheduled_departure_at,
        outcome,
        grouped_at,
        created_at,
        updated_at
      ) values (
        p_ride_id,
        p_student_id,
        v_result_ride_id,
        v_passenger_id,
        v_attempted_at,
        p_scheduled_departure_at,
        'admitted',
        v_grouped_at,
        v_attempted_at,
        v_updated_at
      );
    elsif v_result->>'reason' = 'scheduled_batch_full' then
      insert into internal.shared_scheduled_booking_attempts (
        request_id,
        student_id,
        attempted_at,
        scheduled_departure_at,
        outcome,
        created_at,
        updated_at
      ) values (
        p_ride_id,
        p_student_id,
        v_attempted_at,
        p_scheduled_departure_at,
        'batch_full',
        v_attempted_at,
        v_updated_at
      );
    end if;
  end if;

  return v_result;
end;
$$;

create or replace function internal.capture_shared_scheduled_ride_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition_at bigint := coalesce(
    new.updated_at,
    (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
  );
begin
  if new.status = 'scheduled_confirmed'
     and old.status is distinct from 'scheduled_confirmed' then
    update internal.shared_scheduled_booking_attempts
       set grouped_at = coalesce(grouped_at, v_transition_at),
           updated_at = greatest(updated_at, v_transition_at)
     where ride_id = new.id
       and outcome = 'admitted'
       and cancelled_before_grouping_at is null;
  end if;

  if new.student_status_detail = 'matching_failed'
     and old.student_status_detail is distinct from 'matching_failed' then
    update internal.shared_scheduled_booking_attempts
       set matching_failed_at = coalesce(matching_failed_at, v_transition_at),
           updated_at = greatest(updated_at, v_transition_at)
     where ride_id = new.id
       and outcome = 'admitted'
       and grouped_at is null;
  end if;

  return new;
end;
$$;

drop trigger if exists capture_shared_scheduled_ride_metrics on public.rides;
create trigger capture_shared_scheduled_ride_metrics
after update of status, student_status_detail, updated_at
on public.rides
for each row
execute function internal.capture_shared_scheduled_ride_metrics();

create or replace function internal.capture_shared_scheduled_passenger_metrics()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition_at bigint := coalesce(
    new.updated_at,
    (extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint
  );
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    update internal.shared_scheduled_booking_attempts
       set completed_at = coalesce(completed_at, v_transition_at),
           updated_at = greatest(updated_at, v_transition_at)
     where passenger_id = new.id
       and outcome = 'admitted';
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update internal.shared_scheduled_booking_attempts
       set cancelled_before_grouping_at = coalesce(
             cancelled_before_grouping_at,
             v_transition_at
           ),
           updated_at = greatest(updated_at, v_transition_at)
     where passenger_id = new.id
       and outcome = 'admitted'
       and grouped_at is null;
  end if;

  return new;
end;
$$;

drop trigger if exists capture_shared_scheduled_passenger_metrics
  on public.ride_passengers;
create trigger capture_shared_scheduled_passenger_metrics
after update of status, updated_at
on public.ride_passengers
for each row
execute function internal.capture_shared_scheduled_passenger_metrics();

create or replace function api.get_shared_scheduled_booking_metrics(
  p_from bigint,
  p_to bigint,
  p_as_of bigint
) returns table (
  total_ride_requests bigint,
  served_count bigint,
  grouped_count bigint,
  grouping_failure_count bigint,
  batch_full_error_count bigint,
  not_grouped_count bigint,
  tracking_complete_from bigint,
  effective_from bigint,
  coverage_complete boolean,
  calculated_at bigint
)
language sql
security definer
set search_path = ''
as $$
  with metadata as (
    select m.tracking_complete_from
      from internal.shared_scheduled_metrics_metadata as m
     where m.singleton = true
  ),
  bounds as (
    select
      metadata.tracking_complete_from,
      greatest(p_from, metadata.tracking_complete_from) as effective_from
    from metadata
  ),
  counts as (
    select
      count(*)::bigint as total_ride_requests,
      count(*) filter (where attempt.completed_at is not null)::bigint
        as served_count,
      count(*) filter (where attempt.grouped_at is not null)::bigint
        as grouped_count,
      count(*) filter (
        where attempt.outcome = 'admitted'
          and attempt.grouped_at is null
          and attempt.cancelled_before_grouping_at is null
          and (
            attempt.matching_failed_at is not null
            or attempt.scheduled_departure_at <= p_as_of
          )
      )::bigint as grouping_failure_count,
      count(*) filter (where attempt.outcome = 'batch_full')::bigint
        as batch_full_error_count
    from internal.shared_scheduled_booking_attempts as attempt
    cross join bounds
    where attempt.attempted_at >= bounds.effective_from
      and attempt.attempted_at < p_to
  )
  select
    counts.total_ride_requests,
    counts.served_count,
    counts.grouped_count,
    counts.grouping_failure_count,
    counts.batch_full_error_count,
    counts.total_ride_requests - counts.grouped_count as not_grouped_count,
    bounds.tracking_complete_from,
    bounds.effective_from,
    p_from >= bounds.tracking_complete_from as coverage_complete,
    p_as_of as calculated_at
  from counts
  cross join bounds;
$$;

revoke all on table internal.shared_scheduled_booking_attempts
  from public, anon, authenticated;
revoke all on table internal.shared_scheduled_metrics_metadata
  from public, anon, authenticated;
revoke all on function api.create_ride_request_without_metrics(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text, text,
  integer, integer, bigint, bigint, integer, integer, integer, text, text,
  bigint, bigint, bigint, text, integer, integer
) from public, anon, authenticated, service_role;
revoke all on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text, text,
  integer, integer, bigint, bigint, integer, integer, integer, text, text,
  bigint, bigint, bigint, text, integer, integer
) from public, anon, authenticated;
revoke all on function api.get_shared_scheduled_booking_metrics(bigint, bigint, bigint)
  from public, anon, authenticated;

grant execute on function api.create_ride_request(
  text, text, text, double precision, double precision, text,
  double precision, double precision, text, text, text, text, text, text,
  integer, integer, bigint, bigint, integer, integer, integer, text, text,
  bigint, bigint, bigint, text, integer, integer
) to service_role;
grant execute on function api.get_shared_scheduled_booking_metrics(bigint, bigint, bigint)
  to service_role;
