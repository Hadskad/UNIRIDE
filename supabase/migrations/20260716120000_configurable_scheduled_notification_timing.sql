insert into public.app_config (key, value_text, value_int, updated_at) values
  (
    'shared_scheduled_pickup_reminder_lead_minutes',
    null,
    30,
    (extract(epoch from pg_catalog.now()) * 1000)::bigint
  ),
  (
    'shared_scheduled_final_reminder_lead_minutes',
    null,
    10,
    (extract(epoch from pg_catalog.now()) * 1000)::bigint
  ),
  (
    'shared_scheduled_matching_failure_lead_minutes',
    null,
    30,
    (extract(epoch from pg_catalog.now()) * 1000)::bigint
  ),
  (
    'shared_scheduled_driver_assignment_failure_lead_minutes',
    null,
    30,
    (extract(epoch from pg_catalog.now()) * 1000)::bigint
  ),
  (
    'shared_scheduled_keep_waiting_end_lead_minutes',
    null,
    20,
    (extract(epoch from pg_catalog.now()) * 1000)::bigint
  )
on conflict (key) do nothing;

alter table internal.scheduled_notification_jobs
  add column if not exists lead_minutes integer;

update internal.scheduled_notification_jobs
   set lead_minutes = case
     when event_type = 'scheduled.pickup_approaching_20m' then 20
     else 10
   end
 where lead_minutes is null;

alter table internal.scheduled_notification_jobs
  alter column lead_minutes set not null;

alter table internal.scheduled_notification_jobs
  drop constraint if exists scheduled_notification_jobs_lead_minutes_check;

alter table internal.scheduled_notification_jobs
  add constraint scheduled_notification_jobs_lead_minutes_check
  check (lead_minutes between 1 and 1440);

-- Move only future, unclaimed early-reminder jobs to T-30. Jobs that are already
-- processing or enqueued retain their original schedule and delivery metadata.
with input as (
  select floor(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint as now_ms
)
update internal.scheduled_notification_jobs as jobs
   set due_at = rides.scheduled_departure_at - (30 * 60 * 1000),
       expires_at = rides.scheduled_departure_at - (10 * 60 * 1000),
       lead_minutes = 30,
       updated_at = input.now_ms
  from public.rides as rides
  cross join input
 where jobs.ride_id = rides.id
   and jobs.event_type = 'scheduled.pickup_approaching_20m'
   and jobs.status = 'pending'
   and rides.scheduled_departure_at - (30 * 60 * 1000) > input.now_ms;

create or replace function api.schedule_ride_reminder_jobs(
  p_ride_id text,
  p_scheduled_departure_at bigint,
  p_now bigint,
  p_pickup_reminder_lead_minutes integer,
  p_final_reminder_lead_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
  v_final_lead integer := least(1439, greatest(1, coalesce(p_final_reminder_lead_minutes, 10)));
  v_pickup_lead integer;
begin
  v_pickup_lead := least(
    1440,
    greatest(v_final_lead + 1, coalesce(p_pickup_reminder_lead_minutes, 30))
  );

  if p_scheduled_departure_at is null or p_scheduled_departure_at <= p_now then
    return pg_catalog.jsonb_build_object('ok', true, 'scheduledCount', 0);
  end if;

  insert into internal.scheduled_notification_jobs (
    ride_id, event_type, due_at, expires_at, lead_minutes,
    status, created_at, updated_at
  ) values
    (
      p_ride_id,
      'scheduled.pickup_approaching_20m',
      p_scheduled_departure_at - (v_pickup_lead * 60 * 1000),
      p_scheduled_departure_at - (v_final_lead * 60 * 1000),
      v_pickup_lead,
      'pending',
      p_now,
      p_now
    ),
    (
      p_ride_id,
      'scheduled.pickup_approaching_10m',
      p_scheduled_departure_at - (v_final_lead * 60 * 1000),
      p_scheduled_departure_at,
      v_final_lead,
      'pending',
      p_now,
      p_now
    )
  on conflict (ride_id, event_type) do update
    set due_at = excluded.due_at,
        expires_at = excluded.expires_at,
        lead_minutes = excluded.lead_minutes,
        updated_at = excluded.updated_at
    where internal.scheduled_notification_jobs.status = 'pending';

  get diagnostics v_count = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'scheduledCount', v_count);
end;
$$;

-- Rolling-deploy compatibility: older workers retain the old RPC signature,
-- but receive the new production defaults.
create or replace function api.schedule_ride_reminder_jobs(
  p_ride_id text,
  p_scheduled_departure_at bigint,
  p_now bigint
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select api.schedule_ride_reminder_jobs(
    p_ride_id,
    p_scheduled_departure_at,
    p_now,
    30,
    10
  );
$$;

create or replace function api.process_due_ride_reminder_jobs(
  p_worker_id text,
  p_now bigint,
  p_limit integer default 100,
  p_processing_timeout_ms bigint default 120000
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job internal.scheduled_notification_jobs%rowtype;
  v_ride public.rides%rowtype;
  v_enqueued integer := 0;
  v_expired integer := 0;
  v_detail text;
  v_outbox_event text;
  v_dedupe text;
begin
  update internal.scheduled_notification_jobs
     set status = 'expired', updated_at = p_now
   where status in ('pending', 'processing')
     and expires_at <= p_now;
  get diagnostics v_expired = row_count;

  for v_job in
    with due as (
      select jobs.id
        from internal.scheduled_notification_jobs as jobs
       where jobs.due_at <= p_now
         and jobs.expires_at > p_now
         and (
           jobs.status = 'pending'
           or (
             jobs.status = 'processing'
             and jobs.locked_at <= p_now - greatest(p_processing_timeout_ms, 1)
           )
         )
       order by jobs.due_at asc
       limit least(500, greatest(coalesce(p_limit, 100), 1))
       for update skip locked
    )
    update internal.scheduled_notification_jobs as jobs
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           updated_at = p_now
      from due
     where jobs.id = due.id
    returning jobs.*
  loop
    select * into v_ride from public.rides where id = v_job.ride_id for update;
    if v_ride.id is null
       or v_ride.schedule_type <> 'scheduled'
       or v_ride.status <> 'accepted' then
      update internal.scheduled_notification_jobs
         set status = 'expired', updated_at = p_now
       where id = v_job.id;
      v_expired := v_expired + 1;
      continue;
    end if;

    if v_job.event_type = 'scheduled.pickup_approaching_20m' then
      v_detail := 'pickup_approaching_20m';
      v_outbox_event := 'ride.pickup_approaching_20m';
    else
      v_detail := 'pickup_approaching_10m';
      v_outbox_event := 'ride.pickup_approaching_10m';
    end if;

    update public.rides
       set student_status_detail = v_detail,
           updated_at = p_now,
           ride_state_version = ride_state_version + 1
     where id = v_job.ride_id
       and coalesce(student_status_detail, '') <> v_detail;

    v_dedupe := 'ride.' || v_job.event_type || ':' || v_job.ride_id;
    perform internal.enqueue_outbox_event(
      'ride',
      v_job.ride_id,
      v_outbox_event,
      pg_catalog.jsonb_build_object(
        'rideId', v_job.ride_id,
        'scheduledEvent', v_job.event_type,
        'studentStatusDetail', v_detail,
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'reminderLeadMinutes', v_job.lead_minutes,
        'notificationExpiresAt', v_job.expires_at,
        'updatedAt', p_now
      ),
      v_dedupe,
      p_now,
      p_now
    );

    update internal.scheduled_notification_jobs
       set status = 'enqueued',
           locked_at = null,
           locked_by = null,
           lock_token = null,
           updated_at = p_now
     where id = v_job.id;
    v_enqueued := v_enqueued + 1;
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'enqueuedCount', v_enqueued,
    'expiredCount', v_expired
  );
end;
$$;

create or replace function api.advance_scheduled_ride_lifecycle(
  p_now bigint,
  p_limit integer,
  p_scheduled_batch_capacity integer,
  p_scheduled_dispatch_lead_minutes integer,
  p_pickup_reminder_lead_minutes integer,
  p_final_reminder_lead_minutes integer,
  p_matching_failure_lead_minutes integer,
  p_driver_assignment_failure_lead_minutes integer,
  p_keep_waiting_end_lead_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 100)));
  v_claimed_count integer := 0;
  v_enqueued_count integer := 0;
  v_duplicate_count integer := 0;
  v_matching_failed_count integer := 0;
  v_driver_failed_count integer := 0;
  v_keep_waiting_closed_count integer := 0;
  v_ride_ids text[] := array[]::text[];
  v_now bigint := coalesce(p_now, (extract(epoch from pg_catalog.now()) * 1000)::bigint);
  v_dispatch_lead_minutes integer := greatest(2, coalesce(p_scheduled_dispatch_lead_minutes, 60));
  v_matching_failure_lead_minutes integer;
  v_driver_failure_lead_minutes integer;
  v_keep_waiting_end_lead_minutes integer;
  v_dedupe_key text;
begin
  v_matching_failure_lead_minutes := least(
    v_dispatch_lead_minutes,
    greatest(1, coalesce(p_matching_failure_lead_minutes, 30))
  );
  v_driver_failure_lead_minutes := least(
    v_dispatch_lead_minutes,
    greatest(1, coalesce(p_driver_assignment_failure_lead_minutes, 30))
  );
  v_keep_waiting_end_lead_minutes := least(
    v_driver_failure_lead_minutes,
    greatest(1, coalesce(p_keep_waiting_end_lead_minutes, 20))
  );

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status = 'waiting_for_match'
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at
               - (v_matching_failure_lead_minutes * 60 * 1000) <= v_now
         and coalesce(rides.student_status_detail, '') <> 'matching_failed'
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'matching_failed',
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           keep_waiting_closed_at = null,
           suggested_alternatives = internal.shared_scheduled_batch_alternatives(
             rides.pickup_id,
             rides.destination_id,
             rides.scheduled_date,
             rides.scheduled_departure_at,
             greatest(1, coalesce(rides.seat_count, 1)),
             greatest(
               greatest(1, coalesce(rides.seat_capacity, 1)),
               coalesce(
                 p_scheduled_batch_capacity,
                 greatest(1, coalesce(rides.seat_capacity, 1)) * 10
               )
             ),
             greatest(1, coalesce(rides.seat_capacity, 1)),
             greatest(
               1,
               floor(
                 greatest(
                   greatest(1, coalesce(rides.seat_capacity, 1)),
                   coalesce(
                     p_scheduled_batch_capacity,
                     greatest(1, coalesce(rides.seat_capacity, 1)) * 10
                   )
                 )::numeric / greatest(1, coalesce(rides.seat_capacity, 1))
               )::integer
             ),
             v_dispatch_lead_minutes,
             3
           ),
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'matching_failed'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_matching_failed_count := v_matching_failed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.matching_failed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.matching_failed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.matching_failed',
        'studentStatusDetail', 'matching_failed',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'suggestedAlternatives', coalesce(v_ride.suggested_alternatives, '[]'::jsonb),
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status in ('scheduled_dispatching', 'waiting')
         and rides.scheduled_departure_at is not null
         and rides.scheduled_departure_at
               - (v_driver_failure_lead_minutes * 60 * 1000) <= v_now
         and coalesce(rides.student_status_detail, '') <> 'driver_assignment_failed'
       order by rides.scheduled_departure_at asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set student_status_detail = 'driver_assignment_failed',
           driver_assignment_failure_started_at = rides.scheduled_departure_at
             - (v_driver_failure_lead_minutes * 60 * 1000),
           keep_waiting_until = rides.scheduled_departure_at
             - (v_keep_waiting_end_lead_minutes * 60 * 1000),
           keep_waiting_closed_at = null,
           suggested_alternatives = internal.shared_scheduled_batch_alternatives(
             rides.pickup_id,
             rides.destination_id,
             rides.scheduled_date,
             rides.scheduled_departure_at,
             greatest(1, coalesce(rides.seat_count, 1)),
             greatest(
               greatest(1, coalesce(rides.seat_capacity, 1)),
               coalesce(
                 p_scheduled_batch_capacity,
                 greatest(1, coalesce(rides.seat_capacity, 1)) * 10
               )
             ),
             greatest(1, coalesce(rides.seat_capacity, 1)),
             greatest(
               1,
               floor(
                 greatest(
                   greatest(1, coalesce(rides.seat_capacity, 1)),
                   coalesce(
                     p_scheduled_batch_capacity,
                     greatest(1, coalesce(rides.seat_capacity, 1)) * 10
                   )
                 )::numeric / greatest(1, coalesce(rides.seat_capacity, 1))
               )::integer
             ),
             v_dispatch_lead_minutes,
             3
           ),
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and coalesce(rides.student_status_detail, '') <> 'driver_assignment_failed'
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_driver_failed_count := v_driver_failed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.driver_assignment_failed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.driver_assignment_failed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'scheduledEvent', 'scheduled.driver_assignment_failed',
        'studentStatusDetail', 'driver_assignment_failed',
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'suggestedAlternatives', coalesce(v_ride.suggested_alternatives, '[]'::jsonb),
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  for v_ride in
    with due as (
      select rides.*
        from public.rides as rides
       where rides.ride_type = 'shared'
         and rides.schedule_type = 'scheduled'
         and rides.status in ('scheduled_dispatching', 'waiting')
         and rides.student_status_detail = 'driver_assignment_failed'
         and rides.keep_waiting_until is not null
         and rides.keep_waiting_until <= v_now
         and rides.keep_waiting_closed_at is null
       order by rides.keep_waiting_until asc, rides.updated_at asc, rides.created_at asc
       limit v_limit
       for update skip locked
    )
    update public.rides as rides
       set keep_waiting_closed_at = v_now,
           updated_at = v_now,
           ride_state_version = ride_state_version + 1
      from due
     where rides.id = due.id
       and rides.status = due.status
       and rides.keep_waiting_closed_at is null
    returning rides.*
  loop
    v_claimed_count := v_claimed_count + 1;
    v_keep_waiting_closed_count := v_keep_waiting_closed_count + 1;
    v_ride_ids := pg_catalog.array_append(v_ride_ids, v_ride.id);
    v_dedupe_key := 'ride.scheduled.keep_waiting_closed:' || v_ride.id;
    if exists (select 1 from internal.outbox_events where dedupe_key = v_dedupe_key) then
      v_duplicate_count := v_duplicate_count + 1;
    else
      v_enqueued_count := v_enqueued_count + 1;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      v_ride.id,
      'ride.keep_waiting_window_closed',
      pg_catalog.jsonb_build_object(
        'rideId', v_ride.id,
        'studentStatusDetail', 'driver_assignment_failed',
        'keepWaitingClosedAt', v_now,
        'scheduledDepartureAt', v_ride.scheduled_departure_at,
        'updatedAt', v_now
      ),
      v_dedupe_key,
      v_now,
      v_now
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'claimedCount', v_claimed_count,
    'enqueuedCount', v_enqueued_count,
    'duplicateCount', v_duplicate_count,
    'pickupApproaching20mCount', 0,
    'pickupApproaching10mCount', 0,
    'matchingFailedCount', v_matching_failed_count,
    'driverAssignmentFailedCount', v_driver_failed_count,
    'keepWaitingClosedCount', v_keep_waiting_closed_count,
    'rideIds', v_ride_ids
  );
end;
$$;

-- Rolling-deploy compatibility for workers using the previous four-argument RPC.
create or replace function api.advance_scheduled_ride_lifecycle(
  p_now bigint,
  p_limit integer default 100,
  p_scheduled_batch_capacity integer default null,
  p_scheduled_dispatch_lead_minutes integer default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select api.advance_scheduled_ride_lifecycle(
    p_now,
    p_limit,
    p_scheduled_batch_capacity,
    p_scheduled_dispatch_lead_minutes,
    30,
    10,
    30,
    30,
    20
  );
$$;

revoke all on function api.schedule_ride_reminder_jobs(text,bigint,bigint,integer,integer)
  from public, anon, authenticated;
grant execute on function api.schedule_ride_reminder_jobs(text,bigint,bigint,integer,integer)
  to service_role;

revoke all on function api.advance_scheduled_ride_lifecycle(
  bigint,integer,integer,integer,integer,integer,integer,integer,integer
) from public, anon, authenticated;
grant execute on function api.advance_scheduled_ride_lifecycle(
  bigint,integer,integer,integer,integer,integer,integer,integer,integer
) to service_role;
