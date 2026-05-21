begin;

select extensions.plan(13);

select extensions.isnt(
  to_regprocedure('api.purge_processed_outbox_events(bigint,integer)'),
  null,
  'api.purge_processed_outbox_events exists'
);

select extensions.ok(
  has_function_privilege(
    'service_role',
    'api.purge_processed_outbox_events(bigint,integer)',
    'execute'
  ),
  'service_role can execute processed outbox purge'
);

select extensions.ok(
  not has_function_privilege(
    'anon',
    'api.purge_processed_outbox_events(bigint,integer)',
    'execute'
  ),
  'anon cannot execute processed outbox purge'
);

insert into internal.outbox_events (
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
  processed_at
) values
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_old_processed_a',
    'ride.requested',
    '{}'::jsonb,
    'retention.old.processed.a',
    'processed',
    1,
    1000,
    null,
    null,
    null,
    1000,
    1000
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_old_processed_b',
    'ride.requested',
    '{}'::jsonb,
    'retention.old.processed.b',
    'processed',
    1,
    2000,
    null,
    null,
    null,
    2000,
    2000
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_old_processed_c',
    'ride.requested',
    '{}'::jsonb,
    'retention.old.processed.c',
    'processed',
    1,
    3000,
    null,
    null,
    null,
    3000,
    3000
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_recent_processed',
    'ride.requested',
    '{}'::jsonb,
    'retention.recent.processed',
    'processed',
    1,
    9000,
    null,
    null,
    null,
    9000,
    9000
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_processed_null_time',
    'ride.requested',
    '{}'::jsonb,
    'retention.processed.null.time',
    'processed',
    1,
    1500,
    null,
    null,
    null,
    1500,
    null
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_pending_old',
    'ride.requested',
    '{}'::jsonb,
    'retention.pending.old',
    'pending',
    0,
    1000,
    null,
    null,
    null,
    1000,
    null
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_processing_old',
    'ride.requested',
    '{}'::jsonb,
    'retention.processing.old',
    'processing',
    1,
    1000,
    1000,
    'worker_retention',
    null,
    1000,
    null
  ),
  (
    extensions.gen_random_uuid(),
    'ride',
    'retention_failed_old',
    'ride.requested',
    '{}'::jsonb,
    'retention.failed.old',
    'failed',
    2,
    1000,
    null,
    null,
    'operator should inspect',
    1000,
    null
  );

select extensions.is(
  (api.purge_processed_outbox_events(5000, 2)->>'deletedCount')::integer,
  2,
  'processed outbox purge deletes only the requested batch size'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where status = 'processed'
       and processed_at is not null
       and processed_at < 5000
       and dedupe_key like 'retention.%'
  ),
  1,
  'processed outbox purge leaves remaining old processed rows for the next batch'
);

select extensions.is(
  (api.purge_processed_outbox_events(5000, 1000)->>'deletedCount')::integer,
  1,
  'processed outbox purge deletes the next old processed batch'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where status = 'processed'
       and processed_at is not null
       and processed_at < 5000
       and dedupe_key like 'retention.%'
  ),
  0,
  'processed outbox purge removes all old processed rows after repeated batches'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where dedupe_key in (
       'retention.recent.processed',
       'retention.processed.null.time'
     )
  ),
  2,
  'processed outbox purge keeps recent and null-processed-at processed rows'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where dedupe_key in (
       'retention.pending.old',
       'retention.processing.old',
       'retention.failed.old'
     )
  ),
  3,
  'processed outbox purge never deletes pending, processing, or failed rows'
);

select extensions.is(
  (api.purge_processed_outbox_events(null, 1000)->>'reason'),
  'before_required',
  'processed outbox purge rejects a missing cutoff'
);

select extensions.is(
  (api.purge_processed_outbox_events(5000, 0)->>'reason'),
  'invalid_limit',
  'processed outbox purge rejects non-positive limits'
);

select extensions.is(
  (api.purge_processed_outbox_events(10000, 6000)->>'limit')::integer,
  5000,
  'processed outbox purge caps oversized batches at 5000'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where dedupe_key like 'retention.%'
  ),
  4,
  'processed outbox purge leaves only non-purgeable retention rows after a wider cutoff'
);

select * from extensions.finish();

rollback;
