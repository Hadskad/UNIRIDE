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
  if nullif(pg_catalog.btrim(coalesce(p_dedupe_key, '')), '') is null
     or nullif(pg_catalog.btrim(coalesce(p_worker_id, '')), '') is null then
    return;
  end if;

  return query
  with candidate as (
    select attempts.id
      from internal.notification_attempts as attempts
     where attempts.dedupe_key = p_dedupe_key
       and (
         (
           attempts.status = 'pending'
           and attempts.available_at <= p_now
         )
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
      from candidate as c
     where attempts.id = c.id
    returning attempts.*
  )
  select *
    from claimed;
end;
$$;

revoke all on function api.claim_notification_attempt_by_dedupe_key(text,text,bigint,bigint)
from public, anon, authenticated;

grant execute on function api.claim_notification_attempt_by_dedupe_key(text,text,bigint,bigint)
to service_role;
