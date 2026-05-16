begin;

select extensions.plan(7);

select api.create_ride_request(
  'shared_lifecycle_complete'::text,
  'gate_5'::text,
  'Gate 5'::text,
  11.855::double precision,
  13.152::double precision,
  'complex'::text,
  11.86::double precision,
  13.16::double precision,
  'Complex'::text,
  'shared_lifecycle_student_a'::text,
  'Student A'::text,
  '+2348000000001'::text,
  null::text,
  'shared'::text,
  3::integer,
  5::integer,
  1000::bigint,
  1000::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.create_ride_request(
  'shared_lifecycle_complete_joiner'::text,
  'gate_5'::text,
  'Gate 5'::text,
  11.855::double precision,
  13.152::double precision,
  'complex'::text,
  11.86::double precision,
  13.16::double precision,
  'Complex'::text,
  'shared_lifecycle_student_b'::text,
  'Student B'::text,
  '+2348000000002'::text,
  null::text,
  'shared'::text,
  2::integer,
  5::integer,
  1100::bigint,
  1100::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (select status from public.rides where id = 'shared_lifecycle_complete'),
  'waiting',
  'full shared group dispatches to waiting'
);

select api.claim_ride_acceptance(
  'shared_lifecycle_complete',
  'driver_shared_lifecycle',
  'Driver',
  '+2348111111111',
  'Keke',
  1200
);

select api.complete_active_ride(
  'shared_lifecycle_complete',
  'driver_shared_lifecycle',
  1300,
  1300
);

select extensions.is(
  (
    select count(*)::integer
      from public.ride_passengers
     where ride_id = 'shared_lifecycle_complete'
       and status = 'active'
  ),
  0,
  'completed shared ride has no active passenger rows'
);

select extensions.is(
  (
    select count(*)::integer
      from public.ride_passengers
     where ride_id = 'shared_lifecycle_complete'
       and status = 'completed'
  ),
  2,
  'completed shared ride terminalizes all active passenger rows'
);

select extensions.is(
  (
    api.create_ride_request(
      'shared_lifecycle_after_complete'::text,
      'gate_5'::text,
      'Gate 5'::text,
      11.855::double precision,
      13.152::double precision,
      'library'::text,
      11.861::double precision,
      13.161::double precision,
      'Library'::text,
      'shared_lifecycle_student_a'::text,
      'Student A'::text,
      '+2348000000001'::text,
      null::text,
      'shared'::text,
      1::integer,
      5::integer,
      1400::bigint,
      1400::bigint,
      1000::integer,
      5000::integer,
      10000::integer
    )->>'ok'
  )::boolean,
  true,
  'student can create a new ride after completed shared passenger row is released'
);

select api.create_ride_request(
  'shared_lifecycle_cancel'::text,
  'gate_4'::text,
  'Gate 4'::text,
  11.854::double precision,
  13.151::double precision,
  'clinic'::text,
  11.862::double precision,
  13.162::double precision,
  'Clinic'::text,
  'shared_lifecycle_student_c'::text,
  'Student C'::text,
  '+2348000000003'::text,
  null::text,
  'shared'::text,
  4::integer,
  5::integer,
  2000::bigint,
  2000::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.create_ride_request(
  'shared_lifecycle_cancel_joiner'::text,
  'gate_4'::text,
  'Gate 4'::text,
  11.854::double precision,
  13.151::double precision,
  'clinic'::text,
  11.862::double precision,
  13.162::double precision,
  'Clinic'::text,
  'shared_lifecycle_student_d'::text,
  'Student D'::text,
  '+2348000000004'::text,
  null::text,
  'shared'::text,
  1::integer,
  5::integer,
  2100::bigint,
  2100::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.cancel_waiting_or_accepted_ride(
  'shared_lifecycle_cancel',
  'shared_lifecycle_student_c',
  2200,
  2200
);

select extensions.is(
  (
    select count(*)::integer
      from public.ride_passengers
     where ride_id = 'shared_lifecycle_cancel'
       and status = 'active'
  ),
  0,
  'cancelled dispatched shared ride has no active passenger rows'
);

select extensions.is(
  (
    select count(*)::integer
      from public.ride_passengers
     where ride_id = 'shared_lifecycle_cancel'
       and status = 'cancelled'
  ),
  2,
  'cancelled dispatched shared ride terminalizes all active passenger rows'
);

select extensions.is(
  (
    api.create_ride_request(
      'shared_lifecycle_after_cancel'::text,
      'gate_4'::text,
      'Gate 4'::text,
      11.854::double precision,
      13.151::double precision,
      'ict'::text,
      11.863::double precision,
      13.163::double precision,
      'ICT'::text,
      'shared_lifecycle_student_c'::text,
      'Student C'::text,
      '+2348000000003'::text,
      null::text,
      'shared'::text,
      1::integer,
      5::integer,
      2300::bigint,
      2300::bigint,
      1000::integer,
      5000::integer,
      10000::integer
    )->>'ok'
  )::boolean,
  true,
  'student can create a new ride after cancelled shared passenger row is released'
);

select * from extensions.finish();

rollback;
