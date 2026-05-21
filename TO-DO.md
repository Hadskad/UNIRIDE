


flutter run --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com

flutter build appbundle --release --dart-define=UNIRIDE_API_BASE_URL=https://uniride-backend-uoad.onrender.com


set SHARED_RIDE_SEAT_CAPACITY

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





CURRENTLY: 
WORKER_BATCH_SIZE=10
WORKER_MAX_EVENT_CONCURRENCY=2
OUTBOX_PROCESSING_LEASE_MS=300000 i.e 5 min

INCREASE VAULUES AS LOAD GROWS



.\node_modules\.bin\supabase.cmd start
.\node_modules\.bin\supabase.cmd db reset --local
.\node_modules\.bin\supabase.cmd test db --local


.\node_modules\.bin\supabase.cmd stop






flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com --dart-define=UNIRIDE_SUPABASE_URL=https://yzpqfwrjnhojxowqpyko.supabase.co --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_SVQ8ZdV0yCH2TTZIOZtBtg_vIWl3jbL --dart-define=UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED=true --dart-define=UNIRIDE_RIDE_STATE_SNAPSHOT_FALLBACK_ENABLED=true



FOR RLS, DO NOT STORE SUBSCRIPTION STATUS AND RATE LIMIT(IF ANY) ON THE SAME TABLE WHERE USERS CAN READ AND WRITE THEIR OWN DATA
ADD RATE LIMIT TO BACKEND

WHEN SHARED_ROUTE_BUSY THROWS EXCESSIVELY

Instead of doing full matching inside the student’s HTTP request:

Student request is saved immediately as a shared intent.
API returns success quickly.
A backend worker groups intents per route using the advisory lock.
Realtime/polling updates the student once assigned to a group.
That is the most scalable version because students do not sit inside the hot route lock. The lock still exists, but only workers use it in controlled batches.

-----------------------------------------------------------------.

5. Add subscribed reconciliation
Realtime should remain fast-path, but snapshot should verify correctness.

Plan:

Student side:
keep current fallback when not subscribed
add low-frequency subscribed reconcile, for example every 20-30 seconds while ride is non-terminal
call /ride-status/:id
apply only if snapshot version is newer
Driver active ride side:
keep existing rider active recovery behavior
also apply version checks
On foreground app resume, notification tap, and after critical action response, force one snapshot reconcile.
This should be light, not aggressive polling.





10. Rollout

Use a feature flag:

text



SPATIAL_MATCHING_SOURCE=legacy | postgis



Rollout order:

Deploy schema with spatial columns and indexes.
Backfill existing rows.
Dual-write lat/lng and PostGIS points.
Shadow-query PostGIS and compare candidate counts/distances in logs.
Enable PostGIS for worker candidate lookup.
Enable PostGIS/hybrid snapshot for /available-rides.
Remove old bounding-box code only after metrics are clean.

The key rule: keep the existing outbox, search state, offer dedupe, realtime, FCM, requeue, cancellation, and catch-up mechanics. PostGIS should only take over spatial selection and distance ordering.


---------------------------------------------------------------.


Great. Now, without making any edits, very strictly audit the implementation against the final desired outcome. Audit it for end-to-end functionality, best practice compliance, and production readiness for thousands of concurrent users.


--------------------------------------------------------------.


Fix production flags first; this is the biggest functional risk.


1. Replace in-memory rate limiting with Redis/KV-backed limits.
2. Harden admin auth with Firebase/admin claims or signed server sessions, then restrict CORS.
3. Run Supabase DB tests plus a load test for request creation, driver heartbeat, offer dispatch, accept race, and status polling at target concurrency.



2. Increase the DB lock_timeout carefully.
5s may be too short for a very hot route. Consider 10s or 15s, but only if API/client timeouts can tolerate it.


4. Add metrics/logging.
Track:

shared_route_busy count
route lock wait time
create shared ride latency
route pickupId/destinationId
retry count before success
This tells us whether popular routes are actually becoming hot keys.

5. Add a same-route load test.
Simulate:

100 concurrent shared requests
500 concurrent shared requests
1000 concurrent shared requests
For mixed seat counts too. Success criteria:

0 overfill
0 pool fragmentation
very low final 503 rate
reasonable p95/p99 latency














                FUTURE OPTIMIZATIONS WHEN NECESSARY

Stop initial driver fallback snapshot when realtime is healthy. DriverOffersRealtimeService can call an initial fallback snapshot even with healthy realtime. Keep it for cold start before subscription health is known, but skip when subscribed and a recent realtime delivery exists.



Add TTL/versioning for managed locations and ride config. Managed locations sync on init and every reconnect with no age check; ride config refreshes on init/reconnect. Use local updatedAt plus a TTL, and ideally backend ETag/version. Suggested TTLs: config 15-60 minutes, managed locations 6-24 hours.



Persist entitlement cache per user. Entitlement has only a 30s in-memory freshness window: ride_entitlement_service.dart (line 8). Persist it with expiresAt, use stale-while-revalidate on the request screen, and invalidate after ride completion or subscription changes. Server validation on create remains authoritative.



Return updated ride snapshots from mutation endpoints. /ride-status-update currently returns { ok: true } for many paths. Returning the updated snapshot lets the client update local cache immediately and avoid a follow-up recovery/status GET after complete, cancel, or requeue.