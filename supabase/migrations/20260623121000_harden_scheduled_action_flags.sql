-- Harden scheduled ride action flags emitted by realtime snapshots.
create or replace function api.broadcast_ride_state_snapshot(
  p_ride_id text,
  p_event_type text,
  p_event_id text,
  p_actor_id text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_search internal.ride_search_state%rowtype;
  v_topic text;
  v_payload jsonb;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_student_status_detail text;
  v_can_cancel boolean := null;
  v_can_change_time boolean := null;
  v_can_keep_waiting boolean := null;
  v_can_request_private_ride boolean := null;
  v_keep_waiting_until bigint := null;
  v_driver_assignment_failure_started_at bigint := null;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
   limit 1;

  if not found then
    raise exception 'Ride % not found.', p_ride_id;
  end if;

  select *
    into v_search
    from internal.ride_search_state
   where ride_id = p_ride_id
   limit 1;

  v_student_status_detail := case
    when coalesce(v_ride.schedule_type, 'on_demand') <> 'scheduled'
      then null
    when v_ride.status = 'waiting_for_match'
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) in ('seat_reserved', 'matching_failed')
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status = 'scheduled_confirmed'
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) = 'driver_assignment_pending'
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status in ('scheduled_dispatching', 'waiting')
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) in ('assigning_driver', 'driver_assignment_failed')
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status in ('accepted', 'arriving')
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) in (
        'driver_assigned',
        'pickup_approaching_20m',
        'pickup_approaching_10m',
        'grace_window'
      )
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status in ('picked_up', 'in_progress')
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) = 'ride_active'
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status = 'completed'
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) = 'ride_completed'
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status = 'cancelled'
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) = 'cancelled'
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status = 'missed'
      and pg_catalog.lower(pg_catalog.btrim(coalesce(v_ride.student_status_detail, ''))) = 'missed_ride'
      then pg_catalog.lower(pg_catalog.btrim(v_ride.student_status_detail))
    when v_ride.status = 'waiting_for_match'
      then 'seat_reserved'
    when v_ride.status = 'scheduled_confirmed'
      then 'driver_assignment_pending'
    when v_ride.status in ('scheduled_dispatching', 'waiting')
      then 'assigning_driver'
    when v_ride.status in ('accepted', 'arriving')
      then 'driver_assigned'
    when v_ride.status in ('picked_up', 'in_progress')
      then 'ride_active'
    when v_ride.status = 'completed'
      then 'ride_completed'
    when v_ride.status = 'cancelled'
      then 'cancelled'
    when v_ride.status = 'missed'
      then 'missed_ride'
    else null
  end;

  if coalesce(v_ride.schedule_type, 'on_demand') = 'scheduled' then
    v_can_request_private_ride :=
      v_ride.status in (
        'waiting_for_match',
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'arriving'
      )
      and v_student_status_detail in ('matching_failed', 'driver_assignment_failed');

    if v_student_status_detail = 'driver_assignment_failed'
      and v_ride.status in (
        'waiting_for_match',
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'arriving'
      ) then
      v_driver_assignment_failure_started_at := coalesce(
        v_ride.driver_assignment_failure_started_at,
        case
          when v_ride.scheduled_departure_at is not null
            then v_ride.scheduled_departure_at - (30 * 60 * 1000)
          else null
        end
      );
      v_keep_waiting_until := coalesce(
        v_ride.keep_waiting_until,
        case
          when v_ride.scheduled_departure_at is not null
            then v_ride.scheduled_departure_at - (20 * 60 * 1000)
          else null
        end
      );
      v_can_keep_waiting :=
        v_driver_assignment_failure_started_at is not null
        and v_keep_waiting_until is not null
        and v_ride.keep_waiting_closed_at is null
        and v_now >= v_driver_assignment_failure_started_at
        and v_now < v_keep_waiting_until;
    end if;

    if v_student_status_detail in ('matching_failed', 'driver_assignment_failed')
      and v_ride.status in (
        'waiting_for_match',
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'arriving'
      ) then
      v_can_change_time := true;
    elsif v_ride.status in ('waiting_for_match', 'scheduled_confirmed')
      and v_ride.dispatch_at is not null
      and v_now < v_ride.dispatch_at then
      v_can_change_time := true;
    else
      v_can_change_time := false;
    end if;

    if v_student_status_detail in (
        'grace_window',
        'ride_active',
        'ride_completed',
        'cancelled',
        'missed_ride'
      )
      or v_ride.status in ('picked_up', 'in_progress', 'completed', 'cancelled', 'missed') then
      v_can_cancel := false;
    elsif coalesce(v_ride.ride_type, 'private') = 'shared'
      and coalesce(v_ride.schedule_type, 'on_demand') = 'scheduled' then
      v_can_cancel := v_ride.status in (
        'waiting_for_match',
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'arriving'
      );
    elsif coalesce(v_ride.ride_type, 'private') = 'shared' then
      v_can_cancel := v_ride.status = 'waiting_for_match';
    else
      v_can_cancel := v_ride.status in ('waiting', 'accepted', 'scheduled_confirmed', 'scheduled_dispatching');
    end if;
  end if;

  v_topic := 'ride:' || p_ride_id || ':state';
  v_payload := pg_catalog.jsonb_build_object(
    'id', v_ride.id,
    'rideId', v_ride.id,
    'pickupId', v_ride.pickup_id,
    'pickupLat', v_ride.pickup_lat,
    'pickupLng', v_ride.pickup_lng,
    'pickupName', v_ride.pickup_name,
    'destinationId', v_ride.destination_id,
    'destLat', v_ride.dest_lat,
    'destLng', v_ride.dest_lng,
    'destinationName', v_ride.destination_name,
    'status', v_ride.status,
    'rideType', coalesce(v_ride.ride_type, 'private'),
    'seatCount', coalesce(v_ride.seat_count, 1),
    'seatCapacity', coalesce(v_ride.seat_capacity, 1),
    'passengerCount', coalesce(v_ride.passenger_count, 1),
    'matchingStatus', case
      when v_ride.status in ('waiting_for_match', 'scheduled_confirmed', 'scheduled_dispatching')
        or (v_ride.schedule_type = 'scheduled' and v_ride.status = 'waiting')
      then v_ride.status
      else null
    end,
    'studentStatusDetail', v_student_status_detail,
    'studentName', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_name else null end,
    'studentPhone', case when coalesce(v_ride.ride_type, 'private') <> 'shared' and v_ride.status <> 'waiting' then v_ride.student_phone else null end,
    'driverId', v_ride.driver_id,
    'driverName', v_ride.driver_name,
    'driverPhone', v_ride.driver_phone,
    'vehicleInfo', v_ride.vehicle_info,
    'scheduledTimeLabel', v_ride.scheduled_time_label,
    'scheduleType', coalesce(v_ride.schedule_type, 'on_demand'),
    'scheduledDate', v_ride.scheduled_date,
    'scheduledDepartureAt', v_ride.scheduled_departure_at,
    'latestArrivalAt', v_ride.latest_arrival_at,
    'dispatchAt', v_ride.dispatch_at,
    'scheduleGroupKey', v_ride.schedule_group_key
  ) || pg_catalog.jsonb_build_object(
    'driverToPickupMeters', case when v_ride.status <> 'waiting' then v_ride.driver_to_pickup_meters else null end,
    'pickupToDestinationMeters', case when v_ride.status <> 'waiting' then v_ride.pickup_to_destination_meters else null end,
    'totalMeters', case when v_ride.status <> 'waiting' then v_ride.total_meters else null end,
    'routeBaseFareNaira', case when v_ride.status <> 'waiting' then v_ride.route_base_fare_naira else null end,
    'driverPickupSurchargeNaira', case when v_ride.status <> 'waiting' then v_ride.driver_pickup_surcharge_naira else null end,
    'fareNaira', case when v_ride.status <> 'waiting' then v_ride.fare_naira else null end,
    'fareMessage', case when v_ride.status <> 'waiting' then v_ride.fare_message else null end,
    'fareCalculatedAt', case when v_ride.status <> 'waiting' then v_ride.fare_calculated_at else null end,
    'graceWindowEndsAt', v_ride.grace_window_ends_at,
    'canCancel', v_can_cancel,
    'canChangeTime', v_can_change_time,
    'canKeepWaiting', v_can_keep_waiting,
    'keepWaitingUntil', v_keep_waiting_until,
    'driverAssignmentFailureStartedAt', v_driver_assignment_failure_started_at,
    'canRequestPrivateRide', v_can_request_private_ride,
    'suggestedAlternatives', coalesce(v_ride.suggested_alternatives, '[]'::jsonb),
    'paymentStatus', null,
    'payableAmountNaira', null,
    'completedAt', v_ride.completed_at,
    'cancelledAt', v_ride.cancelled_at,
    'createdAt', v_ride.created_at,
    'updatedAt', v_ride.updated_at,
    'stateVersion', v_ride.ride_state_version,
    'eventId', p_event_id,
    'eventType', p_event_type,
    'actorId', p_actor_id
  ) || pg_catalog.jsonb_build_object(
    'searchProgress', case
      when v_ride.status = 'waiting' and v_search.ride_id is not null then
        pg_catalog.jsonb_build_object(
          'notifiedDriversCount', v_search.notified_drivers_count,
          'currentStep', v_search.current_step,
          'maxStep', v_search.max_step,
          'currentRadiusMeters', v_search.current_radius_meters,
          'maxRadiusMeters', v_search.max_radius_meters,
          'lastNotifiedAt', v_search.last_notified_at,
          'lastNotifiedStep', v_search.last_notified_step
        )
      else null
    end
  );

  perform realtime.send(v_payload, p_event_type, v_topic, true);

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'topic', v_topic,
    'payload', v_payload
  );
end;
$$;

revoke all on function api.broadcast_ride_state_snapshot(text, text, text, text)
  from public, anon, authenticated;

grant execute on function api.broadcast_ride_state_snapshot(text, text, text, text)
  to service_role;
