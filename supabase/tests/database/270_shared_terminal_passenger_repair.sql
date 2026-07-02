begin;

select extensions.plan(3);

select api.create_ride_request(
  'shared_terminal_repair_group'::text,
  'gate_7'::text,
  'Gate 7'::text,
  11.857::double precision,
  13.154::double precision,
  'admin_block'::text,
  11.867::double precision,
  13.164::double precision,
  'Admin Block'::text,
  'shared_terminal_repair_student_a'::text,
  'Student A'::text,
  '+2348000000101'::text,
  null::text,
  'shared'::text,
  4::integer,
  5::integer,
  3000::bigint,
  3000::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.create_ride_request(
  'shared_terminal_repair_joiner'::text,
  'gate_7'::text,
  'Gate 7'::text,
  11.857::double precision,
  13.154::double precision,
  'admin_block'::text,
  11.867::double precision,
  13.164::double precision,
  'Admin Block'::text,
  'shared_terminal_repair_student_b'::text,
  'Student B'::text,
  '+2348000000102'::text,
  null::text,
  'shared'::text,
  2::integer,
  5::integer,
  3100::bigint,
  3100::bigint,
  1000::integer,
  5000::integer,
  10000::integer
);

select api.claim_ride_acceptance(
  'shared_terminal_repair_group',
  'driver_terminal_repair',
  'Driver Repair',
  '+2348111111112',
  'Keke Repair',
  3200
);

select api.complete_active_ride(
  'shared_terminal_repair_group',
  'driver_terminal_repair',
  3300,
  3300
);

update public.ride_passengers
   set status = 'active',
       updated_at = 3400
 where ride_id = 'shared_terminal_repair_group'
   and student_id = 'shared_terminal_repair_student_a';

select extensions.is(
  (
    select status
      from public.ride_passengers
     where ride_id = 'shared_terminal_repair_group'
       and student_id = 'shared_terminal_repair_student_a'
  ),
  'active',
  'test setup restores a stale active passenger row on a completed ride'
);

select extensions.is(
  (
    api.create_ride_request(
      'shared_terminal_repair_next_ride'::text,
      'gate_7'::text,
      'Gate 7'::text,
      11.857::double precision,
      13.154::double precision,
      'library_annex'::text,
      11.868::double precision,
      13.168::double precision,
      'Library Annex'::text,
      'shared_terminal_repair_student_a'::text,
      'Student A'::text,
      '+2348000000101'::text,
      null::text,
      'shared'::text,
      1::integer,
      5::integer,
      3500::bigint,
      3500::bigint,
      1000::integer,
      5000::integer,
      10000::integer
    )->>'ok'
  )::boolean,
  true,
  'create_ride_request repairs a stale terminal passenger row before rebooking'
);

select extensions.is(
  (
    select status
      from public.ride_passengers
     where ride_id = 'shared_terminal_repair_group'
       and student_id = 'shared_terminal_repair_student_a'
  ),
  'completed',
  'stale terminal passenger row is repaired back to completed'
);

select * from extensions.finish();

rollback;
