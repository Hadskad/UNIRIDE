begin;

select extensions.plan(12);

select api.create_ride_request(
  'scheduled_dispatch_due'::text,
  'gate_6'::text,
  'Gate 6'::text,
  11.855::double precision,
  13.152::double precision,
  'library'::text,
  11.86::double precision,
  13.16::double precision,
  'Library'::text,
  'scheduled_dispatch_student_a'::text,
  'Student A'::text,
  '+2348000000001'::text,
  '6:20 AM'::text,
  'shared'::text,
  4::integer,
  5::integer,
  4102459799000::bigint,
  4102459799000::bigint,
  1000::integer,
  5000::integer,
  10000::integer,
  'scheduled'::text,
  '2100-01-01'::text,
  4102464000000::bigint,
  4102466400000::bigint,
  4102460400000::bigint,
  null::text,
  10::integer,
  60::integer
);

select api.create_ride_request(
  'scheduled_dispatch_due_joiner'::text,
  'gate_6'::text,
  'Gate 6'::text,
  11.855::double precision,
  13.152::double precision,
  'library'::text,
  11.86::double precision,
  13.16::double precision,
  'Library'::text,
  'scheduled_dispatch_student_b'::text,
  'Student B'::text,
  '+2348000000002'::text,
  '6:20 AM'::text,
  'shared'::text,
  2::integer,
  5::integer,
  4102459799001::bigint,
  4102459799001::bigint,
  1000::integer,
  5000::integer,
  10000::integer,
  'scheduled'::text,
  '2100-01-01'::text,
  4102464000000::bigint,
  4102466400000::bigint,
  4102460400000::bigint,
  null::text,
  10::integer,
  60::integer
);

select extensions.is(
  (select status from public.rides where id = 'scheduled_dispatch_due'),
  'scheduled_confirmed',
  'full shared scheduled pool is confirmed before dispatch'
);

select extensions.is(
  api.claim_ride_acceptance(
    'scheduled_dispatch_due',
    'driver_too_early',
    'Driver Too Early',
    '+2348000000099',
    'EARLY-1',
    999500
  )->>'reason',
  'not_waiting',
  'scheduled pools cannot be accepted before dispatch opens waiting state'
);

select extensions.is(
  (
    api.dispatch_due_scheduled_rides(
      4102460399999::bigint,
      10::integer,
      1000::integer,
      5000::integer,
      10000::integer
    )->>'dispatchedCount'
  )::integer,
  0,
  'scheduled dispatch ignores pools before dispatch_at'
);

select extensions.is(
  (
    api.dispatch_due_scheduled_rides(
      4102460400000::bigint,
      10::integer,
      1000::integer,
      5000::integer,
      10000::integer
    )->>'dispatchedCount'
  )::integer,
  1,
  'scheduled dispatch claims due confirmed pools'
);

select extensions.is(
  (select status from public.rides where id = 'scheduled_dispatch_due'),
  'waiting',
  'scheduled dispatch opens the pool for driver matching'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.ride_search_state
     where ride_id = 'scheduled_dispatch_due'
       and status = 'searching'
       and current_step = 1
       and max_step = 1
       and current_radius_meters = 5000
       and max_radius_meters = 5000
       and created_at = 4102460400000
  ),
  1,
  'scheduled dispatch creates a first-step search state at dispatch time'
);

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
  schedule_type,
  scheduled_date,
  scheduled_departure_at,
  latest_arrival_at,
  dispatch_at,
  schedule_group_key,
  created_at,
  updated_at
) values
  (
    'scheduled_dispatch_due',
    'driver_scheduled_winner',
    'pending',
    1,
    200,
    'Gate 6',
    11.855,
    13.152,
    'Library',
    11.86,
    13.16,
    '6:20 AM',
    'scheduled',
    '2100-01-01',
    4102464000000,
    4102466400000,
    4102460400000,
    'gate_6:library:2100-01-01:4102464000000',
    4102460400000,
    4102460400000
  ),
  (
    'scheduled_dispatch_due',
    'driver_scheduled_loser',
    'pending',
    1,
    250,
    'Gate 6',
    11.855,
    13.152,
    'Library',
    11.86,
    13.16,
    '6:20 AM',
    'scheduled',
    '2100-01-01',
    4102464000000,
    4102466400000,
    4102460400000,
    'gate_6:library:2100-01-01:4102464000000',
    4102460400000,
    4102460400000
  );

select extensions.ok(
  coalesce(
    (
      api.claim_ride_acceptance(
        'scheduled_dispatch_due',
        'driver_scheduled_winner',
        'Driver Scheduled Winner',
        '+2348000000100',
        'WIN-1',
        1000001
      )->>'ok'
    )::boolean,
    false
  ),
  'scheduled pools can be accepted after dispatch opens waiting state'
);

select extensions.is(
  (
    select status
      from internal.driver_offers
     where ride_id = 'scheduled_dispatch_due'
       and driver_id = 'driver_scheduled_loser'
  ),
  'withdrawn',
  'scheduled acceptance withdraws sibling pending offers'
);

select extensions.is(
  (
    select schedule_type || ':' || scheduled_date || ':' || scheduled_departure_at::text
      from internal.driver_offers
     where ride_id = 'scheduled_dispatch_due'
       and driver_id = 'driver_scheduled_winner'
  ),
  'scheduled:2100-01-01:4102464000000',
  'scheduled acceptance preserves winning offer schedule metadata'
);

select extensions.is(
  (
    select status
      from internal.ride_search_state
     where ride_id = 'scheduled_dispatch_due'
  ),
  'matched',
  'scheduled acceptance marks search state matched'
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where aggregate_id = 'scheduled_dispatch_due'
       and event_type = 'ride.requested'
       and dedupe_key = 'ride.requested:scheduled_dispatch_due'
  ),
  1,
  'scheduled dispatch enqueues one ride.requested event'
);

select api.dispatch_due_scheduled_rides(
  4102460460000::bigint,
  10::integer,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where aggregate_id = 'scheduled_dispatch_due'
       and event_type = 'ride.requested'
       and dedupe_key = 'ride.requested:scheduled_dispatch_due'
  ),
  1,
  'scheduled dispatch retries do not duplicate ride.requested events'
);

select * from extensions.finish();

rollback;
