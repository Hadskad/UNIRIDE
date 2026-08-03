begin;

select extensions.plan(6);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.get_student_active_ride_payment_context(text,text[])',
    'EXECUTE'
  ),
  'service_role can read student payment ride context'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.get_student_active_ride_payment_context(text,text[])',
    'EXECUTE'
  ),
  'anon cannot read student payment ride context'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.get_student_active_ride_payment_context(text,text[])',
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
  scheduled_time_label,
  created_at,
  updated_at
) values
(
  'payment_context_direct',
  'gate_payment_context',
  'Gate',
  11.855,
  13.152,
  'library_payment_context',
  11.86,
  13.16,
  'Library',
  'accepted',
  'private',
  1,
  1,
  1,
  'now',
  'payment_context_direct_student',
  'Direct Student',
  '+2348000000370',
  'Now',
  1000,
  2000
),
(
  'payment_context_shared',
  'gate_payment_context',
  'Gate',
  11.855,
  13.152,
  'library_payment_context',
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
  '6:20 AM',
  3000,
  4000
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
  '00000000-0000-0000-0000-000000000370'::uuid,
  'payment_context_shared',
  'payment_context_shared_student',
  'Shared Student',
  '+2348000000371',
  1,
  'active',
  3000,
  4000
);

select extensions.is(
  api.get_student_active_ride_payment_context(
    'payment_context_direct_student',
    array['accepted', 'in_progress']
  )->>'rideId',
  'payment_context_direct',
  'direct active rides qualify for payment pricing'
);

select extensions.is(
  api.get_student_active_ride_payment_context(
    'payment_context_shared_student',
    array['accepted', 'in_progress']
  )->>'rideId',
  'payment_context_shared',
  'active shared passengers qualify for payment pricing'
);

select extensions.is(
  api.get_student_active_ride_payment_context(
    'payment_context_no_ride_student',
    array['accepted', 'in_progress']
  )->>'hasActiveRide',
  'false',
  'students without an active ride receive no-ride pricing'
);

select * from extensions.finish();

rollback;
