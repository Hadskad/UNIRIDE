create index if not exists outbox_events_unprocessed_status_idx
  on internal.outbox_events(status)
  where status in ('pending', 'failed', 'processing');

create index if not exists outbox_events_ready_partial_idx
  on internal.outbox_events(status, available_at, created_at)
  where status in ('pending', 'failed');

create index if not exists outbox_events_unprocessed_created_idx
  on internal.outbox_events(created_at)
  where status in ('pending', 'failed', 'processing');

create or replace function api.get_outbox_runtime_metrics(
  p_now bigint
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  with summary as (
    select
      (
        select count(*)::integer
          from internal.outbox_events
         where status = 'pending'
      ) as pending_count,
      (
        select count(*)::integer
          from internal.outbox_events
         where status = 'failed'
      ) as failed_count,
      (
        select count(*)::integer
          from internal.outbox_events
         where status = 'processing'
      ) as processing_count,
      (
        select count(*)::integer
          from internal.outbox_events
         where status in ('pending', 'failed')
           and available_at <= p_now
      ) as ready_count,
      (
        select min(available_at)
          from internal.outbox_events
         where status in ('pending', 'failed')
           and available_at <= p_now
      ) as oldest_ready_available_at,
      (
        select min(created_at)
          from internal.outbox_events
         where status in ('pending', 'failed', 'processing')
      ) as oldest_unprocessed_created_at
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

grant execute on function api.get_outbox_runtime_metrics(bigint) to service_role;
