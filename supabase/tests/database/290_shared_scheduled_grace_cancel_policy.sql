begin;

select extensions.plan(3);

select api.create_ride_request(
  'shared_grace_cancel_blocked'::text,
  'gate_grace_cancel'::text,
  'Gate Grace Cancel'::text,
  11.855::double precision,
  13.152::double precision,
  'library_grace_cancel'::text,
  11.860::double precision,
  13.160::double precision,
  'Library'::text,
  'shared_grace_cancel_student'::text,
  'Student Grace'::text,
  '+2348000002901'::text,
  '6:20 AM'::text,
  'shared'::text,
  1::integer,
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
  4102460400000::bigint,
  null::text,
  10::integer,
  60::integer
);

update public.rides
   set status = 'accepted',
       student_status_detail = 'driver_assigned',
       driver_id = 'driver_grace_cancel',
       driver_name = 'Driver Grace',
       driver_phone = '+2348111112901',
       vehicle_info = 'GRC-001',
       updated_at = 4102463999000
 where id = 'shared_grace_cancel_blocked';

update public.ride_passengers
   set no_show_grace_started_at = 4102464000000,
       no_show_grace_ends_at = 4102464300000,
       updated_at = 4102464000000
 where ride_id = 'shared_grace_cancel_blocked'
   and student_id = 'shared_grace_cancel_student';

select extensions.is(
  (
    api.cancel_shared_seat(
      'shared_grace_cancel_blocked'::text,
      'shared_grace_cancel_student'::text,
      4102464001000::bigint,
      4102464001000::bigint
    )->>'reason'
  ),
  'grace_window',
  'passenger-scoped grace blocks shared scheduled seat cancellation'
);

select extensions.is(
  (
    select status
      from public.ride_passengers
     where ride_id = 'shared_grace_cancel_blocked'
       and student_id = 'shared_grace_cancel_student'
  ),
  'active',
  'blocked cancellation leaves the passenger active'
);

select extensions.is(
  (
    select status
      from public.rides
     where id = 'shared_grace_cancel_blocked'
  ),
  'accepted',
  'blocked cancellation leaves the accepted ride alive'
);

select * from extensions.finish();

rollback;
