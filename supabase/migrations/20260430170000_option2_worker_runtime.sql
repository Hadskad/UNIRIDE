create table if not exists internal.worker_runtime_status (
  worker_id text primary key,
  release_env text not null,
  status text not null check (
    status in ('starting', 'running', 'disabled', 'stopping', 'stopped', 'error')
  ),
  processing_enabled boolean not null default false,
  started_at bigint not null,
  last_heartbeat_at bigint,
  last_claim_at bigint,
  last_claimed_count integer,
  last_processed_event_at bigint,
  last_processed_event_id text,
  last_processed_event_type text,
  last_reconcile_at bigint,
  last_reconcile_due_count integer,
  last_reconcile_enqueued_count integer,
  last_error_at bigint,
  last_error text,
  stop_requested_at bigint,
  stopped_at bigint,
  updated_at bigint not null
);

create index if not exists worker_runtime_status_updated_idx
  on internal.worker_runtime_status(updated_at desc);

create index if not exists worker_runtime_status_heartbeat_idx
  on internal.worker_runtime_status(last_heartbeat_at desc);

create or replace function api.check_system_health()
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'ok', true,
    'dbTimestamp', (extract(epoch from pg_catalog.statement_timestamp()) * 1000)::bigint
  );
$$;

create or replace function api.get_outbox_runtime_metrics(
  p_now bigint
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  with summary as (
    select
      count(*) filter (where status = 'pending')::integer as pending_count,
      count(*) filter (where status = 'failed')::integer as failed_count,
      count(*) filter (where status = 'processing')::integer as processing_count,
      count(*) filter (
        where status in ('pending', 'failed')
          and available_at <= p_now
      )::integer as ready_count,
      min(available_at) filter (
        where status in ('pending', 'failed')
          and available_at <= p_now
      ) as oldest_ready_available_at,
      min(created_at) filter (
        where status in ('pending', 'failed', 'processing')
      ) as oldest_unprocessed_created_at
    from internal.outbox_events
  )
  select pg_catalog.jsonb_build_object(
    'pendingCount', coalesce(summary.pending_count, 0),
    'failedCount', coalesce(summary.failed_count, 0),
    'processingCount', coalesce(summary.processing_count, 0),
    'readyCount', coalesce(summary.ready_count, 0),
    'oldestReadyAvailableAt', summary.oldest_ready_available_at,
    'oldestReadyAgeMs', case
      when summary.oldest_ready_available_at is null then null
      else greatest(0, p_now - summary.oldest_ready_available_at)
    end,
    'oldestUnprocessedCreatedAt', summary.oldest_unprocessed_created_at,
    'oldestUnprocessedAgeMs', case
      when summary.oldest_unprocessed_created_at is null then null
      else greatest(0, p_now - summary.oldest_unprocessed_created_at)
    end
  )
  from summary;
$$;

create or replace function api.list_worker_runtime_status(
  p_limit integer
) returns setof internal.worker_runtime_status
language sql
security invoker
set search_path = ''
as $$
  select *
    from internal.worker_runtime_status
   order by updated_at desc, worker_id asc
   limit greatest(coalesce(p_limit, 0), 0);
$$;

create or replace function api.upsert_worker_runtime_status(
  p_worker_id text,
  p_release_env text,
  p_status text,
  p_processing_enabled boolean,
  p_started_at bigint,
  p_last_heartbeat_at bigint,
  p_last_claim_at bigint,
  p_last_claimed_count integer,
  p_last_processed_event_at bigint,
  p_last_processed_event_id text,
  p_last_processed_event_type text,
  p_last_reconcile_at bigint,
  p_last_reconcile_due_count integer,
  p_last_reconcile_enqueued_count integer,
  p_last_error_at bigint,
  p_last_error text,
  p_stop_requested_at bigint,
  p_stopped_at bigint,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into internal.worker_runtime_status (
    worker_id,
    release_env,
    status,
    processing_enabled,
    started_at,
    last_heartbeat_at,
    last_claim_at,
    last_claimed_count,
    last_processed_event_at,
    last_processed_event_id,
    last_processed_event_type,
    last_reconcile_at,
    last_reconcile_due_count,
    last_reconcile_enqueued_count,
    last_error_at,
    last_error,
    stop_requested_at,
    stopped_at,
    updated_at
  ) values (
    p_worker_id,
    p_release_env,
    p_status,
    coalesce(p_processing_enabled, false),
    p_started_at,
    p_last_heartbeat_at,
    p_last_claim_at,
    p_last_claimed_count,
    p_last_processed_event_at,
    p_last_processed_event_id,
    p_last_processed_event_type,
    p_last_reconcile_at,
    p_last_reconcile_due_count,
    p_last_reconcile_enqueued_count,
    p_last_error_at,
    p_last_error,
    p_stop_requested_at,
    p_stopped_at,
    p_updated_at
  )
  on conflict (worker_id) do update
    set release_env = excluded.release_env,
        status = excluded.status,
        processing_enabled = excluded.processing_enabled,
        started_at = excluded.started_at,
        last_heartbeat_at = excluded.last_heartbeat_at,
        last_claim_at = excluded.last_claim_at,
        last_claimed_count = excluded.last_claimed_count,
        last_processed_event_at = excluded.last_processed_event_at,
        last_processed_event_id = excluded.last_processed_event_id,
        last_processed_event_type = excluded.last_processed_event_type,
        last_reconcile_at = excluded.last_reconcile_at,
        last_reconcile_due_count = excluded.last_reconcile_due_count,
        last_reconcile_enqueued_count = excluded.last_reconcile_enqueued_count,
        last_error_at = excluded.last_error_at,
        last_error = excluded.last_error,
        stop_requested_at = excluded.stop_requested_at,
        stopped_at = excluded.stopped_at,
        updated_at = excluded.updated_at;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'workerId', p_worker_id
  );
end;
$$;

grant execute on all functions in schema api to service_role;
