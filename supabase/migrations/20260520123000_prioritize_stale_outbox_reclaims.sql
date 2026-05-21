create index if not exists outbox_events_processing_locked_created_idx
  on internal.outbox_events(locked_at, created_at)
  where status = 'processing';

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
  v_limit integer := greatest(coalesce(p_limit, 0), 0);
  v_timeout_ms bigint := greatest(coalesce(p_processing_timeout_ms, 120000), 1);
begin
  if v_limit <= 0 then
    return;
  end if;

  return query
  with stale_candidates as (
    select e.id
      from internal.outbox_events as e
     where e.status = 'processing'
       and e.locked_at is not null
       and e.locked_at <= p_now - v_timeout_ms
     order by e.locked_at asc, e.created_at asc
     limit v_limit
     for update skip locked
  ),
  stale_claimed as (
    update internal.outbox_events as e
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           attempt_count = e.attempt_count + 1,
           last_error = null
      from stale_candidates as c
     where e.id = c.id
    returning e.*
  ),
  ready_candidates as (
    select e.id
      from internal.outbox_events as e
     where e.status in ('pending', 'failed')
       and e.available_at <= p_now
     order by e.created_at asc
     limit greatest(v_limit - (select count(*)::integer from stale_claimed), 0)
     for update skip locked
  ),
  ready_claimed as (
    update internal.outbox_events as e
       set status = 'processing',
           locked_at = p_now,
           locked_by = p_worker_id,
           lock_token = extensions.gen_random_uuid(),
           attempt_count = e.attempt_count + 1,
           last_error = null
      from ready_candidates as c
     where e.id = c.id
    returning e.*
  ),
  combined as (
    select 0 as claim_priority, stale_claimed.*
      from stale_claimed
    union all
    select 1 as claim_priority, ready_claimed.*
      from ready_claimed
  )
  select
    id,
    aggregate_type,
    aggregate_id,
    event_type,
    payload_json,
    dedupe_key,
    status,
    attempt_count,
    available_at,
    locked_at,
    locked_by,
    last_error,
    created_at,
    processed_at,
    lock_token
  from combined
  order by claim_priority asc, created_at asc;
end;
$$;

revoke all on function api.claim_outbox_batch(text,bigint,integer,bigint)
  from public, anon, authenticated;
grant execute on function api.claim_outbox_batch(text,bigint,integer,bigint)
  to service_role;
