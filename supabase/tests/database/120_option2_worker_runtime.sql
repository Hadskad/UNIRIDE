begin;

select extensions.plan(1);

do $$
declare
  v_result jsonb;
begin
  v_result := api.check_system_health();
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.check_system_health must return ok=true';

  v_result := api.upsert_worker_runtime_status(
    'worker_stage5_a',
    'staging',
    'running',
    true,
    1000,
    2000,
    2100,
    3,
    2200,
    'evt_a',
    'ride.requested',
    2300,
    4,
    2,
    null,
    null,
    null,
    null,
    2400
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.upsert_worker_runtime_status must succeed';

  perform api.upsert_worker_runtime_status(
    'worker_stage5_b',
    'staging',
    'disabled',
    false,
    1000,
    2500,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    2600,
    'disabled for rollout',
    null,
    null,
    2600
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
    created_at
  ) values
    (
      gen_random_uuid(),
      'ride',
      'ride_runtime_a',
      'ride.requested',
      '{}'::jsonb,
      'runtime.pending',
      'pending',
      0,
      3000,
      3000
    ),
    (
      gen_random_uuid(),
      'ride',
      'ride_runtime_b',
      'ride.cancelled',
      '{}'::jsonb,
      'runtime.failed',
      'failed',
      1,
      3500,
      3500
    );

  v_result := api.get_outbox_runtime_metrics(5000);
  assert (v_result->>'pendingCount')::integer = 1,
    'api.get_outbox_runtime_metrics must report pending count';
  assert (v_result->>'failedCount')::integer = 1,
    'api.get_outbox_runtime_metrics must report failed count';

  assert exists(
    select 1
      from api.list_worker_runtime_status(10) as s
     where s.worker_id = 'worker_stage5_a'
       and s.last_processed_event_type = 'ride.requested'
  ), 'api.list_worker_runtime_status must expose worker runtime rows';
end;
$$;

select extensions.pass('option2 worker runtime assertions completed');

select * from extensions.finish();

rollback;
