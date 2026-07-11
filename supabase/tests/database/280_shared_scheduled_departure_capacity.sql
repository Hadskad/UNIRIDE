begin;

update public.app_config
   set value_int = 2,
       updated_at = (extract(epoch from now()) * 1000)::bigint
 where key = 'shared_scheduled_max_drivers_per_departure';
select extensions.plan(10);

select api.create_ride_request(
  'scheduled_departure_capacity_route_a'::text,
  'gate_capacity_a'::text,
  'Gate Capacity A'::text,
  11.855::double precision,
  13.152::double precision,
  'library_capacity_a'::text,
  11.860::double precision,
  13.160::double precision,
  'Library'::text,
  'scheduled_departure_capacity_student_a'::text,
  'Student A'::text,
  '+2348000002801'::text,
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

select extensions.is(
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  1,
  'first scheduled group creates a departure-capacity row'
);

select api.create_ride_request(
  'scheduled_departure_capacity_route_b'::text,
  'gate_capacity_b'::text,
  'Gate Capacity B'::text,
  11.852::double precision,
  13.150::double precision,
  'engineering_capacity_b'::text,
  11.867::double precision,
  13.182::double precision,
  'Engineering'::text,
  'scheduled_departure_capacity_student_b'::text,
  'Student B'::text,
  '+2348000002802'::text,
  '6:20 AM'::text,
  'shared'::text,
  4::integer,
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
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  2,
  'second route on the same departure increments the capacity row'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_departure_capacity_joiner'::text,
      'gate_capacity_a'::text,
      'Gate Capacity A'::text,
      11.855::double precision,
      13.152::double precision,
      'library_capacity_a'::text,
      11.860::double precision,
      13.160::double precision,
      'Library'::text,
      'scheduled_departure_capacity_student_joiner'::text,
      'Student Joiner'::text,
      '+2348000002803'::text,
      '6:20 AM'::text,
      'shared'::text,
      1::integer,
      5::integer,
      4102459799002::bigint,
      4102459799002::bigint,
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
    )->>'rideId'
  ),
  'scheduled_departure_capacity_route_a',
  'joinable requests still attach to the existing route-time batch'
);

select extensions.is(
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  2,
  'joining an existing scheduled batch does not consume another departure slot'
);

select extensions.is(
  (
    api.cancel_shared_seat(
      'scheduled_departure_capacity_route_b'::text,
      'scheduled_departure_capacity_student_b'::text,
      4102459799003::bigint,
      4102459799003::bigint
    )->>'status'
  ),
  'cancelled',
  'cancelling the only passenger in a batch fully cancels that group'
);

select extensions.is(
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  1,
  'fully cancelled scheduled groups free their departure slot'
);

select extensions.is(
  (
    api.create_ride_request(
      'scheduled_departure_capacity_route_c'::text,
      'gate_capacity_c'::text,
      'Gate Capacity C'::text,
      11.845::double precision,
      13.149::double precision,
      'law_capacity_c'::text,
      11.871::double precision,
      13.189::double precision,
      'Law'::text,
      'scheduled_departure_capacity_student_c'::text,
      'Student C'::text,
      '+2348000002804'::text,
      '6:20 AM'::text,
      'shared'::text,
      2::integer,
      5::integer,
      4102459799004::bigint,
      4102459799004::bigint,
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
    )->>'rideId'
  ),
  'scheduled_departure_capacity_route_c',
  'a new route can claim the freed departure slot'
);

select extensions.is(
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  2,
  'creating a replacement batch restores the departure count'
);

update internal.scheduled_departure_capacity
   set active_group_count = 0,
       updated_at = 4102459799010
 where scheduled_departure_at = 4102464000000;

select extensions.is(
  internal.repair_scheduled_departure_capacity(4102464000000)->>'ok',
  'true',
  'departure-capacity repair reports success for a specific departure'
);

select extensions.is(
  (
    select active_group_count
      from internal.scheduled_departure_capacity
     where scheduled_departure_at = 4102464000000
  ),
  2,
  'departure-capacity repair restores the durable count from ride rows'
);

select * from extensions.finish();

rollback;
