create table if not exists internal.notification_attempts (
  id uuid primary key default extensions.gen_random_uuid(),
  recipient_id text not null,
  notification_type text not null,
  ride_id text,
  event_type text,
  dedupe_key text not null unique,
  notification_json jsonb not null default '{}'::jsonb,
  data_json jsonb not null default '{}'::jsonb,
  android_json jsonb not null default 'null'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed')),
  attempt_count integer not null default 0,
  max_attempts integer not null default 5,
  available_at bigint not null,
  locked_at bigint,
  locked_by text,
  lock_token uuid,
  last_error text,
  last_error_code text,
  last_attempt_at bigint,
  sent_at bigint,
  created_at bigint not null,
  updated_at bigint not null
);

create index if not exists notification_attempts_status_available_created_idx
  on internal.notification_attempts(status, available_at, created_at);

create index if not exists notification_attempts_processing_locked_created_idx
  on internal.notification_attempts(locked_at, created_at)
  where status = 'processing';

create index if not exists notification_attempts_ride_idx
  on internal.notification_attempts(ride_id, created_at desc);

grant select, insert, update, delete on internal.notification_attempts to service_role;

create or replace function api.enqueue_notification_attempt(
  p_recipient_id text,
  p_notification_type text,
  p_ride_id text,
  p_event_type text,
  p_dedupe_key text,
  p_notification_json jsonb,
  p_data_json jsonb,
  p_android_json jsonb,
  p_available_at bigint,
  p_created_at bigint,
  p_max_attempts integer default 5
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
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'invalid_notification_attempt'
    );
  end if;

  insert into internal.notification_attempts (
    recipient_id,
    notification_type,
    ride_id,
    event_type,
    dedupe_key,
    notification_json,
    data_json,
    android_json,
    status,
    attempt_count,
    max_attempts,
    available_at,
    created_at,
    updated_at
  ) values (
    p_recipient_id,
    p_notification_type,
    p_ride_id,
    p_event_type,
    p_dedupe_key,
    coalesce(p_notification_json, '{}'::jsonb),
    coalesce(p_data_json, '{}'::jsonb),
    coalesce(p_android_json, 'null'::jsonb),
    'pending',
    0,
    greatest(coalesce(p_max_attempts, 5), 1),
    p_available_at,
    p_created_at,
    p_created_at
  )
  on conflict (dedupe_key) do nothing
  returning id, status into v_attempt_id, v_status;

  if v_attempt_id is null then
    select id, status
      into v_attempt_id, v_status
      from internal.notification_attempts
     where dedupe_key = p_dedupe_key;

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'attemptId', v_attempt_id,
      'duplicate', true,
      'status', v_status
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'attemptId', v_attempt_id,
    'duplicate', false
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
  if p_limit is null or p_limit <= 0 then
    return;
  end if;

  return query
  with candidates as (
    select attempts.id
      from internal.notification_attempts as attempts
     where (
         attempts.status = 'pending'
         and attempts.available_at <= p_now
       )
        or (
         attempts.status = 'processing'
         and attempts.locked_at is not null
         and attempts.locked_at <= p_now - v_timeout_ms
       )
     order by attempts.available_at asc, attempts.created_at asc
     limit p_limit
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
      from candidates as c
     where attempts.id = c.id
    returning attempts.*
  )
  select *
    from claimed
   order by available_at asc, created_at asc;
end;
$$;

create or replace function api.mark_notification_attempt_sent(
  p_attempt_id uuid,
  p_worker_id text,
  p_lock_token uuid,
  p_sent_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_attempt_id uuid;
begin
  update internal.notification_attempts
     set status = 'sent',
         locked_at = null,
         locked_by = null,
         lock_token = null,
         last_error = null,
         last_error_code = null,
         sent_at = p_sent_at,
         updated_at = p_sent_at
   where id = p_attempt_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
  returning id into v_attempt_id;

  if v_attempt_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_claimed_by_worker', 'attemptId', p_attempt_id);
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'attemptId', p_attempt_id);
end;
$$;

create or replace function api.schedule_notification_attempt_retry(
  p_attempt_id uuid,
  p_worker_id text,
  p_lock_token uuid,
  p_available_at bigint,
  p_last_error text,
  p_last_error_code text,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_attempt_id uuid;
begin
  update internal.notification_attempts
     set status = 'pending',
         available_at = p_available_at,
         locked_at = null,
         locked_by = null,
         lock_token = null,
         last_error = p_last_error,
         last_error_code = p_last_error_code,
         updated_at = p_updated_at
   where id = p_attempt_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
     and attempt_count < max_attempts
  returning id into v_attempt_id;

  if v_attempt_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_retryable_or_not_claimed', 'attemptId', p_attempt_id);
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'attemptId', p_attempt_id);
end;
$$;

create or replace function api.mark_notification_attempt_failed(
  p_attempt_id uuid,
  p_worker_id text,
  p_lock_token uuid,
  p_last_error text,
  p_last_error_code text,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_attempt_id uuid;
begin
  update internal.notification_attempts
     set status = 'failed',
         locked_at = null,
         locked_by = null,
         lock_token = null,
         last_error = p_last_error,
         last_error_code = p_last_error_code,
         updated_at = p_updated_at
   where id = p_attempt_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
  returning id into v_attempt_id;

  if v_attempt_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_claimed_by_worker', 'attemptId', p_attempt_id);
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'attemptId', p_attempt_id);
end;
$$;

create or replace function api.get_notification_attempt_by_dedupe_key(
  p_dedupe_key text
) returns setof internal.notification_attempts
language sql
security invoker
set search_path = ''
as $$
  select *
    from internal.notification_attempts
   where dedupe_key = p_dedupe_key
   limit 1;
$$;

revoke all on function api.enqueue_notification_attempt(text,text,text,text,text,jsonb,jsonb,jsonb,bigint,bigint,integer)
from public, anon, authenticated;
revoke all on function api.claim_notification_attempt_batch(text,bigint,integer,bigint)
from public, anon, authenticated;
revoke all on function api.mark_notification_attempt_sent(uuid,text,uuid,bigint)
from public, anon, authenticated;
revoke all on function api.schedule_notification_attempt_retry(uuid,text,uuid,bigint,text,text,bigint)
from public, anon, authenticated;
revoke all on function api.mark_notification_attempt_failed(uuid,text,uuid,text,text,bigint)
from public, anon, authenticated;
revoke all on function api.get_notification_attempt_by_dedupe_key(text)
from public, anon, authenticated;

grant execute on function api.enqueue_notification_attempt(text,text,text,text,text,jsonb,jsonb,jsonb,bigint,bigint,integer)
to service_role;
grant execute on function api.claim_notification_attempt_batch(text,bigint,integer,bigint)
to service_role;
grant execute on function api.mark_notification_attempt_sent(uuid,text,uuid,bigint)
to service_role;
grant execute on function api.schedule_notification_attempt_retry(uuid,text,uuid,bigint,text,text,bigint)
to service_role;
grant execute on function api.mark_notification_attempt_failed(uuid,text,uuid,text,text,bigint)
to service_role;
grant execute on function api.get_notification_attempt_by_dedupe_key(text)
to service_role;
