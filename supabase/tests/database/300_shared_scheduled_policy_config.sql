begin;

select extensions.plan(8);

update public.app_config as config
   set value_int = values.value_int,
       value_text = null,
       updated_at = 4102462800000
  from (
    values
      ('shared_ride_seat_capacity'::text, 4::bigint),
      ('shared_scheduled_enabled'::text, 1::bigint),
      ('shared_scheduled_utc_offset_minutes'::text, 60::bigint),
      ('shared_scheduled_start_minutes'::text, 480::bigint),
      ('shared_scheduled_end_minutes'::text, 600::bigint),
      ('shared_scheduled_interval_minutes'::text, 30::bigint),
      ('shared_scheduled_booking_days_ahead'::text, 2::bigint),
      ('shared_scheduled_dispatch_lead_minutes'::text, 45::bigint),
      ('shared_scheduled_pickup_reminder_lead_minutes'::text, 30::bigint),
      ('shared_scheduled_final_reminder_lead_minutes'::text, 10::bigint),
      ('shared_scheduled_matching_failure_lead_minutes'::text, 30::bigint),
      ('shared_scheduled_driver_assignment_failure_lead_minutes'::text, 30::bigint),
      ('shared_scheduled_keep_waiting_end_lead_minutes'::text, 20::bigint),
      ('shared_scheduled_booking_cutoff_buffer_minutes'::text, 10::bigint),
      ('shared_scheduled_latest_arrival_window_minutes'::text, 35::bigint),
      ('shared_scheduled_max_drivers_per_departure'::text, 6::bigint),
      ('shared_scheduled_alternative_limit'::text, 4::bigint)
  ) as values(key, value_int)
 where config.key = values.key;

select extensions.is(
  (
    select count(*)::integer
      from public.app_config
     where key in (
       'shared_ride_seat_capacity',
       'shared_scheduled_enabled',
       'shared_scheduled_timezone',
       'shared_scheduled_utc_offset_minutes',
       'shared_scheduled_start_minutes',
       'shared_scheduled_end_minutes',
       'shared_scheduled_interval_minutes',
       'shared_scheduled_booking_days_ahead',
       'shared_scheduled_dispatch_lead_minutes',
       'shared_scheduled_pickup_reminder_lead_minutes',
       'shared_scheduled_final_reminder_lead_minutes',
       'shared_scheduled_matching_failure_lead_minutes',
       'shared_scheduled_driver_assignment_failure_lead_minutes',
       'shared_scheduled_keep_waiting_end_lead_minutes',
       'shared_scheduled_booking_cutoff_buffer_minutes',
       'shared_scheduled_latest_arrival_window_minutes',
       'shared_scheduled_max_drivers_per_departure',
       'shared_scheduled_alternative_limit'
     )
  ),
  18,
  'all shared scheduled policy values are seeded in app_config'
);

select extensions.is(
  (
    api.create_ride_request(
      'policy_off_grid'::text,
      'policy_gate'::text,
      'Policy Gate'::text,
      11.855::double precision,
      13.152::double precision,
      'policy_library'::text,
      11.860::double precision,
      13.160::double precision,
      'Policy Library'::text,
      'policy_student_off_grid'::text,
      'Off Grid'::text,
      '+2348000003001'::text,
      '8:15 AM'::text,
      'shared'::text,
      1::integer,
      99::integer,
      4102462800000::bigint,
      4102462800000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102470900000::bigint,
      1::bigint,
      1::bigint,
      null::text,
      999::integer,
      1::integer
    )->>'reason'
  ),
  'invalid_scheduled_policy',
  'RPC rejects departures outside the configured slot grid'
);

update public.app_config
   set value_int = 0,
       updated_at = 4102462800001
 where key = 'shared_scheduled_enabled';

select extensions.is(
  (
    api.create_ride_request(
      'policy_disabled'::text,
      'policy_gate'::text,
      'Policy Gate'::text,
      11.855::double precision,
      13.152::double precision,
      'policy_library'::text,
      11.860::double precision,
      13.160::double precision,
      'Policy Library'::text,
      'policy_student_disabled'::text,
      'Disabled'::text,
      '+2348000003002'::text,
      '8:00 AM'::text,
      'shared'::text,
      1::integer,
      99::integer,
      4102462800000::bigint,
      4102462800000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102470000000::bigint,
      1::bigint,
      1::bigint,
      null::text,
      999::integer,
      1::integer
    )->>'reason'
  ),
  'scheduled_policy_disabled',
  'RPC rejects scheduled creation when policy is disabled'
);

update public.app_config
   set value_int = 1,
       updated_at = 4102462800002
 where key = 'shared_scheduled_enabled';

select extensions.is(
  (
    api.create_ride_request(
      'policy_seat_overflow'::text,
      'policy_gate'::text,
      'Policy Gate'::text,
      11.855::double precision,
      13.152::double precision,
      'policy_library'::text,
      11.860::double precision,
      13.160::double precision,
      'Policy Library'::text,
      'policy_student_overflow'::text,
      'Overflow'::text,
      '+2348000003003'::text,
      '8:00 AM'::text,
      'shared'::text,
      5::integer,
      99::integer,
      4102462800000::bigint,
      4102462800000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102470000000::bigint,
      1::bigint,
      1::bigint,
      null::text,
      999::integer,
      1::integer
    )->>'reason'
  ),
  'invalid_shared_request',
  'RPC enforces configured seat capacity instead of legacy parameters'
);

select extensions.is(
  (
    api.create_ride_request(
      'policy_authoritative_values'::text,
      'policy_gate'::text,
      'Policy Gate'::text,
      11.855::double precision,
      13.152::double precision,
      'policy_library'::text,
      11.860::double precision,
      13.160::double precision,
      'Policy Library'::text,
      'policy_student_valid'::text,
      'Valid'::text,
      '+2348000003004'::text,
      '8:00 AM'::text,
      'shared'::text,
      4::integer,
      99::integer,
      4102462800000::bigint,
      4102462800000::bigint,
      1000::integer,
      5000::integer,
      10000::integer,
      'scheduled'::text,
      '2100-01-01'::text,
      4102470000000::bigint,
      1::bigint,
      1::bigint,
      null::text,
      999::integer,
      1::integer
    )->>'ok'
  ),
  'true',
  'RPC accepts a departure matching the configured policy'
);

select extensions.is(
  (select seat_capacity from public.rides where id = 'policy_authoritative_values'),
  4,
  'RPC persists configured seat capacity'
);

select extensions.is(
  (select dispatch_at from public.rides where id = 'policy_authoritative_values'),
  4102467300000::bigint,
  'RPC derives dispatchAt from configured lead time'
);

select extensions.is(
  (select latest_arrival_at from public.rides where id = 'policy_authoritative_values'),
  4102472100000::bigint,
  'RPC derives latestArrivalAt from configured arrival window'
);

select * from extensions.finish();

rollback;
