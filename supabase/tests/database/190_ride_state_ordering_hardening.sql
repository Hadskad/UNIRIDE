begin;

select extensions.plan(7);

select api.create_ride_request(
  'ride_state_progress_test',
  null,
  'Campus Gate',
  11.855,
  13.152,
  null,
  11.86,
  13.16,
  'Library',
  'student_progress',
  'Student',
  null,
  null,
  1000,
  1000,
  1000,
  5000,
  10000
);

select extensions.is(
  (api.apply_search_dispatch(
    'ride_state_progress_test',
    'searching',
    1,
    1000,
    11000,
    2000,
    null,
    null,
    null,
    '[]'::jsonb
  )->>'rideStateVersion')::bigint,
  1::bigint,
  'apply_search_dispatch returns incremented ride state version'
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_progress_test'),
  1::bigint,
  'apply_search_dispatch persists incremented ride state version'
);

select api.create_ride_request(
  'ride_state_fare_test',
  null,
  'Campus Gate',
  11.855,
  13.152,
  null,
  11.86,
  13.16,
  'Library',
  'student_fare',
  'Student',
  null,
  null,
  3000,
  3000,
  1000,
  5000,
  10000
);

select api.claim_ride_acceptance(
  'ride_state_fare_test',
  'driver_fare',
  'Driver',
  null,
  'Car',
  4000
);

select extensions.is(
  (api.set_ride_fare_details(
    'ride_state_fare_test',
    250.0,
    500,
    100,
    600,
    null,
    5000,
    5000
  )->>'rideStateVersion')::bigint,
  2::bigint,
  'fare finalization returns incremented ride state version'
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_fare_test'),
  2::bigint,
  'fare finalization persists incremented ride state version'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where aggregate_id = 'ride_state_fare_test'
       and event_type = 'ride.status_changed'
       and dedupe_key = 'ride.fare_finalized:ride_state_fare_test:5000'
  ),
  1,
  'fare finalization enqueues one deduped ride-state event'
);

select api.create_ride_request(
  'ride_state_legacy_test',
  null,
  'Campus Gate',
  11.855,
  13.152,
  null,
  11.86,
  13.16,
  'Library',
  'student_legacy',
  'Student',
  null,
  null,
  6000,
  6000,
  1000,
  5000,
  10000
);

select api.legacy_accept_ride(
  'ride_state_legacy_test',
  'driver_legacy',
  'Driver',
  null,
  'Car',
  7000
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_legacy_test'),
  1::bigint,
  'legacy accept path increments ride state version'
);

select api.legacy_update_ride_status(
  'ride_state_legacy_test',
  'completed',
  8000,
  8000,
  null
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_legacy_test'),
  2::bigint,
  'legacy update path increments ride state version'
);

select * from extensions.finish();

rollback;
