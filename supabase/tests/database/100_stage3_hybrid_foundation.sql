begin;

select extensions.plan(1);

do $$
begin
  assert to_regclass('public.rides') is not null, 'public.rides must exist';
  assert to_regclass('public.driver_locations') is not null, 'public.driver_locations must exist';
  assert to_regclass('internal.driver_offers') is not null, 'internal.driver_offers must exist';
  assert to_regclass('internal.ride_search_state') is not null, 'internal.ride_search_state must exist';
  assert to_regclass('internal.outbox_events') is not null, 'internal.outbox_events must exist';

  assert to_regclass('public.rides_student_status_updated_idx') is not null,
    'rides_student_status_updated_idx must exist';
  assert to_regclass('public.rides_driver_status_updated_idx') is not null,
    'rides_driver_status_updated_idx must exist';
  assert to_regclass('public.rides_student_completed_idx') is not null,
    'rides_student_completed_idx must exist';
  assert to_regclass('public.rides_waiting_updated_idx') is not null,
    'rides_waiting_updated_idx must exist';
  assert to_regclass('public.driver_locations_available_updated_idx') is not null,
    'driver_locations_available_updated_idx must exist';
  assert to_regclass('internal.driver_offers_active_unique_idx') is not null,
    'driver_offers_active_unique_idx must exist';
  assert to_regclass('internal.outbox_events_dedupe_key_unique_idx') is not null,
    'outbox_events_dedupe_key_unique_idx must exist';

  assert to_regprocedure(
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,bigint,bigint,integer,integer,integer)'
  ) is not null, 'api.create_ride_request must exist';
  assert to_regprocedure(
    'api.claim_ride_acceptance(text,text,text,text,text,bigint)'
  ) is not null, 'api.claim_ride_acceptance must exist';
  assert to_regprocedure(
    'api.requeue_accepted_ride(text,text,bigint,integer,integer,integer)'
  ) is not null, 'api.requeue_accepted_ride must exist';
  assert to_regprocedure(
    'api.cancel_waiting_or_accepted_ride(text,text,bigint,bigint)'
  ) is not null, 'api.cancel_waiting_or_accepted_ride must exist';
  assert to_regprocedure(
    'api.complete_active_ride(text,text,bigint,bigint)'
  ) is not null, 'api.complete_active_ride must exist';
  assert to_regprocedure(
    'api.update_active_ride_progress(text,text,text,bigint)'
  ) is not null, 'api.update_active_ride_progress must exist';
  assert to_regprocedure(
    'api.claim_outbox_batch(text,bigint,integer,bigint)'
  ) is not null, 'api.claim_outbox_batch must exist';
  assert to_regprocedure(
    'api.complete_outbox_event(uuid,text,bigint,uuid)'
  ) is not null, 'api.complete_outbox_event must exist';
  assert to_regprocedure(
    'api.fail_outbox_event(uuid,text,bigint,text,uuid)'
  ) is not null, 'api.fail_outbox_event must exist';

  assert has_schema_privilege('service_role', 'api', 'USAGE'),
    'service_role must have usage on api schema';
  assert has_schema_privilege('service_role', 'internal', 'USAGE'),
    'service_role must have usage on internal schema';
  assert not has_schema_privilege('anon', 'api', 'USAGE'),
    'anon must not have usage on api schema';
  assert not has_schema_privilege('authenticated', 'api', 'USAGE'),
    'authenticated must not have usage on api schema';
  assert not has_schema_privilege('anon', 'internal', 'USAGE'),
    'anon must not have usage on internal schema';
  assert not has_schema_privilege('authenticated', 'internal', 'USAGE'),
    'authenticated must not have usage on internal schema';
  assert has_function_privilege(
    'service_role',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,bigint,bigint,integer,integer,integer)',
    'EXECUTE'
  ), 'service_role must execute api.create_ride_request';
  assert not has_function_privilege(
    'anon',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,bigint,bigint,integer,integer,integer)',
    'EXECUTE'
  ), 'anon must not execute api.create_ride_request';
  assert not has_function_privilege(
    'authenticated',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,bigint,bigint,integer,integer,integer)',
    'EXECUTE'
  ), 'authenticated must not execute api.create_ride_request';
end;
$$;

do $$
declare
  v_result jsonb;
  v_event internal.outbox_events%rowtype;
  v_stale_complete_id uuid := extensions.gen_random_uuid();
  v_stale_fail_id uuid := extensions.gen_random_uuid();
  v_fresh_processing_id uuid := extensions.gen_random_uuid();
  v_old_complete_token uuid := extensions.gen_random_uuid();
  v_old_fail_token uuid := extensions.gen_random_uuid();
  v_new_complete_token uuid;
  v_new_fail_token uuid;
  v_priority_stale_id uuid := extensions.gen_random_uuid();
  v_priority_pending_id uuid := extensions.gen_random_uuid();
  v_priority_old_token uuid := extensions.gen_random_uuid();
  v_priority_claimed_id uuid;
begin
  v_result := api.create_ride_request(
    'ride_stage3_a',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_a',
    'Ada',
    '+2348000000000',
    '8:30 AM',
    1000,
    1000,
    1000,
    5000,
    10000
  );

  assert coalesce((v_result->>'ok')::boolean, false),
    'api.create_ride_request must succeed';
  assert exists(
    select 1
      from public.rides
     where id = 'ride_stage3_a'
       and status = 'waiting'
  ), 'ride_stage3_a must be persisted';
  assert exists(
    select 1
      from internal.ride_search_state
     where ride_id = 'ride_stage3_a'
       and status = 'searching'
       and current_step = 1
       and max_step = 1
       and current_radius_meters = 5000
       and max_radius_meters = 5000
       and next_expansion_at = 11000
  ), 'ride_stage3_a must initialize search state';
  assert exists(
    select 1
      from internal.outbox_events
     where aggregate_type = 'ride'
       and aggregate_id = 'ride_stage3_a'
       and event_type = 'ride.requested'
       and status = 'pending'
  ), 'ride_stage3_a must enqueue ride.requested';

  insert into internal.driver_offers (
    ride_id,
    driver_id,
    status,
    search_step,
    distance_meters,
    pickup_name,
    pickup_lat,
    pickup_lng,
    destination_name,
    dest_lat,
    dest_lng,
    scheduled_time_label,
    created_at,
    updated_at
  ) values
    (
      'ride_stage3_a',
      'driver_1',
      'pending',
      1,
      500,
      'Female Hostel',
      11.85,
      13.16,
      'Library',
      11.86,
      13.17,
      '8:30 AM',
      1000,
      1000
    ),
    (
      'ride_stage3_a',
      'driver_2',
      'pending',
      1,
      650,
      'Female Hostel',
      11.85,
      13.16,
      'Library',
      11.86,
      13.17,
      '8:30 AM',
      1000,
      1000
    );

  v_result := api.claim_ride_acceptance(
    'ride_stage3_a',
    'driver_1',
    'Driver One',
    '+2348011111111',
    'ABC-123',
    2000
  );

  assert coalesce((v_result->>'ok')::boolean, false),
    'api.claim_ride_acceptance must succeed';
  assert exists(
    select 1
      from public.rides
     where id = 'ride_stage3_a'
       and status = 'accepted'
       and driver_id = 'driver_1'
  ), 'ride_stage3_a must be accepted by driver_1';
  assert exists(
    select 1
      from internal.driver_offers
     where ride_id = 'ride_stage3_a'
       and driver_id = 'driver_1'
       and status = 'accepted'
  ), 'winning offer must be accepted';
  assert exists(
    select 1
      from internal.driver_offers
     where ride_id = 'ride_stage3_a'
       and driver_id = 'driver_2'
       and status = 'withdrawn'
  ), 'sibling pending offers must be withdrawn';
  assert exists(
    select 1
      from internal.ride_search_state
     where ride_id = 'ride_stage3_a'
       and status = 'matched'
       and next_expansion_at is null
  ), 'accepted ride must mark search state matched';

  v_result := api.requeue_accepted_ride(
    'ride_stage3_a',
    'driver_1',
    50000,
    1000,
    5000,
    10000
  );

  assert coalesce((v_result->>'ok')::boolean, false),
    'api.requeue_accepted_ride must succeed';
  assert exists(
    select 1
      from public.rides
     where id = 'ride_stage3_a'
       and status = 'waiting'
       and driver_id is null
  ), 'requeued ride must be waiting again';
  assert exists(
    select 1
      from internal.ride_search_state
     where ride_id = 'ride_stage3_a'
       and status = 'searching'
       and current_step = 1
       and max_step = 1
       and current_radius_meters = 5000
       and max_radius_meters = 5000
       and next_expansion_at = 60000
  ), 'requeued ride must restart with a single fallback search window';

  v_result := api.cancel_waiting_or_accepted_ride(
    'ride_stage3_a',
    'student',
    51000,
    51000
  );

  assert coalesce((v_result->>'ok')::boolean, false),
    'api.cancel_waiting_or_accepted_ride must succeed';
  assert exists(
    select 1
      from public.rides
     where id = 'ride_stage3_a'
       and status = 'cancelled'
       and cancelled_at = 51000
  ), 'cancelled ride must update the ride row';
  assert exists(
    select 1
      from internal.ride_search_state
     where ride_id = 'ride_stage3_a'
       and status = 'cancelled'
  ), 'cancelled ride must close search state';

  v_result := api.create_ride_request(
    'ride_stage3_b',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_b',
    'Bola',
    '+2348000000001',
    '9:00 AM',
    2000,
    2000,
    1000,
    5000,
    10000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'second create_ride_request must succeed';

  v_result := api.claim_ride_acceptance(
    'ride_stage3_b',
    'driver_3',
    'Driver Three',
    '+2348033333333',
    'XYZ-987',
    3000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'second acceptance must succeed';

  v_result := api.update_active_ride_progress(
    'ride_stage3_b',
    'driver_3',
    'picked_up',
    3500
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.update_active_ride_progress must allow picked_up';

  v_result := api.update_active_ride_progress(
    'ride_stage3_b',
    'driver_3',
    'in_progress',
    3600
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.update_active_ride_progress must allow in_progress';

  v_result := api.complete_active_ride(
    'ride_stage3_b',
    'driver_3',
    4000,
    4000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.complete_active_ride must succeed';
  assert exists(
    select 1
      from public.rides
     where id = 'ride_stage3_b'
       and status = 'completed'
       and completed_at = 4000
  ), 'completed ride must update the ride row';
  assert exists(
    select 1
      from internal.outbox_events
     where aggregate_id = 'ride_stage3_b'
       and event_type = 'ride.status_changed'
       and payload_json ->> 'status' = 'picked_up'
  ), 'picked_up transition must enqueue a ride.status_changed event';
  assert exists(
    select 1
      from internal.outbox_events
     where aggregate_id = 'ride_stage3_b'
       and event_type = 'ride.completed'
  ), 'ride completion must enqueue ride.completed';

  v_result := api.create_ride_request(
    'ride_stage3_c',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_c',
    'Chioma',
    '+2348000000002',
    null,
    5000,
    5000,
    1000,
    5000,
    10000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'third create_ride_request must succeed';

  v_result := api.create_ride_request(
    'ride_stage3_d',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_c',
    'Chioma',
    '+2348000000002',
    null,
    6000,
    6000,
    1000,
    5000,
    10000
  );
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'active_ride_exists',
    'active ride conflict must be reported';

  v_result := api.create_ride_request(
    'ride_stage3_c',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_d',
    'Dami',
    '+2348000000003',
    null,
    7000,
    7000,
    1000,
    5000,
    10000
  );
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'duplicate_ride_id',
    'duplicate ride id must be reported';

  select *
    into v_event
    from api.claim_outbox_batch('worker_stage3', 100000, 1)
   order by created_at asc
   limit 1;

  assert v_event.id is not null, 'claim_outbox_batch must claim at least one event';
  assert v_event.status = 'processing', 'claimed outbox event must move to processing';
  assert v_event.locked_by = 'worker_stage3', 'claimed outbox event must record the worker';
  assert v_event.lock_token is not null, 'claimed outbox event must record a lock token';

  v_result := api.complete_outbox_event(v_event.id, 'worker_other', 100050, v_event.lock_token);
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'not_claimed_by_worker',
    'api.complete_outbox_event must reject a different worker';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_event.id
       and status = 'processing'
       and locked_by = 'worker_stage3'
  ), 'wrong-worker completion must not mutate the claimed event';

  v_result := api.complete_outbox_event(v_event.id, 'worker_stage3', 100100, v_event.lock_token);
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.complete_outbox_event must succeed';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_event.id
       and status = 'processed'
       and processed_at = 100100
  ), 'complete_outbox_event must mark the event processed';

  select *
    into v_event
    from api.claim_outbox_batch('worker_stage3', 100000, 1)
   order by created_at asc
   limit 1;

  assert v_event.id is not null, 'claim_outbox_batch must claim another event';
  assert v_event.lock_token is not null, 'claimed outbox retry event must record a lock token';

  v_result := api.fail_outbox_event(v_event.id, 'worker_other', 101000, 'wrong worker', v_event.lock_token);
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'not_claimed_by_worker',
    'api.fail_outbox_event must reject a different worker';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_event.id
       and status = 'processing'
       and locked_by = 'worker_stage3'
  ), 'wrong-worker failure must not mutate the claimed event';

  v_result := api.fail_outbox_event(v_event.id, 'worker_stage3', 101000, 'forced retry', v_event.lock_token);
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.fail_outbox_event must succeed';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_event.id
       and status = 'failed'
       and available_at = 101000
       and last_error = 'forced retry'
       and locked_by is null
  ), 'fail_outbox_event must reschedule the event';

  insert into internal.outbox_events (
    id, aggregate_type, aggregate_id, event_type, payload_json, dedupe_key,
    status, attempt_count, available_at, locked_at, locked_by, lock_token,
    last_error, created_at, processed_at
  ) values
    (
      v_stale_complete_id, 'ride', 'ride_stale_complete', 'ride.requested',
      '{}'::jsonb, 'stale_complete_reclaim', 'processing', 1, 0,
      100000, 'worker_old', v_old_complete_token, null, 100000, null
    ),
    (
      v_stale_fail_id, 'ride', 'ride_stale_fail', 'ride.requested',
      '{}'::jsonb, 'stale_fail_reclaim', 'processing', 1, 0,
      100001, 'worker_old', v_old_fail_token, null, 100001, null
    ),
    (
      v_fresh_processing_id, 'ride', 'ride_fresh_processing', 'ride.requested',
      '{}'::jsonb, 'fresh_processing_not_reclaimed', 'processing', 1, 0,
      200000, 'worker_fresh', extensions.gen_random_uuid(), null, 200000, null
    );

  perform api.claim_outbox_batch('worker_reclaim', 250000, 100, 120000);

  select lock_token
    into v_new_complete_token
    from internal.outbox_events
   where id = v_stale_complete_id
     and status = 'processing'
     and locked_by = 'worker_reclaim';

  select lock_token
    into v_new_fail_token
    from internal.outbox_events
   where id = v_stale_fail_id
     and status = 'processing'
     and locked_by = 'worker_reclaim';

  assert v_new_complete_token is not null
    and v_new_complete_token <> v_old_complete_token,
    'stale processing complete event must be reclaimed with a new token';
  assert v_new_fail_token is not null
    and v_new_fail_token <> v_old_fail_token,
    'stale processing fail event must be reclaimed with a new token';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_fresh_processing_id
       and status = 'processing'
       and locked_by = 'worker_fresh'
  ), 'fresh processing event must not be reclaimed before timeout';

  v_result := api.complete_outbox_event(
    v_stale_complete_id, 'worker_old', 260000, v_old_complete_token
  );
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'not_claimed_by_worker',
    'old lock token must not complete reclaimed event';

  v_result := api.complete_outbox_event(
    v_stale_complete_id, 'worker_reclaim', 260001, v_new_complete_token
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'new lock token must complete reclaimed event';

  v_result := api.fail_outbox_event(
    v_stale_fail_id, 'worker_old', 270000, 'old fail', v_old_fail_token
  );
  assert coalesce((v_result->>'ok')::boolean, false) = false
    and v_result->>'reason' = 'not_claimed_by_worker',
    'old lock token must not fail reclaimed event';

  v_result := api.fail_outbox_event(
    v_stale_fail_id, 'worker_reclaim', 270001, 'new fail', v_new_fail_token
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'new lock token must fail reclaimed event';

  insert into internal.outbox_events (
    id, aggregate_type, aggregate_id, event_type, payload_json, dedupe_key,
    status, attempt_count, available_at, locked_at, locked_by, lock_token,
    last_error, created_at, processed_at
  ) values
    (
      v_priority_pending_id, 'ride', 'ride_priority_pending', 'ride.requested',
      '{}'::jsonb, 'priority_pending_backlog', 'pending', 0, 0,
      null, null, null, null, 1, null
    ),
    (
      v_priority_stale_id, 'ride', 'ride_priority_stale', 'ride.requested',
      '{}'::jsonb, 'priority_stale_reclaim', 'processing', 1, 0,
      100000, 'worker_priority_old', v_priority_old_token, null, 999999, null
    );

  select id
    into v_priority_claimed_id
    from api.claim_outbox_batch('worker_priority_new', 300000, 1, 120000)
   limit 1;

  assert v_priority_claimed_id = v_priority_stale_id,
    'stale processing event must be claimed before older pending backlog when limit is constrained';
  assert exists(
    select 1
      from internal.outbox_events
     where id = v_priority_pending_id
       and status = 'pending'
  ), 'older pending backlog must remain unclaimed when stale reclaim consumes the only claim slot';
end;
$$;

select extensions.pass('stage3 hybrid foundation assertions completed');

select * from extensions.finish();

rollback;
