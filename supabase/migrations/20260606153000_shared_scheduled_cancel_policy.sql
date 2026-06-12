drop function if exists internal.refresh_pending_driver_offer_snapshots(text, bigint);

create or replace function internal.refresh_pending_driver_offer_snapshots(
  p_ride_id text,
  p_updated_at bigint,
  p_mutation_key text
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_enqueued_count integer := 0;
  v_refresh_key text := coalesce(nullif(p_mutation_key, ''), p_updated_at::text);
begin
  with updated as (
    update internal.driver_offers as offers
       set pickup_name = rides.pickup_name,
           pickup_lat = rides.pickup_lat,
           pickup_lng = rides.pickup_lng,
           destination_name = rides.destination_name,
           dest_lat = rides.dest_lat,
           dest_lng = rides.dest_lng,
           scheduled_time_label = rides.scheduled_time_label,
           ride_type = coalesce(rides.ride_type, 'private'),
           seat_count = coalesce(rides.seat_count, 1),
           passenger_count = coalesce(rides.passenger_count, 1),
           seat_capacity = coalesce(rides.seat_capacity, 1),
           schedule_type = coalesce(rides.schedule_type, 'on_demand'),
           scheduled_date = rides.scheduled_date,
           scheduled_departure_at = rides.scheduled_departure_at,
           latest_arrival_at = rides.latest_arrival_at,
           dispatch_at = rides.dispatch_at,
           schedule_group_key = rides.schedule_group_key,
           updated_at = p_updated_at
      from public.rides as rides
     where offers.ride_id = rides.id
       and offers.ride_id = p_ride_id
       and offers.status = 'pending'
     returning offers.id, offers.ride_id, offers.driver_id
  ),
  enqueued as (
    select internal.enqueue_outbox_event(
      'driver_offer',
      updated.id::text,
      'driver_offer.created',
      pg_catalog.jsonb_build_object(
        'rideId', updated.ride_id,
        'offerId', updated.id::text,
        'driverId', updated.driver_id,
        'refreshedAt', p_updated_at,
        'refreshKey', v_refresh_key
      ),
      'driver_offer.created:' || updated.id::text || ':refresh:' || v_refresh_key,
      p_updated_at,
      p_updated_at
    ) as event_id
    from updated
  )
  select count(*)::integer
    into v_enqueued_count
    from enqueued;

  return coalesce(v_enqueued_count, 0);
end;
$$;

revoke all on function internal.refresh_pending_driver_offer_snapshots(text, bigint, text)
  from public, anon, authenticated;

grant execute on function internal.refresh_pending_driver_offer_snapshots(text, bigint, text)
  to service_role;

create or replace function api.cancel_shared_seat(
  p_ride_id text,
  p_student_id text,
  p_updated_at bigint,
  p_cancelled_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ride public.rides%rowtype;
  v_passenger public.ride_passengers%rowtype;
  v_seats integer;
  v_passengers integer;
  v_current_status text;
  v_next_status text;
begin
  select *
    into v_ride
    from public.rides
   where id = p_ride_id
     and ride_type = 'shared'
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_cancellable', 'rideId', p_ride_id);
  end if;

  v_current_status := v_ride.status;

  if v_ride.schedule_type = 'scheduled' then
    if coalesce(v_ride.student_status_detail, '') = 'grace_window' then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_cancellable', 'rideId', p_ride_id);
    end if;

    if v_current_status not in (
      'waiting_for_match',
      'scheduled_confirmed',
      'scheduled_dispatching',
      'waiting',
      'accepted'
    ) then
      return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_cancellable', 'rideId', p_ride_id);
    end if;
  elsif v_current_status <> 'waiting_for_match' then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_cancellable', 'rideId', p_ride_id);
  end if;

  select *
    into v_passenger
    from public.ride_passengers
   where ride_id = p_ride_id
     and student_id = p_student_id
     and status = 'active'
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'passenger_not_found', 'rideId', p_ride_id);
  end if;

  update public.ride_passengers
     set status = 'cancelled',
         updated_at = p_updated_at
   where id = v_passenger.id;

  select coalesce(sum(seat_count), 0), count(*)
    into v_seats, v_passengers
    from public.ride_passengers
   where ride_id = p_ride_id
     and status = 'active';

  if v_passengers = 0 then
    update public.rides
       set status = 'cancelled',
           seat_count = 0,
           passenger_count = 0,
           student_status_detail = null,
           grace_window_ends_at = null,
           keep_waiting_until = null,
           driver_assignment_failure_started_at = null,
           cancelled_at = p_cancelled_at,
           updated_at = p_updated_at,
           ride_state_version = ride_state_version + 1
     where id = p_ride_id;

    v_next_status := 'cancelled';

    if v_current_status in ('scheduled_dispatching', 'waiting', 'accepted') then
      update internal.ride_search_state
         set status = 'cancelled',
             updated_at = p_updated_at,
             next_expansion_at = null
       where ride_id = p_ride_id;

      update internal.driver_offers
         set status = 'withdrawn',
             updated_at = p_updated_at,
             withdrawn_at = p_cancelled_at
       where ride_id = p_ride_id
         and status = 'pending';

      perform internal.enqueue_outbox_event(
        'ride',
        p_ride_id,
        'ride.cancelled',
        pg_catalog.jsonb_build_object(
          'rideId', p_ride_id,
          'cancelledBy', p_student_id,
          'cancelledAt', p_cancelled_at
        ),
        'ride.cancelled:' || p_ride_id || ':' || p_cancelled_at::text,
        p_updated_at,
        p_updated_at
      );
    end if;
  else
    if v_current_status = 'scheduled_confirmed' then
      update public.rides
         set status = 'waiting_for_match',
             student_status_detail = null,
             keep_waiting_until = null,
             driver_assignment_failure_started_at = null,
             seat_count = v_seats,
             passenger_count = v_passengers,
             updated_at = p_updated_at,
             ride_state_version = ride_state_version + 1
       where id = p_ride_id
         and status = 'scheduled_confirmed'
         and ride_type = 'shared'
         and schedule_type = 'scheduled';

      v_next_status := 'waiting_for_match';
    else
      update public.rides
         set seat_count = v_seats,
             passenger_count = v_passengers,
             updated_at = p_updated_at,
             ride_state_version = ride_state_version + 1
       where id = p_ride_id
         and ride_type = 'shared'
         and (
           status = 'waiting_for_match'
           or (
             schedule_type = 'scheduled'
             and status in ('scheduled_dispatching', 'waiting', 'accepted')
           )
          );

      if v_current_status in ('scheduled_dispatching', 'waiting') then
        perform internal.refresh_pending_driver_offer_snapshots(
          p_ride_id,
          p_updated_at,
          'shared_cancel_seat:' || p_student_id || ':' || p_updated_at::text
        );
      end if;

      v_next_status := v_current_status;
    end if;

    perform internal.enqueue_outbox_event(
      'ride',
      p_ride_id,
      'ride.status_changed',
      pg_catalog.jsonb_build_object(
        'rideId', p_ride_id,
        'status', v_next_status,
        'updatedAt', p_updated_at
      ),
      'ride.shared_cancel_seat:' || p_ride_id || ':' || p_student_id || ':' || p_updated_at::text,
      p_updated_at,
      p_updated_at
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'seatCount', v_passenger.seat_count,
    'studentName', v_passenger.student_name,
    'studentPhone', v_passenger.student_phone,
    'status', v_next_status
  );
end;
$$;

revoke all on function api.cancel_shared_seat(text, text, bigint, bigint)
  from public, anon, authenticated;

grant execute on function api.cancel_shared_seat(text, text, bigint, bigint)
  to service_role;
