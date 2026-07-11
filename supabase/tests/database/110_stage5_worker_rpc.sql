begin;

select extensions.plan(1);

do $$
declare
  v_result jsonb;
  v_state internal.ride_search_state%rowtype;
begin
  v_result := api.create_ride_request(
    'ride_stage5_a',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_stage5',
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
    'api.create_ride_request must succeed for stage5 tests';

  v_result := api.apply_search_dispatch(
    'ride_stage5_a',
    'searching',
    1,
    1000,
    11000,
    2000,
    null,
    1,
    2000,
    jsonb_build_array(
      jsonb_build_object(
        'driver_id', 'driver_stage5_a',
        'search_step', 1,
        'distance_meters', 450,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:30 AM'
      ),
      jsonb_build_object(
        'driver_id', 'driver_stage5_b',
        'search_step', 1,
        'distance_meters', 800,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:30 AM'
      )
    )
  );

  assert (v_result->>'insertedCount')::integer = 2,
    'api.apply_search_dispatch must insert both new offers';
  assert exists(
    select 1
      from internal.driver_offers
     where ride_id = 'ride_stage5_a'
       and driver_id = 'driver_stage5_a'
       and status = 'pending'
  ), 'apply_search_dispatch must create pending offers';
  assert (
    select count(*)
      from internal.outbox_events
     where event_type = 'driver_offer.created'
       and aggregate_type = 'driver_offer'
       and dedupe_key like 'driver_offer.created:%'
  ) = 2, 'apply_search_dispatch must enqueue one durable delivery event per inserted offer';
  assert exists(
    select 1
      from internal.outbox_events
     where event_type = 'driver_offer.created'
       and payload_json->>'rideId' = 'ride_stage5_a'
       and payload_json->>'driverId' = 'driver_stage5_a'
  ), 'driver offer delivery event payload must identify the ride and driver';

  v_result := api.apply_search_dispatch(
    'ride_stage5_a',
    'searching',
    1,
    1000,
    11000,
    3000,
    null,
    1,
    3000,
    jsonb_build_array(
      jsonb_build_object(
        'driver_id', 'driver_stage5_a',
        'search_step', 1,
        'distance_meters', 450,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:30 AM'
      )
    )
  );
  assert (v_result->>'insertedCount')::integer = 0,
    'apply_search_dispatch retries must not duplicate offers';
  assert (
    select count(*)
      from internal.outbox_events
     where event_type = 'driver_offer.created'
  ) = 2, 'apply_search_dispatch retries must not duplicate delivery events';

  delete from internal.outbox_events
   where event_type = 'driver_offer.created'
     and payload_json->>'driverId' = 'driver_stage5_b';

  v_result := api.enqueue_missing_driver_offer_created_events(3500, 100);
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.enqueue_missing_driver_offer_created_events must succeed';
  assert (v_result->>'dueCount')::integer = 1,
    'api.enqueue_missing_driver_offer_created_events must find missing pending offer deliveries';
  assert (v_result->>'enqueuedCount')::integer = 1,
    'api.enqueue_missing_driver_offer_created_events must enqueue missing offer deliveries';
  assert (
    select count(*)
      from internal.outbox_events
     where event_type = 'driver_offer.created'
  ) = 2, 'missing offer delivery reconciliation must restore the deleted delivery event';

  select *
    into v_state
    from api.get_ride_search_state('ride_stage5_a');

  assert v_state.ride_id = 'ride_stage5_a',
    'api.get_ride_search_state must return the search state';
  assert v_state.notified_drivers_count = 2,
    'search state notified count must reflect inserted offers';

  update internal.ride_search_state
     set next_expansion_at = 4000,
         updated_at = 4000
   where ride_id = 'ride_stage5_a';

  assert exists(
    select 1
      from api.list_due_ride_search_states(5000, 10) as s
     where s.ride_id = 'ride_stage5_a'
  ), 'api.list_due_ride_search_states must return due searches';

  v_result := api.enqueue_outbox_event(
    'ride',
    'ride_stage5_a',
    'search.expansion_due',
    jsonb_build_object(
      'rideId', 'ride_stage5_a',
      'expectedStep', 1,
      'nowMs', 5000,
      'fallbackOnly', true
    ),
    'search.expansion_due:ride_stage5_a:fallback',
    5000,
    5000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.enqueue_outbox_event must enqueue worker events';

  assert exists(
    select 1
      from api.list_driver_offers_for_ride('ride_stage5_a') as o
     where o.driver_id = 'driver_stage5_b'
  ), 'api.list_driver_offers_for_ride must expose offer history to the worker';

  update internal.driver_offers
     set status = 'withdrawn',
         withdrawn_at = 6000,
         updated_at = 6000
   where ride_id = 'ride_stage5_a'
     and driver_id = 'driver_stage5_a'
     and status = 'pending';

  v_result := api.apply_search_dispatch(
    'ride_stage5_a',
    'searching',
    1,
    5000,
    null,
    7000,
    7000,
    1,
    7000,
    jsonb_build_array(
      jsonb_build_object(
        'driver_id', 'driver_stage5_a',
        'search_step', 1,
        'distance_meters', 650,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:30 AM'
      )
    )
  );
  assert (v_result->>'insertedCount')::integer = 1,
    'apply_search_dispatch must allow a new row after a prior offer was withdrawn';
  assert (
    select count(*)
      from internal.outbox_events
     where event_type = 'driver_offer.created'
  ) = 3, 'a new offer after withdrawal must receive its own durable delivery event';

  v_result := api.create_ride_request(
    'ride_stage5_conflict_safe',
    'female_hostel',
    'Female Hostel',
    11.85,
    13.16,
    'library',
    11.86,
    13.17,
    'Library',
    'student_stage5_conflict',
    'Ada Conflict',
    '+2348000000001',
    '8:45 AM',
    8000,
    8000,
    8000,
    5000,
    10000
  );
  assert coalesce((v_result->>'ok')::boolean, false),
    'api.create_ride_request must succeed for conflict-safe dispatch test';

  v_result := api.apply_search_dispatch(
    'ride_stage5_conflict_safe',
    'searching',
    1,
    1000,
    18000,
    9000,
    null,
    1,
    9000,
    jsonb_build_array(
      jsonb_build_object(
        'driver_id', 'driver_stage5_conflict',
        'search_step', 1,
        'distance_meters', 450,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:45 AM'
      ),
      jsonb_build_object(
        'driver_id', 'driver_stage5_conflict',
        'search_step', 1,
        'distance_meters', 450,
        'pickup_name', 'Female Hostel',
        'pickup_lat', 11.85,
        'pickup_lng', 13.16,
        'destination_name', 'Library',
        'dest_lat', 11.86,
        'dest_lng', 13.17,
        'scheduled_time_label', '8:45 AM'
      )
    )
  );
  assert (v_result->>'insertedCount')::integer = 1,
    'apply_search_dispatch must ignore duplicate pending offer conflicts without failing';
  assert (
    select count(*)
      from internal.driver_offers
     where ride_id = 'ride_stage5_conflict_safe'
       and driver_id = 'driver_stage5_conflict'
       and status = 'pending'
  ) = 1, 'conflict-safe dispatch must create only one pending offer for a ride-driver pair';
  assert (
    select count(*)
      from internal.outbox_events
     where event_type = 'driver_offer.created'
       and payload_json->>'rideId' = 'ride_stage5_conflict_safe'
       and payload_json->>'driverId' = 'driver_stage5_conflict'
  ) = 1, 'conflict-safe dispatch must enqueue only one delivery event for the inserted offer';
end;
$$;

select extensions.pass('stage5 worker rpc assertions completed');

select * from extensions.finish();

rollback;
