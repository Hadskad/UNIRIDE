alter table internal.notification_attempts
  add column if not exists target_tokens_json jsonb not null default '[]'::jsonb;

create or replace function api.enqueue_notification_attempt(
  p_recipient_id text,
  p_notification_type text,
  p_ride_id text,
  p_event_type text,
  p_dedupe_key text,
  p_notification_json jsonb,
  p_data_json jsonb,
  p_android_json jsonb,
  p_target_tokens_json jsonb,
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
  v_target_tokens jsonb :=
    case
      when jsonb_typeof(coalesce(p_target_tokens_json, '[]'::jsonb)) = 'array'
        then coalesce(p_target_tokens_json, '[]'::jsonb)
      else '[]'::jsonb
    end;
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
    target_tokens_json,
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
    v_target_tokens,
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

revoke all on function api.enqueue_notification_attempt(text,text,text,text,text,jsonb,jsonb,jsonb,jsonb,bigint,bigint,integer)
from public, anon, authenticated;

grant execute on function api.enqueue_notification_attempt(text,text,text,text,text,jsonb,jsonb,jsonb,jsonb,bigint,bigint,integer)
to service_role;
