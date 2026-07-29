begin;

select extensions.plan(8);

insert into public.rides (
  id,
  pickup_name,
  pickup_lat,
  pickup_lng,
  dest_lat,
  dest_lng,
  destination_name,
  status,
  ride_type,
  schedule_type,
  student_id,
  created_at,
  updated_at
) values
  (
    'driver_efficiency_completed',
    'Hostel',
    11.85,
    13.16,
    11.86,
    13.17,
    'Library',
    'waiting',
    'private',
    'on_demand',
    'student_efficiency_1',
    1000,
    1000
  ),
  (
    'driver_efficiency_cancelled',
    'Hostel',
    11.85,
    13.16,
    11.86,
    13.17,
    'Library',
    'waiting',
    'shared',
    'scheduled',
    'student_efficiency_2',
    2000,
    2000
  );

update public.rides
   set status = 'accepted',
       driver_id = 'driver_efficiency_1',
       driver_name = 'Driver Efficiency',
       driver_phone = '+2348000000001',
       vehicle_info = 'ABC-123',
       updated_at = 10000
 where id = 'driver_efficiency_completed';

select extensions.is(
  (
    select count(*)::integer
    from internal.driver_ride_assignments
    where ride_id = 'driver_efficiency_completed'
  ),
  1,
  'acceptance creates one driver assignment'
);

update public.rides
   set status = 'picked_up',
       updated_at = 11000
 where id = 'driver_efficiency_completed';

select extensions.is(
  (
    select count(*)::integer
    from internal.driver_ride_assignments
    where ride_id = 'driver_efficiency_completed'
  ),
  1,
  'later active transitions do not duplicate the assignment'
);

update public.rides
   set status = 'completed',
       completed_at = 12000,
       updated_at = 12000
 where id = 'driver_efficiency_completed';

select extensions.is(
  (
    select outcome
    from internal.driver_ride_assignments
    where ride_id = 'driver_efficiency_completed'
  ),
  'completed',
  'completion marks the active assignment completed'
);

update public.rides
   set status = 'accepted',
       driver_id = 'driver_efficiency_1',
       driver_name = 'Driver Efficiency',
       driver_phone = '+2348000000001',
       vehicle_info = 'ABC-123',
       updated_at = 20000
 where id = 'driver_efficiency_cancelled';

update public.rides
   set status = 'waiting',
       driver_id = null,
       driver_name = null,
       driver_phone = null,
       vehicle_info = null,
       updated_at = 21000
 where id = 'driver_efficiency_cancelled';

select extensions.is(
  (
    select outcome
    from internal.driver_ride_assignments
    where ride_id = 'driver_efficiency_cancelled'
  ),
  'driver_cancelled',
  'accepted to waiting with cleared driver records a driver cancellation'
);

select extensions.is(
  (
    select accepted_count::integer
    from api.get_driver_efficiency_summary(5000, 25000)
  ),
  2,
  'summary counts acceptances by accepted-at cohort'
);

select extensions.is(
  (
    select completed_count::integer
    from api.get_driver_efficiency_summary(5000, 25000)
  ),
  1,
  'summary counts completed assignments'
);

select extensions.is(
  (
    select driver_cancellation_count::integer
    from api.get_driver_efficiency_summary(5000, 25000)
  ),
  1,
  'summary counts explicit driver cancellations'
);

select extensions.is(
  (
    select accepted_count::integer
    from api.list_driver_efficiency_metrics(
      array['driver_efficiency_1', 'driver_efficiency_missing'],
      5000,
      25000
    )
    where driver_id = 'driver_efficiency_1'
  ),
  2,
  'per-driver metrics aggregate only requested drivers'
);

select * from extensions.finish();

rollback;
