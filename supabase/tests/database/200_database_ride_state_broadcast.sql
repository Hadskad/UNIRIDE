begin;

select extensions.plan(11);

select extensions.isnt(
  to_regprocedure('api.broadcast_ride_state_snapshot(text,text,text,text)'),
  null,
  'api.broadcast_ride_state_snapshot exists'
);

select api.create_ride_request(
  'ride_state_broadcast_test',
  null,
  'Campus Gate',
  11.855,
  13.152,
  null,
  11.86,
  13.16,
  'Library',
  'student_broadcast',
  'Student Broadcast',
  '+2348000000000',
  '8:30 AM',
  1000,
  1000,
  1000,
  5000,
  10000
);

select api.claim_ride_acceptance(
  'ride_state_broadcast_test',
  'driver_broadcast',
  'Driver Broadcast',
  '+2348011111111',
  'ABC-123',
  2000
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where aggregate_id = 'ride_state_broadcast_test'
       and event_type = 'ride.accepted'
  ),
  1,
  'claim acceptance durably enqueues accepted event for retry'
);

select extensions.is(
  api.broadcast_ride_state_snapshot(
    'ride_state_broadcast_test',
    'ride.accepted',
    'evt_broadcast_pending_test',
    'driver_broadcast'
  )->>'topic',
  'ride:ride_state_broadcast_test:state',
  'accepted broadcast succeeds before fare finalization'
);

select extensions.is(
  (
    select count(*)::integer
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.accepted'
       and extension = 'broadcast'
       and private is true
       and payload->>'rideId' = 'ride_state_broadcast_test'
       and payload->>'stateVersion' = '1'
       and payload->>'fareNaira' is null
       and payload->>'fareCalculatedAt' is null
  ),
  1,
  'accepted broadcast stores pending fare snapshot'
);

select api.set_ride_fare_details(
  'ride_state_broadcast_test',
  250.0,
  500,
  100,
  600,
  null,
  3000,
  3000
);

select extensions.is(
  (
    select count(*)::integer
      from internal.outbox_events
     where aggregate_id = 'ride_state_broadcast_test'
       and event_type = 'ride.status_changed'
  ),
  1,
  'fare finalization enqueues status-changed event after snapshot fields are complete'
);

select extensions.is(
  api.broadcast_ride_state_snapshot(
    'ride_state_broadcast_test',
    'ride.status_changed',
    'evt_broadcast_fare_test',
    'driver_broadcast'
  )->>'topic',
  'ride:ride_state_broadcast_test:state',
  'fare finalization broadcast returns the private ride-state topic'
);

select extensions.is(
  (
    select count(*)::integer
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.status_changed'
       and extension = 'broadcast'
       and private is true
       and payload->>'rideId' = 'ride_state_broadcast_test'
       and payload->>'stateVersion' = '2'
       and payload->>'fareNaira' = '600'
  ),
  1,
  'fare finalization broadcast stores one private realtime message with the finalized snapshot'
);

select extensions.is(
  (
    select payload->>'studentName'
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.status_changed'
     order by inserted_at desc
     limit 1
  ),
  'Student Broadcast',
  'accepted broadcast reveals participant fields'
);

select api.requeue_accepted_ride(
  'ride_state_broadcast_test',
  'driver_broadcast',
  4000,
  1000,
  5000,
  10000
);

select api.broadcast_ride_state_snapshot(
  'ride_state_broadcast_test',
  'ride.waiting',
  'evt_broadcast_waiting_test',
  'driver_broadcast'
);

select extensions.is(
  (
    select payload->>'studentName'
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.waiting'
     order by inserted_at desc
     limit 1
  ),
  null,
  'waiting broadcast keeps student fields hidden'
);

select extensions.is(
  (
    select (payload->'searchProgress'->>'currentStep')::integer
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.waiting'
     order by inserted_at desc
     limit 1
  ),
  1,
  'waiting broadcast includes search progress snapshot'
);

update public.rides
   set ride_type = 'shared',
       schedule_type = 'scheduled',
       scheduled_date = '2026-06-23',
       scheduled_time_label = '6:00 AM',
       scheduled_departure_at = 1782180000000,
       latest_arrival_at = 1782181200000,
       dispatch_at = 1782176400000,
       schedule_group_key = 'broadcast:scheduled:2026-06-23:1782180000000',
       seat_count = 6,
       seat_capacity = 6,
       passenger_count = 6,
       status = 'completed',
       student_status_detail = 'driver_assignment_failed',
       updated_at = 5000
 where id = 'ride_state_broadcast_test';

select api.broadcast_ride_state_snapshot(
  'ride_state_broadcast_test',
  'ride.completed',
  'evt_broadcast_stale_scheduled_detail_test',
  'driver_broadcast'
);

select extensions.is(
  (
    select (payload->>'studentStatusDetail') || ':' || (payload->>'canCancel')
      from realtime.messages
     where topic = 'ride:ride_state_broadcast_test:state'
       and event = 'ride.completed'
     order by inserted_at desc
     limit 1
  ),
  'ride_completed:false',
  'scheduled realtime broadcast normalizes stale student detail before action flags'
);

select * from extensions.finish();

rollback;
