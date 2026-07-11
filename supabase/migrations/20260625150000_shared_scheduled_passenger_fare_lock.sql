alter table public.ride_passengers
  add column if not exists payment_status text,
  add column if not exists payable_amount_naira bigint;

create or replace function api.set_ride_fare_details(
  p_ride_id text,
  p_driver_to_pickup_meters double precision,
  p_route_base_fare_naira bigint,
  p_driver_pickup_surcharge_naira bigint,
  p_fare_naira bigint,
  p_fare_message text,
  p_fare_calculated_at bigint,
  p_updated_at bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_driver_id text;
  v_state_version bigint;
  v_ride_type text;
  v_schedule_type text;
  v_seat_capacity integer;
  v_has_locked_passenger_fares boolean;
  v_base_fare_per_seat bigint;
  v_remaining_remainder bigint;
  v_remaining_billable_seats integer;
  v_passenger record;
  v_billable_seats integer;
  v_remainder_share integer;
begin
  update public.rides
     set driver_to_pickup_meters = p_driver_to_pickup_meters,
         pickup_to_destination_meters = null,
         total_meters = null,
         route_base_fare_naira = p_route_base_fare_naira,
         driver_pickup_surcharge_naira = p_driver_pickup_surcharge_naira,
         fare_naira = p_fare_naira,
         fare_message = p_fare_message,
         fare_calculated_at = p_fare_calculated_at,
         updated_at = p_updated_at,
         ride_state_version = ride_state_version + 1
   where id = p_ride_id
     and status = 'accepted'
  returning
    driver_id,
    ride_state_version,
    ride_type,
    schedule_type,
    seat_capacity
    into
      v_driver_id,
      v_state_version,
      v_ride_type,
      v_schedule_type,
      v_seat_capacity;

  if v_state_version is null then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'not_accepted',
      'rideId', p_ride_id
    );
  end if;

  if v_ride_type = 'shared' and v_schedule_type = 'scheduled' then
    select exists (
      select 1
      from public.ride_passengers
      where ride_id = p_ride_id
        and status = 'active'
        and payable_amount_naira is not null
    ) into v_has_locked_passenger_fares;

    if v_has_locked_passenger_fares then
      null;
    elsif p_fare_naira is null or coalesce(v_seat_capacity, 0) < 1 then
      update public.ride_passengers
         set payable_amount_naira = null,
             payment_status = null,
             updated_at = p_updated_at
       where ride_id = p_ride_id;
    else
      v_base_fare_per_seat := p_fare_naira / v_seat_capacity;
      v_remaining_remainder := mod(p_fare_naira, v_seat_capacity);
      v_remaining_billable_seats := v_seat_capacity;

      update public.ride_passengers
         set payable_amount_naira = null,
             payment_status = null,
             updated_at = p_updated_at
       where ride_id = p_ride_id
         and status <> 'active';

      for v_passenger in
        select
          id,
          greatest(coalesce(seat_count, 0), 0) as seat_count
        from public.ride_passengers
        where ride_id = p_ride_id
          and status = 'active'
        order by created_at asc, id asc
      loop
        v_billable_seats := least(
          v_passenger.seat_count,
          greatest(v_remaining_billable_seats, 0)
        );
        v_remaining_billable_seats := greatest(
          v_remaining_billable_seats - v_billable_seats,
          0
        );
        v_remainder_share := least(v_remaining_remainder, v_billable_seats);
        v_remaining_remainder := greatest(
          v_remaining_remainder - v_remainder_share,
          0
        );

        update public.ride_passengers
           set payable_amount_naira = case
                 when v_billable_seats < 1 then 0
                 else v_billable_seats * v_base_fare_per_seat + v_remainder_share
               end,
               payment_status = case
                 when payment_status is null or pg_catalog.btrim(payment_status) = '' then 'pending'
                 else payment_status
               end,
               updated_at = p_updated_at
         where ride_id = p_ride_id
           and id = v_passenger.id;
      end loop;
    end if;
  end if;

  perform internal.enqueue_outbox_event(
    'ride',
    p_ride_id,
    'ride.status_changed',
    pg_catalog.jsonb_build_object(
      'rideId', p_ride_id,
      'status', 'accepted',
      'updatedAt', p_updated_at,
      'fareCalculatedAt', p_fare_calculated_at
    ),
    'ride.fare_finalized:' || p_ride_id || ':' || coalesce(p_fare_calculated_at, p_updated_at)::text,
    p_updated_at,
    p_updated_at
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'rideId', p_ride_id,
    'status', 'accepted',
    'rideStateVersion', v_state_version
  );
end;
$$;

revoke all on function api.set_ride_fare_details(
  text,
  double precision,
  bigint,
  bigint,
  bigint,
  text,
  bigint,
  bigint
) from public, anon, authenticated;

grant execute on function api.set_ride_fare_details(
  text,
  double precision,
  bigint,
  bigint,
  bigint,
  text,
  bigint,
  bigint
) to service_role;

create or replace function api.get_current_or_latest_scheduled_ride(
  p_student_id text
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with candidates as (
    select
      rides.*,
      null::uuid as passenger_id,
      null::text as passenger_status,
      null::integer as passenger_seat_count,
      null::text as passenger_payment_status,
      null::bigint as passenger_payable_amount_naira,
      null::text as passenger_student_name,
      null::text as passenger_student_phone,
      null::bigint as passenger_no_show_grace_started_at,
      null::bigint as passenger_no_show_grace_ends_at,
      null::bigint as passenger_created_at,
      null::bigint as passenger_updated_at,
      greatest(coalesce(rides.updated_at, 0), coalesce(rides.created_at, 0)) as sort_updated_at,
      coalesce(rides.created_at, 0) as sort_created_at
    from public.rides as rides
    where rides.student_id = p_student_id
      and rides.schedule_type = 'scheduled'

    union all

    select
      rides.*,
      passengers.id as passenger_id,
      passengers.status as passenger_status,
      passengers.seat_count as passenger_seat_count,
      passengers.payment_status as passenger_payment_status,
      passengers.payable_amount_naira as passenger_payable_amount_naira,
      passengers.student_name as passenger_student_name,
      passengers.student_phone as passenger_student_phone,
      passengers.no_show_grace_started_at as passenger_no_show_grace_started_at,
      passengers.no_show_grace_ends_at as passenger_no_show_grace_ends_at,
      passengers.created_at as passenger_created_at,
      passengers.updated_at as passenger_updated_at,
      greatest(
        coalesce(rides.updated_at, 0),
        coalesce(passengers.updated_at, 0),
        coalesce(rides.created_at, 0),
        coalesce(passengers.created_at, 0)
      ) as sort_updated_at,
      greatest(
        coalesce(rides.created_at, 0),
        coalesce(passengers.created_at, 0)
      ) as sort_created_at
    from public.ride_passengers as passengers
    join public.rides as rides
      on rides.id = passengers.ride_id
    where passengers.student_id = p_student_id
      and rides.schedule_type = 'scheduled'
  )
  select coalesce(
    (
      select to_jsonb(candidates) - 'sort_updated_at' - 'sort_created_at'
      from candidates
      order by sort_updated_at desc, sort_created_at desc, id desc
      limit 1
    ),
    'null'::jsonb
  );
$$;

revoke all on function api.get_current_or_latest_scheduled_ride(text)
  from public, anon, authenticated;

grant execute on function api.get_current_or_latest_scheduled_ride(text)
  to service_role;
