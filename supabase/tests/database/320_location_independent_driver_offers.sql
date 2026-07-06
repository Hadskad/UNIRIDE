begin;

select plan(2);

select col_is_null(
  'internal',
  'driver_offers',
  'distance_meters',
  'internal.driver_offers.distance_meters accepts null for location-independent dispatch'
);

select col_has_check(
  'internal',
  'driver_offers',
  'distance_meters',
  'internal.driver_offers.distance_meters retains its non-negative check'
);

select * from finish();

rollback;
