begin;

select extensions.plan(10);

select extensions.is(
  (
    select internal.shared_route_lock_key('gate_5', 'complex')
  ),
  (
    select internal.shared_route_lock_key('gate_5', 'complex')
  ),
  'shared route lock key is stable for the same exact route'
);

select extensions.isnt(
  (
    select internal.shared_route_lock_key('gate_5', 'complex')
  ),
  (
    select internal.shared_route_lock_key('gate_4', 'complex')
  ),
  'shared route lock key differs for different exact routes'
);

select api.create_ride_request(
  'shared_lock_simple_a'::text,
  'gate_5'::text,
  'Gate 5'::text,
  11.855::double precision,
  13.152::double precision,
  'complex'::text,
  11.86::double precision,
  13.16::double precision,
  'Complex'::text,
  'shared_lock_simple_student_a'::text,
  'Student A'::text,
  '+2348000000101'::text,
  null::text,
  'shared'::text,
  4::integer,
  5::integer,
  1000::bigint,
  1000::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.create_ride_request(
  'shared_lock_simple_b'::text,
  'gate_5'::text,
  'Gate 5'::text,
  11.855::double precision,
  13.152::double precision,
  'complex'::text,
  11.86::double precision,
  13.16::double precision,
  'Complex'::text,
  'shared_lock_simple_student_b'::text,
  'Student B'::text,
  '+2348000000102'::text,
  null::text,
  'shared'::text,
  1::integer,
  5::integer,
  1100::bigint,
  1100::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (select status from public.rides where id = 'shared_lock_simple_a'),
  'waiting',
  '4 plus 1 seats fills and dispatches the oldest shared group'
);

select extensions.is(
  (select seat_count from public.rides where id = 'shared_lock_simple_a'),
  5,
  'filled simple shared group has five booked seats'
);

select api.create_ride_request(
  'shared_lock_scattered_a'::text,
  'senate'::text,
  'Senate'::text,
  11.851::double precision,
  13.151::double precision,
  'ict'::text,
  11.861::double precision,
  13.161::double precision,
  'ICT'::text,
  'shared_lock_scattered_student_a'::text,
  'Student A'::text,
  '+2348000000201'::text,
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
  'shared_lock_scattered_b'::text,
  'senate'::text,
  'Senate'::text,
  11.851::double precision,
  13.151::double precision,
  'ict'::text,
  11.861::double precision,
  13.161::double precision,
  'ICT'::text,
  'shared_lock_scattered_student_b'::text,
  'Student B'::text,
  '+2348000000202'::text,
  null::text,
  'shared'::text,
  2::integer,
  5::integer,
  2100::bigint,
  2100::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (select seat_count from public.rides where id = 'shared_lock_scattered_a'),
  4,
  '2-seat request does not overfill oldest 4-seat group'
);

select extensions.is(
  (select seat_count from public.rides where id = 'shared_lock_scattered_b'),
  2,
  '2-seat request creates a second compatible group when oldest has only one free seat'
);

select api.create_ride_request(
  'shared_lock_scattered_c'::text,
  'senate'::text,
  'Senate'::text,
  11.851::double precision,
  13.151::double precision,
  'ict'::text,
  11.861::double precision,
  13.161::double precision,
  'ICT'::text,
  'shared_lock_scattered_student_c'::text,
  'Student C'::text,
  '+2348000000203'::text,
  null::text,
  'shared'::text,
  1::integer,
  5::integer,
  2200::bigint,
  2200::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (select status from public.rides where id = 'shared_lock_scattered_a'),
  'waiting',
  '1-seat request fills oldest compatible group before newer groups'
);

select api.create_ride_request(
  'shared_lock_scattered_d'::text,
  'senate'::text,
  'Senate'::text,
  11.851::double precision,
  13.151::double precision,
  'ict'::text,
  11.861::double precision,
  13.161::double precision,
  'ICT'::text,
  'shared_lock_scattered_student_d'::text,
  'Student D'::text,
  '+2348000000204'::text,
  null::text,
  'shared'::text,
  3::integer,
  5::integer,
  2300::bigint,
  2300::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select extensions.is(
  (select status from public.rides where id = 'shared_lock_scattered_b'),
  'waiting',
  '3-seat request fills the next oldest compatible group'
);

select extensions.is(
  (
    select count(*)::integer
      from public.rides
     where pickup_id = 'senate'
       and destination_id = 'ict'
       and ride_type = 'shared'
  ),
  2,
  'scattered seat requests produce two shared groups, not fragmented extras'
);

select extensions.is(
  (
    select max(seat_count)::integer
      from public.rides
     where pickup_id = 'senate'
       and destination_id = 'ict'
       and ride_type = 'shared'
  ),
  5,
  'scattered shared groups never exceed seat capacity'
);

select * from extensions.finish();

rollback;
