alter table internal.outbox_events
  add column if not exists lock_token uuid;

drop function if exists api.claim_outbox_batch(text,bigint,integer);
drop function if exists api.complete_outbox_event(uuid,text,bigint);
drop function if exists api.fail_outbox_event(uuid,text,bigint,text);

create or replace function api.claim_outbox_batch(
  p_worker_id text,
  p_now bigint,
  p_limit integer,
  p_processing_timeout_ms bigint default 120000
) returns setof internal.outbox_events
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
    select e.id
      from internal.outbox_events as e
     where (
         e.status in ('pending', 'failed')
         and e.available_at <= p_now
       )
        or (
         e.status = 'processing'
         and e.locked_at is not null
         and e.locked_at <= p_now - v_timeout_ms
       )
     order by e.created_at asc
     limit p_limit
     for update skip locked
  ),
  claimed as (
    update internal.outbox_events as e
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           attempt_count = e.attempt_count + 1,
           last_error = null
      from candidates as c
     where e.id = c.id
    returning e.*
  )
  select *
    from claimed
   order by created_at asc;
end;
$$;

create or replace function api.complete_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_processed_at bigint,
  p_lock_token uuid default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  update internal.outbox_events
     set status = 'processed',
         processed_at = p_processed_at,
         locked_at = null,
         locked_by = null,
         lock_token = null
   where id = p_event_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
  returning id into v_event_id;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_claimed_by_worker',
      'eventId', p_event_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'eventId', p_event_id
  );
end;
$$;

create or replace function api.fail_outbox_event(
  p_event_id uuid,
  p_worker_id text,
  p_available_at bigint,
  p_last_error text,
  p_lock_token uuid default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_event_id uuid;
begin
  update internal.outbox_events
     set status = 'failed',
         available_at = p_available_at,
         last_error = p_last_error,
         locked_at = null,
         locked_by = null,
         lock_token = null,
         processed_at = null
   where id = p_event_id
     and status = 'processing'
     and locked_by = p_worker_id
     and lock_token = p_lock_token
  returning id into v_event_id;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_claimed_by_worker',
      'eventId', p_event_id
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'eventId', p_event_id
  );
end;
$$;

revoke all on function api.claim_outbox_batch(text,bigint,integer,bigint)
  from public, anon, authenticated;
revoke all on function api.complete_outbox_event(uuid,text,bigint,uuid)
  from public, anon, authenticated;
revoke all on function api.fail_outbox_event(uuid,text,bigint,text,uuid)
  from public, anon, authenticated;

grant execute on function api.claim_outbox_batch(text,bigint,integer,bigint)
  to service_role;
grant execute on function api.complete_outbox_event(uuid,text,bigint,uuid)
  to service_role;
grant execute on function api.fail_outbox_event(uuid,text,bigint,text,uuid)
  to service_role;
