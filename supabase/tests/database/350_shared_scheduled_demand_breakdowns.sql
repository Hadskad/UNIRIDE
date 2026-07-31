begin;

select extensions.plan(11);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.get_shared_scheduled_demand_metrics(bigint,bigint,bigint,integer,integer)',
    'EXECUTE'
  ),
  'service_role can read shared scheduled demand metrics'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.get_shared_scheduled_demand_metrics(bigint,bigint,bigint,integer,integer)',
    'EXECUTE'
  ),
  'authenticated clients cannot read shared scheduled demand metrics directly'
);

select extensions.ok(
  pg_catalog.has_column(
    'internal',
    'shared_scheduled_booking_attempts',
    'pickup_name'
  ),
  'booking attempts retain route dimensions'
);

select api.create_ride_request(
  'demand_snapshot_request'::text,
  'snapshot_gate'::text,
  'Snapshot Gate'::text,
  11.855::double precision,
  13.152::double precision,
  'snapshot_library'::text,
  11.86::double precision,
  13.16::double precision,
  'Snapshot Library'::text,
  'snapshot_student'::text,
  'Snapshot Student'::text,
  '+2348000001999'::text,
  '6:20 AM'::text,
  'shared'::text,
  1::integer,
  1::integer,
  4102459799000::bigint,
  4102459799000::bigint,
  1000::integer,
  5000::integer,
  10000::integer,
  'scheduled'::text,
  '2100-01-01'::text,
  4102464000000::bigint,
  4102466400000::bigint,
  4102463100000::bigint,
  null::text,
  12::integer,
  45::integer
);

select extensions.is(
  (
    select pickup_name
      from internal.shared_scheduled_booking_attempts
     where request_id = 'demand_snapshot_request'
  ),
  'Snapshot Gate',
  'the booking wrapper snapshots route dimensions atomically'
);

update internal.shared_scheduled_metrics_metadata
   set tracking_complete_from = 1000,
       updated_at = 1000
 where singleton = true;

insert into internal.shared_scheduled_booking_attempts (
  request_id, student_id, ride_id, passenger_id, attempted_at,
  scheduled_departure_at, outcome, grouped_at, completed_at, pickup_id,
  pickup_name, destination_id, destination_name, scheduled_time_label,
  created_at, updated_at
) values
  (
    'demand_request_1', 'student_1', 'demand_ride_1',
    extensions.gen_random_uuid(), 2000,
    (extract(epoch from '2100-01-04 06:20:00+01'::timestamptz) * 1000)::bigint,
    'admitted', 2100, 2200, 'gate', 'Gate', 'engineering', 'Engineering',
    '6:20 AM', 2000, 2200
  ),
  (
    'demand_request_2', 'student_2', 'demand_ride_2',
    extensions.gen_random_uuid(), 3000,
    (extract(epoch from '2100-01-11 06:20:00+01'::timestamptz) * 1000)::bigint,
    'admitted', null, null, 'gate', 'Gate', 'engineering', 'Engineering',
    '6:20 AM', 3000, 3000
  ),
  (
    'demand_request_3', 'student_3', null, null, 4000,
    (extract(epoch from '2100-01-04 06:40:00+01'::timestamptz) * 1000)::bigint,
    'batch_full', null, null, 'hostel', 'Hostel', 'law', 'Law',
    '6:40 AM', 4000, 4000
  );

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      ->>'routeTotalRows'
  )::integer,
  2,
  'route aggregation reports every distinct weekday, slot, and route row'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      #>>'{demandByRoute,0,requested}'
  )::integer,
  2,
  'the same weekday route and slot aggregate across scheduled dates'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      #>>'{demandByRoute,0,grouped}'
  )::integer,
  1,
  'route aggregation counts grouped requests per request'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      #>>'{demandByTime,0,served}'
  )::integer,
  1,
  'time aggregation counts served requests in the exact slot'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      #>>'{demandByTime,1,batchFull}'
  )::integer,
  1,
  'time aggregation counts Batch Full responses in their exact slot'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      ->>'totalRideRequests'
  )::integer,
  3,
  'dashboard summary and breakdowns share the same request cohort'
);

select extensions.is(
  (
    api.get_shared_scheduled_demand_metrics(1000, 5000, 5000, 0, 50)
      ->>'unattributedRequestCount'
  )::integer,
  0,
  'fully attributed attempts report complete route coverage'
);

select * from extensions.finish();

rollback;
