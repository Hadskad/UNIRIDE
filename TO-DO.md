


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
                       IMPLEMENTED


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
Move critical ride-state broadcast before offer withdrawal side effects.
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


---------------------------------------------------------------.
               SHARED RIDE FEATURE LOOPHOLES
              DONE
Blocker: shared passengers remain active forever after dispatched rides finish.

ride_passengers_active_student_unique_idx only keys on passenger status, not ride status: migration (line 36), SQLite (line 283). Shared passengers are inserted as active, but completion/cancellation paths only update rides, not ride_passengers: sqliteStores.js (line 2588). Result: after completing one shared ride, that student can be blocked from creating any future shared ride by the unique active passenger index.

High: shared ride push notifications still target a single ride.studentId, which is null for shared groups.

The shared group row intentionally stores student_id as null, while passengers live in ride_passengers: migration (line 287). But accepted/completed notification handlers still notify only ride.studentId: rideAccepted.js (line 59), rideCompleted.js (line 29), and legacy controller paths do the same: rideController.js (line 856). Online realtime users may transition, but background/offline shared passengers will miss accepted/completed/cancelled pushes.

High: shared completed rides do not count toward student entitlement/paywall limits.

Completed ride counting only checks rides.studentId: sqliteStores.js (line 783), supabaseStores.js (line 499). Shared groups have no studentId, so shared trips likely do not count for any passenger.

Medium: Supabase route matching can fragment pools under concurrency.

The RPC selects the oldest compatible group with FOR UPDATE SKIP LOCKED: migration (line 259). Under load, if the oldest matching group is locked, another request can skip it and create a new group instead of waiting/retrying. This prevents overfill, but violates the “oldest open shared group” behavior and can leave multiple partially filled groups for the same route.

Medium: mobile seat capacity is hardcoded to 5 while backend capacity is configurable.

The UI generates exactly 5 seat options: ride_request_panel.dart (line 95), and local sync assumes shared capacity 5: sync_service.dart (line 230). If SHARED_RIDE_SEAT_CAPACITY changes, the app can display invalid options or wrong progress.



What Is Solid

Private ride behavior is largely preserved. Shared request creation, exact pickup/destination matching, cancel, switch-to-private, driver offer metadata, driver accept passenger list, realtime snapshot fields, and polling recovery are all present.

Verification is good:


Backend tests pass.

Flutter analyzer passes.

Flutter tests pass.

Supabase DB tests pass.


Production Readiness Verdict

Not production-ready yet. The main missing piece is lifecycle ownership for ride_passengers: terminal ride states, notification fanout, entitlement counting, and future ride eligibility all need to treat shared passengers as first-class ride participants, not just matching-time rows.
-----------------------------------------------------------------.

Great. Now, without making any edits, very strictly audit the end-to-end implementation against the final desired outcome. Audit it for end-to-end functionality, best practice compliance, and production readiness for thousands of concurrent users.