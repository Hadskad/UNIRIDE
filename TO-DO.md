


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






flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com --dart-define=UNIRIDE_SUPABASE_URL=https://yzpqfwrjnhojxowqpyko.supabase.co --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_SVQ8ZdV0yCH2TTZIOZtBtg_vIWl3jbL --dart-define=UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED=true --dart-define=UNIRIDE_RIDE_STATE_SNAPSHOT_FALLBACK_ENABLED=true



FOR RLS, DO NOT STORE SUBSCRIPTION STATUS AND RATE LIMIT(IF ANY) ON THE SAME TABLE WHERE USERS CAN READ AND WRITE THEIR OWN DATA
ADD RATE LIMIT TO BACKEND

---------------------------------------------------------------



1. ride.accepted should not wait for fare finalization
I agree. Better production flow:

Accept ride.
Immediately broadcast ride.accepted with fareNaira: null, fareCalculatedAt: null, maybe fareStatus: "pending".
Student/driver UI transitions immediately.
Fare finalization updates ride, increments ride_state_version, then broadcasts ride.status_changed or ride.fare_finalized.
UI replaces loading indicator with final fare when the next snapshot arrives.
This is better than making ride.accepted retry until fare exists, because acceptance is the critical UX transition. Fare is important, but secondary.

2. Driver offer realtime and FCM should run in parallel
Yes. Current order is suboptimal:
FCM -> realtime

Better:

Persist offer first.
Broadcast realtime offer and send FCM in parallel.
Treat FCM as best-effort.
Ideally do not let FCM failure delay or fail realtime offer delivery.
So the driver app can update from realtime immediately, while FCM remains a backup/notification path.

-----

Offer withdrawals and ride-state broadcast can be parallelized
Yes, but with one rule: critical ride-state broadcast must still control outbox retry.
For ride.accepted, the student’s accepted state should not wait behind sibling driver offer withdrawals.

Better pattern:

Start offer-withdrawal broadcasts as best-effort side effects.
Broadcast critical ride state immediately.
Await/log best-effort side effects without letting them block or fail the critical event.
FCM remains best-effort after state broadcast.
For ride.cancelled, same idea: student cancellation state should not wait behind driver offer withdrawal messages.

Recommended adjustment order

Make ride.accepted broadcast immediately, fare pending.
Add client loading state for pending fare.
Broadcast driver offers in parallel with FCM.
Move critical ride-state broadcast before/parallel with offer withdrawal side effects.
Later, move driver offers and ride.search_progress to DB-side Broadcast too.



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