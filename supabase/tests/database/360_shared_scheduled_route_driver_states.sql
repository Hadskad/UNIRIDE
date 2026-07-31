begin;

select extensions.plan(8);

update internal.shared_scheduled_metrics_metadata
   set tracking_complete_from = 1000,
       updated_at = 1000
 where singleton = true;

insert into public.rides (
  id, pickup_id, pickup_name, pickup_lat, pickup_lng, destination_id,
  dest_lat, dest_lng, destination_name, status, ride_type, schedule_type,
  scheduled_date, scheduled_departure_at, latest_arrival_at, dispatch_at,
  schedule_group_key, student_status_detail, created_at, updated_at
) values (
  'route_driver_state_pool', 'gate', 'Gate', 11.85, 13.16,
  'engineering', 11.86, 13.17, 'Engineering', 'scheduled_dispatching',
  'shared', 'scheduled', '2100-01-04', 4102723200000, 4102725600000,
  4102719600000, 'gate:engineering:4102723200000', 'assigning_driver',
  2000, 4000
);

insert into internal.shared_scheduled_booking_attempts (
  request_id, student_id, ride_id, passenger_id, attempted_at,
  scheduled_departure_at, outcome, grouped_at, pickup_id, pickup_name,
  destination_id, destination_name, scheduled_time_label, created_at,
  updated_at
) values
  (
    'route_driver_request_1', 'student_1', 'route_driver_state_pool',
    extensions.gen_random_uuid(), 2000, 4102723200000, 'admitted', 3500,
    'gate', 'Gate', 'engineering', 'Engineering', '6:20 AM', 2000, 4000
  ),
  (
    'route_driver_request_2', 'student_2', 'route_driver_state_pool',
    extensions.gen_random_uuid(), 3000, 4102723200000, 'admitted', 3500,
    'gate', 'Gate', 'engineering', 'Engineering', '6:20 AM', 3000, 4000
  );

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
    #>>'{demandByRoute,0,grouped}')::integer,
  2,
  'driver-state route metrics remain request based'
);

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
    #>>'{demandByRoute,0,assigningDriver}')::integer,
  2,
  'every grouped request in an assigning pool is counted'
);

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
    #>>'{demandByRoute,0,driverAssigned}')::integer,
  0,
  'an assigning pool is not also driver assigned'
);

update public.rides
   set student_status_detail = 'driver_assignment_failed', updated_at = 5000
 where id = 'route_driver_state_pool';

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
    #>>'{demandByRoute,0,assigningDriver}')::integer,
  0,
  'driver assignment failures are excluded from Assigning Driver'
);

update public.rides
   set status = 'waiting',
       student_status_detail = 'assigning_driver',
       updated_at = 6000
 where id = 'route_driver_state_pool';

update public.rides
   set status = 'accepted',
       student_status_detail = 'driver_assigned',
       driver_id = 'driver_route_metrics',
       driver_name = 'Route Metrics Driver',
       updated_at = 7000
 where id = 'route_driver_state_pool';

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 8000, 0, 50)
    #>>'{demandByRoute,0,driverAssigned}')::integer,
  2,
  'active assigned rides count every grouped request'
);

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 8000, 0, 50)
    #>>'{demandByRoute,0,assigningDriver}')::integer,
  0,
  'active assigned requests are excluded from Assigning Driver'
);

update public.rides
   set status = 'waiting',
       student_status_detail = 'assigning_driver',
       driver_id = null,
       driver_name = null,
       updated_at = 8000
 where id = 'route_driver_state_pool';

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 9000, 0, 50)
    #>>'{demandByRoute,0,assigningDriver}')::integer,
  2,
  'driver cancellation moves requests back to Assigning Driver'
);

update public.rides
   set status = 'accepted',
       student_status_detail = 'driver_assigned',
       driver_id = 'driver_route_metrics',
       driver_name = 'Route Metrics Driver',
       updated_at = 9000
 where id = 'route_driver_state_pool';

update public.rides
   set status = 'completed',
       student_status_detail = 'ride_completed',
       completed_at = 10000,
       updated_at = 10000
 where id = 'route_driver_state_pool';

select extensions.is(
  (api.get_shared_scheduled_demand_metrics(1000, 5000, 11000, 0, 50)
    #>>'{demandByRoute,0,driverAssigned}')::integer,
  0,
  'completed requests are excluded from active Driver Assigned'
);

select * from extensions.finish();

rollback;
