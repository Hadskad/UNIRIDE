alter table internal.notification_attempts
  add column if not exists apns_json jsonb not null default 'null'::jsonb,
  add column if not exists expires_at bigint;

alter table internal.notification_attempts
  drop constraint if exists notification_attempts_status_check;

alter table internal.notification_attempts
  add constraint notification_attempts_status_check
  check (status in ('pending', 'processing', 'sent', 'failed', 'expired'));

create index if not exists notification_attempts_recipient_retry_idx
  on internal.notification_attempts(recipient_id, status, expires_at, available_at);

drop function if exists api.enqueue_notification_attempt(
  text,text,text,text,text,jsonb,jsonb,jsonb,jsonb,bigint,bigint,integer
);

create or replace function api.enqueue_notification_attempt(
  p_recipient_id text,
  p_notification_type text,
  p_ride_id text,
  p_event_type text,
  p_dedupe_key text,
  p_notification_json jsonb,
  p_data_json jsonb,
  p_android_json jsonb,
  p_apns_json jsonb,
  p_target_tokens_json jsonb,
  p_expires_at bigint,
  p_available_at bigint,
  p_created_at bigint,
  p_max_attempts integer default 20
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_attempt_id uuid;
  v_status text;
begin
  if nullif(pg_catalog.btrim(coalesce(p_recipient_id, '')), '') is null
     or nullif(pg_catalog.btrim(coalesce(p_notification_type, '')), '') is null
     or nullif(pg_catalog.btrim(coalesce(p_dedupe_key, '')), '') is null then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_notification_attempt');
  end if;

  insert into internal.notification_attempts (
    recipient_id, notification_type, ride_id, event_type, dedupe_key,
    notification_json, data_json, android_json, apns_json, target_tokens_json,
    status, attempt_count, max_attempts, expires_at, available_at, created_at, updated_at
  ) values (
    p_recipient_id, p_notification_type, p_ride_id, p_event_type, p_dedupe_key,
    coalesce(p_notification_json, '{}'::jsonb),
    coalesce(p_data_json, '{}'::jsonb),
    coalesce(p_android_json, 'null'::jsonb),
    coalesce(p_apns_json, 'null'::jsonb),
    case
      when pg_catalog.jsonb_typeof(coalesce(p_target_tokens_json, '[]'::jsonb)) = 'array'
        then coalesce(p_target_tokens_json, '[]'::jsonb)
      else '[]'::jsonb
    end,
    'pending', 0, greatest(coalesce(p_max_attempts, 20), 1),
    p_expires_at, p_available_at, p_created_at, p_created_at
  )
  on conflict (dedupe_key) do nothing
  returning id, status into v_attempt_id, v_status;

  if v_attempt_id is null then
    select id, status into v_attempt_id, v_status
      from internal.notification_attempts
     where dedupe_key = p_dedupe_key;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'attemptId', v_attempt_id, 'duplicate', true, 'status', v_status
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true, 'attemptId', v_attempt_id, 'duplicate', false, 'status', 'pending'
  );
end;
$$;

create or replace function api.claim_notification_attempt_batch(
  p_worker_id text,
  p_now bigint,
  p_limit integer,
  p_processing_timeout_ms bigint default 120000
) returns setof internal.notification_attempts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_timeout_ms bigint := greatest(coalesce(p_processing_timeout_ms, 120000), 1);
begin
  update internal.notification_attempts
     set status = 'expired',
         locked_at = null,
         locked_by = null,
         lock_token = null,
         updated_at = p_now
   where status in ('pending', 'processing')
     and expires_at is not null
     and expires_at <= p_now;

  return query
  with candidates as (
    select attempts.id
      from internal.notification_attempts as attempts
     where (attempts.expires_at is null or attempts.expires_at > p_now)
       and (
         (attempts.status = 'pending' and attempts.available_at <= p_now)
         or (
           attempts.status = 'processing'
           and attempts.locked_at is not null
           and attempts.locked_at <= p_now - v_timeout_ms
         )
       )
     order by attempts.available_at asc, attempts.created_at asc
     limit greatest(coalesce(p_limit, 0), 0)
     for update skip locked
  ),
  claimed as (
    update internal.notification_attempts as attempts
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           attempt_count = attempts.attempt_count + 1,
           last_attempt_at = p_now,
           updated_at = p_now
      from candidates
     where attempts.id = candidates.id
    returning attempts.*
  )
  select * from claimed order by available_at asc, created_at asc;
end;
$$;

create or replace function api.claim_notification_attempt_by_dedupe_key(
  p_dedupe_key text,
  p_worker_id text,
  p_now bigint,
  p_processing_timeout_ms bigint default 120000
) returns setof internal.notification_attempts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_timeout_ms bigint := greatest(coalesce(p_processing_timeout_ms, 120000), 1);
begin
  update internal.notification_attempts
     set status = 'expired', updated_at = p_now
   where dedupe_key = p_dedupe_key
     and status in ('pending', 'processing')
     and expires_at is not null
     and expires_at <= p_now;

  return query
  with candidate as (
    select attempts.id
      from internal.notification_attempts as attempts
     where attempts.dedupe_key = p_dedupe_key
       and (attempts.expires_at is null or attempts.expires_at > p_now)
       and (
         (attempts.status = 'pending' and attempts.available_at <= p_now)
         or (
           attempts.status = 'processing'
           and attempts.locked_at is not null
           and attempts.locked_at <= p_now - v_timeout_ms
         )
       )
     limit 1
     for update skip locked
  ),
  claimed as (
    update internal.notification_attempts as attempts
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           attempt_count = attempts.attempt_count + 1,
           last_attempt_at = p_now,
           updated_at = p_now
      from candidate
     where attempts.id = candidate.id
    returning attempts.*
  )
  select * from claimed;
end;
$$;

create or replace function api.mark_notification_attempt_expired(
  p_attempt_id uuid,
  p_worker_id text,
  p_lock_token uuid,
  p_expired_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update internal.notification_attempts
     set status = 'expired',
         locked_at = null,
         locked_by = null,
         lock_token = null,
         updated_at = p_expired_at
   where id = p_attempt_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
  returning id into v_id;
  return pg_catalog.jsonb_build_object(
    'ok', v_id is not null,
    'attemptId', p_attempt_id
  );
end;
$$;

create or replace function api.reactivate_notification_attempts_for_recipient(
  p_recipient_id text,
  p_now bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  update internal.notification_attempts
     set status = 'pending',
         available_at = p_now,
         attempt_count = 0,
         locked_at = null,
         locked_by = null,
         lock_token = null,
         last_error = null,
         last_error_code = null,
         updated_at = p_now
   where recipient_id = p_recipient_id
     and status in ('pending', 'failed')
     and last_error_code in (
       'no_tokens',
       'messaging/registration-token-not-registered',
       'messaging/invalid-registration-token'
     )
     and (expires_at is null or expires_at > p_now);
  get diagnostics v_count = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'reactivatedCount', v_count);
end;
$$;

create table if not exists internal.scheduled_notification_jobs (
  id uuid primary key default extensions.gen_random_uuid(),
  ride_id text not null references public.rides(id) on delete cascade,
  event_type text not null check (
    event_type in ('scheduled.pickup_approaching_20m', 'scheduled.pickup_approaching_10m')
  ),
  due_at bigint not null,
  expires_at bigint not null,
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'enqueued', 'expired')
  ),
  locked_at bigint,
  locked_by text,
  lock_token uuid,
  created_at bigint not null,
  updated_at bigint not null,
  unique (ride_id, event_type)
);

create index if not exists scheduled_notification_jobs_due_idx
  on internal.scheduled_notification_jobs(status, due_at, expires_at);

grant select, insert, update, delete on internal.scheduled_notification_jobs to service_role;

create or replace function api.schedule_ride_reminder_jobs(
  p_ride_id text,
  p_scheduled_departure_at bigint,
  p_now bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_scheduled_departure_at is null or p_scheduled_departure_at <= p_now then
    return pg_catalog.jsonb_build_object('ok', true, 'scheduledCount', 0);
  end if;

  insert into internal.scheduled_notification_jobs (
    ride_id, event_type, due_at, expires_at, status, created_at, updated_at
  ) values
    (
      p_ride_id,
      'scheduled.pickup_approaching_20m',
      p_scheduled_departure_at - (20 * 60 * 1000),
      p_scheduled_departure_at - (10 * 60 * 1000),
      'pending',
      p_now,
      p_now
    ),
    (
      p_ride_id,
      'scheduled.pickup_approaching_10m',
      p_scheduled_departure_at - (10 * 60 * 1000),
      p_scheduled_departure_at,
      'pending',
      p_now,
      p_now
    )
  on conflict (ride_id, event_type) do update
    set due_at = excluded.due_at,
        expires_at = excluded.expires_at,
        status = case
          when internal.scheduled_notification_jobs.status = 'enqueued'
            then internal.scheduled_notification_jobs.status
          else 'pending'
        end,
        updated_at = excluded.updated_at;
  get diagnostics v_count = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'scheduledCount', v_count);
end;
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

insert into internal.scheduled_notification_jobs (
  ride_id, event_type, due_at, expires_at, status, created_at, updated_at
)
select rides.id,
       events.event_type,
       case
         when events.event_type = 'scheduled.pickup_approaching_20m'
           then rides.scheduled_departure_at - (20 * 60 * 1000)
         else rides.scheduled_departure_at - (10 * 60 * 1000)
       end,
       case
         when events.event_type = 'scheduled.pickup_approaching_20m'
           then rides.scheduled_departure_at - (10 * 60 * 1000)
         else rides.scheduled_departure_at
       end,
       'pending',
       (extract(epoch from pg_catalog.now()) * 1000)::bigint,
       (extract(epoch from pg_catalog.now()) * 1000)::bigint
  from public.rides as rides
 cross join (
   values
     ('scheduled.pickup_approaching_20m'),
     ('scheduled.pickup_approaching_10m')
 ) as events(event_type)
 where rides.schedule_type = 'scheduled'
   and rides.status = 'accepted'
   and rides.scheduled_departure_at is not null
   and rides.scheduled_departure_at > (extract(epoch from pg_catalog.now()) * 1000)::bigint
on conflict (ride_id, event_type) do nothing;

revoke all on function api.enqueue_notification_attempt(
  text,text,text,text,text,jsonb,jsonb,jsonb,jsonb,jsonb,bigint,bigint,bigint,integer
) from public, anon, authenticated;
revoke all on function api.mark_notification_attempt_expired(uuid,text,uuid,bigint)
  from public, anon, authenticated;
revoke all on function api.reactivate_notification_attempts_for_recipient(text,bigint)
  from public, anon, authenticated;
revoke all on function api.schedule_ride_reminder_jobs(text,bigint,bigint)
  from public, anon, authenticated;
revoke all on function api.process_due_ride_reminder_jobs(text,bigint,integer,bigint)
  from public, anon, authenticated;

grant execute on function api.enqueue_notification_attempt(
  text,text,text,text,text,jsonb,jsonb,jsonb,jsonb,jsonb,bigint,bigint,bigint,integer
) to service_role;
grant execute on function api.mark_notification_attempt_expired(uuid,text,uuid,bigint)
  to service_role;
grant execute on function api.reactivate_notification_attempts_for_recipient(text,bigint)
  to service_role;
grant execute on function api.schedule_ride_reminder_jobs(text,bigint,bigint)
  to service_role;
grant execute on function api.process_due_ride_reminder_jobs(text,bigint,integer,bigint)
  to service_role;

create or replace function api.get_notification_delivery_metrics(
  p_now bigint default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  with input as (
    select coalesce(p_now, floor(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint) as now_ms
  )
  select pg_catalog.jsonb_build_object(
    'pendingCount', count(*) filter (where attempts.status = 'pending'),
    'failedCount', count(*) filter (where attempts.status = 'failed'),
    'processingCount', count(*) filter (where attempts.status = 'processing'),
    'recentExpiredCount', count(*) filter (
      where attempts.status = 'expired'
        and attempts.updated_at >= input.now_ms - 3600000
    ),
    'readyCount', count(*) filter (
      where attempts.status in ('pending', 'failed')
        and attempts.available_at <= input.now_ms
    ),
    'oldestReadyAvailableAt', min(attempts.available_at) filter (
      where attempts.status in ('pending', 'failed')
        and attempts.available_at <= input.now_ms
    ),
    'oldestReadyAgeMs', case
      when min(attempts.available_at) filter (
        where attempts.status in ('pending', 'failed')
          and attempts.available_at <= input.now_ms
      ) is null then null
      else pg_catalog.greatest(
        0,
        input.now_ms - min(attempts.available_at) filter (
          where attempts.status in ('pending', 'failed')
            and attempts.available_at <= input.now_ms
        )
      )
    end
  )
  from internal.notification_attempts attempts
  cross join input
  group by input.now_ms;
$$;

revoke all on function api.get_notification_delivery_metrics(bigint)
  from public, anon, authenticated;
grant execute on function api.get_notification_delivery_metrics(bigint)
  to service_role;
