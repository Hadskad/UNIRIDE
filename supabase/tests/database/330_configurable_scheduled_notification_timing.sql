begin;

select extensions.plan(5);

select extensions.is(
  (
    select count(*)::integer
      from public.app_config
     where key in (
       'shared_scheduled_pickup_reminder_lead_minutes',
       'shared_scheduled_final_reminder_lead_minutes',
       'shared_scheduled_matching_failure_lead_minutes',
       'shared_scheduled_driver_assignment_failure_lead_minutes',
       'shared_scheduled_keep_waiting_end_lead_minutes'
     )
  ),
  5,
  'all scheduled notification timing values are editable in app_config'
);

select extensions.col_not_null(
  'internal',
  'scheduled_notification_jobs',
  'lead_minutes',
  'scheduled jobs persist the actual reminder lead time'
);

select extensions.col_has_check(
  'internal',
  'scheduled_notification_jobs',
  'lead_minutes',
  'scheduled job lead times are constrained'
);

select extensions.has_function(
  'api',
  'schedule_ride_reminder_jobs',
  array['text', 'bigint', 'bigint', 'integer', 'integer'],
  'reminder scheduling accepts configurable early and final lead times'
);

select extensions.has_function(
  'api',
  'advance_scheduled_ride_lifecycle',
  array[
    'bigint',
    'integer',
    'integer',
    'integer',
    'integer',
    'integer',
    'integer',
    'integer',
    'integer'
  ],
  'scheduled lifecycle accepts the complete timing policy'
);

select * from extensions.finish();

rollback;
