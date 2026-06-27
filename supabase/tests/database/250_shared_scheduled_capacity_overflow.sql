begin;

update public.app_config
   set value_int = 2,
       updated_at = (extract(epoch from now()) * 1000)::bigint
 where key = 'shared_scheduled_max_drivers_per_departure';
select extensions.plan(16);

select extensions.ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,text,integer,integer,bigint,bigint,integer,integer,integer,text,text,bigint,bigint,bigint,text,integer,integer)',
    'EXECUTE'
  ),
  'service_role can execute the full shared scheduled create RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,text,integer,integer,bigint,bigint,integer,integer,integer,text,text,bigint,bigint,bigint,text,integer,integer)',
    'EXECUTE'
  ),
  'anon cannot execute the full shared scheduled create RPC'
);

select extensions.ok(
  not pg_catalog.has_function_privilege(
    'authenticated',
    'api.create_ride_request(text,text,text,double precision,double precision,text,double precision,double precision,text,text,text,text,text,text,integer,integer,bigint,bigint,integer,integer,integer,text,text,bigint,bigint,bigint,text,integer,integer)',
    'EXECUTE'
  ),
  'authenticated cannot execute the full shared scheduled create RPC'
);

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
  4102460399000::bigint,
  4102460399000::bigint,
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
  'gate_9'::text,
  'Gate 9'::text,
  11.852::double precision,
  13.15::double precision,
  'engineering_phase4'::text,
  11.867::double precision,
  13.182::double precision,
  'Engineering'::text,
  'scheduled_capacity_student_b'::text,
  'Student B'::text,
  '+2348000001002'::text,
  '6:20 AM'::text,
  'shared'::text,
  4::integer,
  5::integer,
  4102460399001::bigint,
  4102460399001::bigint,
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
     where ride_type = 'shared'
       and schedule_type = 'scheduled'
       and scheduled_departure_at = 4102464000000
       and status = 'waiting_for_match'
  ),
  2,
  'scheduled departure can hold partial pools across different route batches up to the fleet limit'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_capacity_overflow'::text,
      'hostel_gate'::text,
      'Hostel Gate'::text,
      11.845::double precision,
      13.149::double precision,
      'law_phase4'::text,
      11.871::double precision,
      13.189::double precision,
      'Law'::text,
      'scheduled_capacity_student_c'::text,
      'Student C'::text,
      '+2348000001003'::text,
      '6:20 AM'::text,
      'shared'::text,
      2::integer,
      5::integer,
      4102460399002::bigint,
      4102460399002::bigint,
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
  'scheduled departure returns scheduled_batch_full when fleet capacity is consumed and no batch group fits'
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
      4102460399005::bigint,
      4102460399005::bigint,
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
  'scheduled departure still accepts requests that fit an existing open group in the same batch'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_capacity_overflow_again'::text,
      'hostel_gate'::text,
      'Hostel Gate'::text,
      11.845::double precision,
      13.149::double precision,
      'law_phase4'::text,
      11.871::double precision,
      13.189::double precision,
      'Law'::text,
      'scheduled_capacity_student_d'::text,
      'Student D'::text,
      '+2348000001004'::text,
      '6:20 AM'::text,
      'shared'::text,
      2::integer,
      5::integer,
      4102460399003::bigint,
      4102460399003::bigint,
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
  'full scheduled departure returns the next available 20-minute alternative'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_dispatch_cutoff_exact_rpc'::text,
      'gate_8'::text,
      'Gate 8'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_exact'::text,
      'Student Exact'::text,
      '+2348000001999'::text,
      '6:40 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102461600000::bigint,
      4102461600000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102465200000::bigint,
      4102467600000::bigint,
      4102461600000::bigint,
      null::text,
      10::integer
    )->>'status'
  ),
  'waiting_for_match',
  'scheduled RPC allows requests at the exact dispatch cutoff'
);

select extensions.is(
  (
    select dispatch_at
      from public.rides
     where id = 'scheduled_dispatch_cutoff_exact_rpc'
  ),
  4102461600000::bigint,
  'scheduled RPC stores the recomputed dispatch cutoff for exact-cutoff bookings'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_dispatch_cutoff_exact_stale_client_dispatch'::text,
      'gate_8'::text,
      'Gate 8'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_exact_stale_dispatch'::text,
      'Student Exact Stale Dispatch'::text,
      '+2348000001998'::text,
      '6:40 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102461600000::bigint,
      4102461600000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102465200000::bigint,
      4102467600000::bigint,
      1::bigint,
      null::text,
      10::integer
    )->>'status'
  ),
  'waiting_for_match',
  'scheduled RPC ignores stale client dispatchAt when the recomputed cutoff is still valid'
);

select extensions.is(
  (
    select dispatch_at
      from public.rides
     where id = (
       api.create_ride_request(
         'scheduled_dispatch_cutoff_exact_stale_client_dispatch'::text,
         'gate_8'::text,
         'Gate 8'::text,
         11.855::double precision,
         13.152::double precision,
         'library_phase4'::text,
         11.86::double precision,
         13.16::double precision,
         'Library'::text,
         'scheduled_capacity_student_exact_stale_dispatch'::text,
         'Student Exact Stale Dispatch'::text,
         '+2348000001998'::text,
         '6:40 AM'::text,
         'shared'::text,
         1::integer,
         5::integer,
         4102461600000::bigint,
         4102461600000::bigint,
         1000::integer,
         5000::integer,
         10000::integer,
         'scheduled'::text,
         '2100-01-01'::text,
         4102465200000::bigint,
         4102467600000::bigint,
         1::bigint,
         null::text,
         10::integer
       )->>'rideId'
     )
  ),
  4102461600000::bigint,
  'scheduled RPC persists the recomputed dispatch cutoff instead of stale client dispatchAt'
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
      '6:40 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102461600001::bigint,
      4102461600001::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102465200000::bigint,
      4102467600000::bigint,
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
    api.create_ride_request(
      'scheduled_dispatch_cutoff_closed_late_client_dispatch'::text,
      'gate_8'::text,
      'Gate 8'::text,
      11.855::double precision,
      13.152::double precision,
      'library_phase4'::text,
      11.86::double precision,
      13.16::double precision,
      'Library'::text,
      'scheduled_capacity_student_late_dispatch'::text,
      'Student Late Dispatch'::text,
      '+2348000001006'::text,
      '6:40 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102461600001::bigint,
      4102461600001::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102465200000::bigint,
      4102467600000::bigint,
      4102465200000::bigint,
      null::text,
      10::integer
    )->>'reason'
  ),
  'scheduled_dispatch_window_closed',
  'scheduled RPC ignores late client dispatchAt and still rejects after the recomputed cutoff'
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

select extensions.is(
  (
    select count(*)::integer
      from public.rides
     where id = 'scheduled_dispatch_cutoff_closed_late_client_dispatch'
  ),
  0,
  'late client dispatchAt rejection also does not create a ride'
);

select * from extensions.finish();

rollback;
