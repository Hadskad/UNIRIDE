


flutter run --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com

flutter build appbundle --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com




Upadating or adding price fare:

insert into public.route_fares (
  pickup_id,
  destination_id,
  base_fare_naira,
  active,
  updated_at
) values
  ('park', 'post_graduate', 800, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'gate_5', 600, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'gate_4', 1000, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'aisha_hall', 600, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'aisha_buhari', 500, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'new_male_b', 500, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'new_male_a', 600, true, extract(epoch from now())::bigint * 1000),
  
on conflict (pickup_id, destination_id) do update set
  base_fare_naira = excluded.base_fare_naira,
  active = excluded.active,
  updated_at = excluded.updated_at;



Setting locations example:

insert into public.managed_locations (
  id, name, lat, lng, enabled, pickup_enabled, destination_enabled, sort_order, updated_at
) values (
  'unimaidguesthouse',
  'Unimaid Guest House',
11.802627630658266,
  13.193096266994033,
  true,
  true,
  true,
  34,
  extract(epoch from now())::bigint * 1000
);


Updating location example: 

update public.managed_locations
set
  name = 'Central Mosque',
  sort_order = 130,
  updated_at = extract(epoch from now())::bigint * 1000
where id = 'central_mosque';


Delete location: 

delete from public.managed_locations
where id = 'park';







.\node_modules\.bin\supabase.cmd start
.\node_modules\.bin\supabase.cmd db reset --local
.\node_modules\.bin\supabase.cmd test db --local


.\node_modules\.bin\supabase.cmd stop




flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com --dart-define=UNIRIDE_SUPABASE_URL=https://yzpqfwrjnhojxowqpyko.supabase.co --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_SVQ8ZdV0yCH2TTZIOZtBtg_vIWl3jbL


Highest-Leverage Fixes

Make /health cheap.

Render health checks should not hit Supabase deeply every time.
Change /health to return process-level health only.
Add /health/deep or /ops/health for DB/outbox/worker diagnostics.
Throttle worker runtime status writes.

Right now the runtime reporter can write on idle, batch claimed, reconciled, processed, and errors.
Keep immediate writes for startup/error/stop.
Rate-limit normal heartbeat/status updates to maybe every 30-60s.
This directly reduces upsert_worker_runtime_status volume.
Throttle driver.availability.refreshed events.

Do not enqueue this worker event on every accepted location post.
Enqueue only when one of these happens: driver just came online, significant movement bucket changed, previous availability refresh is older than a threshold, or there are waiting rides needing catch-up.
Use a dedupe key bucket like driver.availability.refreshed:<driverId>:<minuteBucket> instead of <receivedAt>.
Disable legacy side effects once worker realtime is trusted.

HYBRID_LEGACY_SIDE_EFFECTS_ENABLED=true is still in staging config.
Keeping legacy side effects on can duplicate matching/notification paths and inflate DB calls.
After Stage 8 validation, set it to false for staging, then production when ready.
Keep polling fallback recovery-only.

Driver offer polling should not run continuously while realtime is healthy.
Student ride polling should back off and stop at terminal states.
Active ride polling every 10s is okay early, but Stage 9 should reduce it via realtime + recovery snapshots.
Consider event-driven worker wakeup.

Best long-term fix: avoid pure polling of the outbox.
Use Postgres LISTEN/NOTIFY or another wakeup mechanism so the worker sleeps without repeatedly calling claim_outbox_batch.
Keep periodic polling as backup, e.g. every 30-60s.
Recommended Execution

First implement cheap /health and runtime reporter throttling. Low risk, immediate DB call reduction.
Then throttle driver.availability.refreshed; this is the biggest domain-specific multiplier.
Then disable legacy side effects in staging and retest Stage 8.
After that, reset pg_stat_statements and compare calls/minute before moving broader production traffic.
I would start with items 1 and 2 because they are safest and unlikely to change product behavior.