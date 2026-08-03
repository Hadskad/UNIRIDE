begin;

select extensions.plan(9);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.get_student_driver_active_ride_payment_context(text,text,text[])',
    'EXECUTE'
  ),
  'service_role can read driver-matched student payment context'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.get_student_driver_active_ride_payment_context(text,text,text[])',
    'EXECUTE'
  ),
  'anon cannot read driver-matched student payment context'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.get_student_driver_active_ride_payment_context(text,text,text[])',
    'EXECUTE'
  ),
  'authenticated clients cannot call the server-only payment context RPC'
);

insert into public.rides (
  id,
  pickup_id,
  pickup_name,
  pickup_lat,
  pickup_lng,
  destination_id,
  dest_lat,
  dest_lng,
  destination_name,
  status,
  ride_type,
  seat_count,
  seat_capacity,
  passenger_count,
  schedule_type,
  student_id,
  student_name,
  student_phone,
  driver_id,
  scheduled_time_label,
  created_at,
  updated_at
) values
(
  'driver_context_direct',
  'driver_context_gate',
  'Gate',
  11.855,
  13.152,
  'driver_context_library',
  11.86,
  13.16,
  'Library',
  'accepted',
  'private',
  1,
  1,
  1,
  'now',
  'driver_context_direct_student',
  'Direct Student',
  '+2348000000372',
  'driver_context_1',
  'Now',
  1000,
  2000
),
(
  'driver_context_shared',
  'driver_context_gate',
  'Gate',
  11.855,
  13.152,
  'driver_context_library',
  11.86,
  13.16,
  'Library',
  'in_progress',
  'shared',
  1,
  5,
  1,
  'scheduled',
  null,
  null,
  null,
  'driver_context_2',
  '6:20 AM',
  3000,
  4000
),
(
  'driver_context_unassigned',
  'driver_context_gate',
  'Gate',
  11.855,
  13.152,
  'driver_context_library',
  11.86,
  13.16,
  'Library',
  'waiting',
  'private',
  1,
  1,
  1,
  'now',
  'driver_context_unassigned_student',
  'Unassigned Student',
  '+2348000000373',
  null,
  'Now',
  5000,
  6000
);

insert into public.ride_passengers (
  id,
  ride_id,
  student_id,
  student_name,
  student_phone,
  seat_count,
  status,
  created_at,
  updated_at
) values (
  '00000000-0000-0000-0000-000000000371'::uuid,
  'driver_context_shared',
  'driver_context_shared_student',
  'Shared Student',
  '+2348000000374',
  1,
  'active',
  3000,
  4000
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_direct_student',
    'driver_context_1',
    array['waiting', 'accepted', 'in_progress']
  )->>'rideId',
  'driver_context_direct',
  'direct rides qualify when their assigned driver matches'
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_direct_student',
    'driver_context_other',
    array['waiting', 'accepted', 'in_progress']
  )->>'hasActiveRide',
  'false',
  'direct rides do not qualify for another payment recipient'
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_shared_student',
    'driver_context_2',
    array['waiting', 'accepted', 'in_progress']
  )->>'rideId',
  'driver_context_shared',
  'shared rides qualify when their assigned driver matches'
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_shared_student',
    'driver_context_other',
    array['waiting', 'accepted', 'in_progress']
  )->>'hasActiveRide',
  'false',
  'shared rides do not qualify for another payment recipient'
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_shared_student',
    'driver_context_2',
    array['waiting', 'accepted']
  )->>'hasActiveRide',
  'false',
  'rides outside the supplied active statuses do not qualify'
);

select extensions.is(
  api.get_student_driver_active_ride_payment_context(
    'driver_context_unassigned_student',
    'driver_context_1',
    array['waiting', 'accepted', 'in_progress']
  )->>'hasActiveRide',
  'false',
  'unassigned active rides do not qualify'
);

select * from extensions.finish();

rollback;
