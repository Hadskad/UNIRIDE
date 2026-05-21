create index if not exists outbox_events_processed_retention_idx
  on internal.outbox_events(processed_at, id)
  where status = 'processed'
    and processed_at is not null;

create or replace function api.purge_processed_outbox_events(
  p_before bigint,
  p_limit integer default 1000
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_requested_limit integer := coalesce(p_limit, 1000);
  v_limit integer;
  v_deleted_count integer := 0;
begin
  if p_before is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'before_required',
      'deletedCount', 0
    );
  end if;

  if v_requested_limit < 1 then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'invalid_limit',
      'deletedCount', 0
    );
  end if;

  v_limit := least(v_requested_limit, 5000);

  with candidates as (
    select e.id
      from internal.outbox_events as e
     where e.status = 'processed'
       and e.processed_at is not null
       and e.processed_at < p_before
     order by e.processed_at asc, e.id asc
     limit v_limit
     for update skip locked
  ),
  deleted as (
    delete from internal.outbox_events as e
      using candidates
     where e.id = candidates.id
    returning e.id
  )
  select count(*)::integer
    into v_deleted_count
    from deleted;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'deletedCount', coalesce(v_deleted_count, 0),
    'before', p_before,
    'limit', v_limit
  );
end;
$$;

revoke all on function api.purge_processed_outbox_events(bigint, integer)
  from public, anon, authenticated;

grant execute on function api.purge_processed_outbox_events(bigint, integer)
  to service_role;
