-- Applied migrations are immutable. This follow-up safely moves any remaining
-- pending legacy early-reminder jobs to T-30, including the exact T-30 boundary.
with input as (
  select floor(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint as now_ms
)
update internal.scheduled_notification_jobs as jobs
   set due_at = rides.scheduled_departure_at - (30 * 60 * 1000),
       expires_at = rides.scheduled_departure_at - (10 * 60 * 1000),
       lead_minutes = 30,
       updated_at = input.now_ms
  from public.rides as rides
  cross join input
 where jobs.ride_id = rides.id
   and jobs.event_type = 'scheduled.pickup_approaching_20m'
   and jobs.status = 'pending'
   and rides.scheduled_departure_at - (30 * 60 * 1000) >= input.now_ms;
