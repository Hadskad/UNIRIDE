begin;

select extensions.plan(5);

select extensions.ok(
  exists (
    select 1
      from information_schema.columns
     where table_schema = 'public'
       and table_name = 'rides'
       and column_name = 'ride_state_version'
       and data_type = 'bigint'
  ),
  'rides.ride_state_version exists as bigint'
);

select api.create_ride_request(
  'ride_state_version_test',
  null,
  'Campus Gate',
  11.855,
  13.152,
  null,
  11.86,
  13.16,
  'Library',
  'student_state_version',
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
  (select ride_state_version from public.rides where id = 'ride_state_version_test'),
  0::bigint,
  'new rides start at state version 0'
);

select api.claim_ride_acceptance(
  'ride_state_version_test',
  'driver_state_version',
  'Driver',
  null,
  'Car',
  2000
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_version_test'),
  1::bigint,
  'accepting a ride increments state version'
);

select api.update_active_ride_progress(
  'ride_state_version_test',
  'driver_state_version',
  'picked_up',
  3000
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_version_test'),
  2::bigint,
  'active ride progress increments state version'
);

select api.complete_active_ride(
  'ride_state_version_test',
  'driver_state_version',
  4000,
  4000
);

select extensions.is(
  (select ride_state_version from public.rides where id = 'ride_state_version_test'),
  3::bigint,
  'completing a ride increments state version'
);

select * from extensions.finish();

rollback;
