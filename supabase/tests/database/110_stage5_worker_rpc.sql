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
      'expectedStep', 2,
      'nowMs', 5000
    ),
    'search.expansion_due:ride_stage5_a:2',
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
    2,
    2000,
    12000,
    7000,
    7000,
    2,
    7000,
    jsonb_build_array(
      jsonb_build_object(
        'driver_id', 'driver_stage5_a',
        'search_step', 2,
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
end;
$$;

select extensions.pass('stage5 worker rpc assertions completed');

select * from extensions.finish();

rollback;
