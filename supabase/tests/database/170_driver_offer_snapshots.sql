begin;

select extensions.plan(6);

select extensions.ok(
  to_regprocedure('api.list_pending_driver_offers(text,integer)') is not null,
  'api.list_pending_driver_offers exists'
);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.list_pending_driver_offers(text,integer)',
    'execute'
  ),
  'service_role can execute list_pending_driver_offers'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.list_pending_driver_offers(text,integer)',
    'execute'
  ),
  'anon cannot execute list_pending_driver_offers'
);

insert into public.rides (
  id,
  pickup_name,
  pickup_lat,
  pickup_lng,
  dest_lat,
  dest_lng,
  destination_name,
  status,
  created_at,
  updated_at
) values
  ('ride_snapshot_waiting_1', 'Female Hostel', 11.855, 13.152, 11.86, 13.16, 'Library', 'waiting', 1000, 1000),
  ('ride_snapshot_waiting_2', 'Gate', 11.856, 13.153, 11.87, 13.17, 'Library', 'waiting', 2000, 2000),
  ('ride_snapshot_accepted', 'Gate', 11.857, 13.154, 11.87, 13.17, 'Library', 'accepted', 3000, 3000);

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
  fare_preview_naira,
  fare_preview_message,
  created_at,
  updated_at
) values
  ('ride_snapshot_waiting_1', 'driver_snapshot_a', 'pending', 1, 100, 'Female Hostel', 11.855, 13.152, 'Library', 11.86, 13.16, null, null, null, 1000, 1000),
  ('ride_snapshot_waiting_2', 'driver_snapshot_a', 'pending', 2, 200, 'Gate', 11.856, 13.153, 'Library', 11.87, 13.17, null, null, null, 2000, 2000),
  ('ride_snapshot_waiting_1', 'driver_snapshot_b', 'pending', 1, 100, 'Female Hostel', 11.855, 13.152, 'Library', 11.86, 13.16, null, null, null, 1000, 1000),
  ('ride_snapshot_waiting_2', 'driver_snapshot_a', 'withdrawn', 2, 200, 'Gate', 11.856, 13.153, 'Library', 11.87, 13.17, null, null, null, 2500, 2500),
  ('ride_snapshot_accepted', 'driver_snapshot_a', 'pending', 1, 100, 'Gate', 11.857, 13.154, 'Library', 11.87, 13.17, null, null, null, 3000, 3000);

select extensions.is(
  (
    select count(*)::integer
      from api.list_pending_driver_offers('driver_snapshot_a', 100)
  ),
  2,
  'snapshot returns only pending offers for this driver while rides are waiting'
);

select extensions.is(
  (
    select ride_id
      from api.list_pending_driver_offers('driver_snapshot_a', 100)
     limit 1
  ),
  'ride_snapshot_waiting_2',
  'snapshot orders newest pending offers first'
);

select extensions.is(
  (
    select count(*)::integer
      from api.list_pending_driver_offers('driver_snapshot_a', 1)
  ),
  1,
  'snapshot enforces limit'
);

select * from extensions.finish();

rollback;
