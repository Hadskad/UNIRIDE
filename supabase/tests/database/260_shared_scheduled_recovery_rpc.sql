begin;

select extensions.plan(8);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.cancel_shared_seat(text,text,bigint,bigint)',
    'EXECUTE'
  ),
  'service_role can execute shared seat cancellation RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.cancel_shared_seat(text,text,bigint,bigint)',
    'EXECUTE'
  ),
  'anon cannot execute shared seat cancellation RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.cancel_shared_seat(text,text,bigint,bigint)',
    'EXECUTE'
  ),
  'authenticated cannot execute shared seat cancellation RPC'
);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.get_current_or_latest_scheduled_ride(text)',
    'EXECUTE'
  ),
  'service_role can execute scheduled ride recovery RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.get_current_or_latest_scheduled_ride(text)',
    'EXECUTE'
  ),
  'anon cannot execute scheduled ride recovery RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.get_current_or_latest_scheduled_ride(text)',
    'EXECUTE'
  ),
  'authenticated cannot execute scheduled ride recovery RPC'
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
  scheduled_date,
  scheduled_departure_at,
  latest_arrival_at,
  dispatch_at,
  schedule_group_key,
  student_id,
  student_name,
  student_phone,
  scheduled_time_label,
  cancelled_at,
  created_at,
  updated_at
) values
(
  'scheduled_recovery_direct_old',
  'gate_recovery',
  'Gate Recovery',
  11.855,
  13.152,
  'library_recovery',
  11.86,
  13.16,
  'Library',
  'cancelled',
  'shared',
  1,
  5,
  1,
  'scheduled',
  '2026-06-04',
  4102464000000,
  4102466400000,
  4102460400000,
  'gate_recovery:library_recovery:4102464000000',
  'scheduled_recovery_student',
  'Direct Student',
  '+2348000002001',
  '6:20 AM',
  2500,
  2000,
  2500
),
(
  'scheduled_recovery_passenger_new',
  'gate_recovery',
  'Gate Recovery',
  11.855,
  13.152,
  'library_recovery',
  11.86,
  13.16,
  'Library',
  'cancelled',
  'shared',
  2,
  5,
  1,
  'scheduled',
  '2026-06-04',
  4102464000000,
  4102466400000,
  4102460400000,
  'gate_recovery:library_recovery:4102464000000',
  null,
  null,
  null,
  '6:20 AM',
  5000,
  4000,
  5000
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
  '00000000-0000-0000-0000-000000000260'::uuid,
  'scheduled_recovery_passenger_new',
  'scheduled_recovery_student',
  'Passenger Student',
  '+2348000002002',
  2,
  'cancelled',
  4000,
  5000
);

select extensions.is(
  api.get_current_or_latest_scheduled_ride('scheduled_recovery_student')->>'id',
  'scheduled_recovery_passenger_new',
  'scheduled recovery RPC returns the newest scheduled ride across direct and passenger history'
);

select extensions.is(
  api.get_current_or_latest_scheduled_ride('scheduled_recovery_student')->>'passenger_status',
  'cancelled',
  'scheduled recovery RPC includes passenger scoped metadata'
);

select * from extensions.finish();

rollback;
