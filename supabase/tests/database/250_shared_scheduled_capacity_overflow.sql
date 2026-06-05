begin;

select extensions.plan(7);

select api.create_ride_request(
  'scheduled_capacity_pool_a'::text,
  'gate_7'::text,
  'Gate 7'::text,
  11.855::double precision,
  13.152::double precision,
  'library_phase4'::text,
  11.86::double precision,
  13.16::double precision,
  'Library'::text,
  'scheduled_capacity_student_a'::text,
  'Student A'::text,
  '+2348000001001'::text,
  '6:20 AM'::text,
  'shared'::text,
  4::integer,
  5::integer,
  4102464000000::bigint,
  4102464000000::bigint,
  1000::integer,
  5000::integer,
  10000::integer,
  'scheduled'::text,
  '2100-01-01'::text,
  4102464000000::bigint,
  4102466400000::bigint,
  4102463100000::bigint,
  null::text,
  10::integer
);

select api.create_ride_request(
  'scheduled_capacity_pool_b'::text,
  'gate_7'::text,
  'Gate 7'::text,
  11.855::double precision,
  13.152::double precision,
  'library_phase4'::text,
  11.86::double precision,
  13.16::double precision,
  'Library'::text,
  'scheduled_capacity_student_b'::text,
  'Student B'::text,
  '+2348000001002'::text,
  '6:20 AM'::text,
  'shared'::text,
  4::integer,
  5::integer,
  4102464000001::bigint,
  4102464000001::bigint,
  1000::integer,
  5000::integer,
  10000::integer,
  'scheduled'::text,
  '2100-01-01'::text,
  4102464000000::bigint,
  4102466400000::bigint,
  4102463100000::bigint,
  null::text,
  10::integer
);

select extensions.is(
  (
    select count(*)::integer
      from public.rides
     where pickup_id = 'gate_7'
       and destination_id = 'library_phase4'
       and schedule_type = 'scheduled'
       and scheduled_departure_at = 4102464000000
       and status = 'waiting_for_match'
  ),
  2,
  'scheduled batch creates partial pools up to the configured group limit'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_capacity_overflow'::text,
      'gate_7'::text,
      'Gate 7'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_c'::text,
      'Student C'::text,
      '+2348000001003'::text,
      '6:20 AM'::text,
      'shared'::text,
      2::integer,
      5::integer,
      4102464000002::bigint,
      4102464000002::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102464000000::bigint,
      4102466400000::bigint,
      4102463100000::bigint,
      null::text,
      10::integer
    )->>'reason'
  ),
  'scheduled_batch_full',
  'scheduled batch returns scheduled_batch_full when max groups are active and none can fit'
);

select extensions.is(
  (
    select count(*)::integer
      from public.rides
     where id = 'scheduled_capacity_overflow'
  ),
  0,
  'full scheduled batch rejection does not create a ride'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_capacity_joiner'::text,
      'gate_7'::text,
      'Gate 7'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_joiner'::text,
      'Student Joiner'::text,
      '+2348000001009'::text,
      '6:20 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102464000005::bigint,
      4102464000005::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102464000000::bigint,
      4102466400000::bigint,
      4102463100000::bigint,
      null::text,
      10::integer
    )->>'rideId'
  ),
  'scheduled_capacity_pool_a',
  'scheduled batch still accepts requests that fit an existing open group'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_capacity_overflow_again'::text,
      'gate_7'::text,
      'Gate 7'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_d'::text,
      'Student D'::text,
      '+2348000001004'::text,
      '6:20 AM'::text,
      'shared'::text,
      2::integer,
      5::integer,
      4102464000003::bigint,
      4102464000003::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102464000000::bigint,
      4102466400000::bigint,
      4102463100000::bigint,
      null::text,
      10::integer
    )->'alternatives'->0->>'scheduledTimeLabel'
  ),
  '6:40 AM',
  'full scheduled batch returns the next available 20-minute alternative'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_dispatch_cutoff_closed_rpc'::text,
      'gate_8'::text,
      'Gate 8'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_e'::text,
      'Student E'::text,
      '+2348000001005'::text,
      '6:20 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102464000004::bigint,
      4102464000004::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102464000000::bigint,
      4102466400000::bigint,
      1::bigint,
      null::text,
      10::integer
    )->>'reason'
  ),
  'scheduled_dispatch_window_closed',
  'scheduled RPC rejects requests after the dispatch cutoff'
);

select extensions.is(
  (
    select count(*)::integer
      from public.rides
     where id = 'scheduled_dispatch_cutoff_closed_rpc'
  ),
  0,
  'dispatch cutoff rejection does not create a ride'
);

select * from extensions.finish();

rollback;
