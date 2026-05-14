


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

---------------------------------------------------------------.
1. Make ride-state broadcast failure retryable
Current goal: if ride-state delivery fails, the outbox event should not be marked processed.

Plan:

Change publishRideState to have a strict mode, for example publishRideStateOrThrow.

Update rideAccepted, rideCancelled, rideCompleted, rideRequeued, and rideStatusChanged handlers to fail the worker event when critical ride-state broadcast fails.

Avoid duplicate FCM side effects during retries:
Either treat FCM as best-effort and do not fail the outbox because of FCM.
Or move FCM to its own deduped outbox event.

Add worker tests proving:
successful publish marks outbox processed
failed publish leaves event retryable
FCM is not repeatedly spammed because broadcast failed

This is the first safety upgrade because it fixes the current “broadcast failed but outbox processed” gap.

2. Move ride-state broadcast to database-side Broadcast
Best target: publish critical ride-state messages through realtime.send() from Postgres, not worker channel.send.

Plan:

Add SQL function, for example:
api.broadcast_ride_state_snapshot(
  p_ride_id text,
  p_event_type text,
  p_event_id text,
  p_actor_id text
)
Function should:
load canonical ride snapshot from public.rides
include version/order fields
call realtime.send(payload, event, 'ride:<id>:state', true)
Keep channels private because current clients subscribe with private channel config.
Keep existing RLS topic authorization aligned with ride:<rideId>:state.
Worker handlers call this RPC instead of realtimePublisher.publishRideState.
If the RPC fails, the worker throws and outbox retries.
Important acceptance nuance: current acceptance writes the ride, then later calculates fare details. We should avoid broadcasting ride.accepted before the accepted snapshot is complete. Either move fare finalization into the acceptance transaction or delay/enqueue the accepted broadcast only after fare details are persisted.

3. Add monotonic ride-state ordering
Plan:

Add ride_state_version bigint not null default 0 to public.rides.
Every authoritative state mutation increments it:
ride_state_version = ride_state_version + 1
Include these in every ride-state payload and /ride-status response:
rideId
status
updatedAt
eventId
eventType
stateVersion
actorId
Client stores last applied stateVersion per ride.
Client applies event only when:
incoming.stateVersion > local.stateVersion
If version is missing from old payloads, fallback to updatedAt, but prefer version when present.
Add tests for out-of-order events: completed version 5 must not be overwritten by delayed accepted version 4.

4. Broadcast full authoritative snapshots
Plan:

Create one canonical ride snapshot shape used by:
/ride-status/:id
database broadcast payloads
fallback polling
replay/reconciliation
Include full fields, not just { rideId, status }:
pickup/destination
driver details
student details where allowed
fare fields
route/fare metadata
timestamps
stateVersion
event metadata
Refactor current worker payloads so ride.cancelled, ride.completed, ride.status_changed, and ride.waiting stop sending minimal snapshots.
This reduces “event arrived but UI could not update fully” cases.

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



-----------------------------------------------------------------.


I created a ride request on the student side on one device and then accepted it on another device. The UI did not transition to a ride matched screen, but the channel was subscribed. I waited for a bit if the student UI was going to change but it didn't, so I had to manually click the Refresh latest state button before the UI updated to the ride matched screen. Is there any loophole in the current implementation that made the subscribed channel not catch the updated status and then update the screen? 

I created the request on the student side and then accepted on the driver side, After accepting, the student's UI updated and showed that the ride was marched, driver screen also transitioned to active ride. I then cancelled the ride from the driver's UI. on the student's UI, that request was cancelled and the request went back to the waiting screen on the student's UI. After that, I tried to accept the same request again on the driver side. The driver's screen transitioned to active, but the student's screen did not show that the ride has been accepted. 

 ------------------------------------------------------------.


Driver-Side Verification
Use two devices: driver Android app + student app/web. Run staging with correct Supabase/API env.

Driver channel subscribes.
Confirm driver home shows subscribed for driver:<driverUid>:offers.

New request arrives by realtime.
Create one ride request. Confirm driver UI delivery source becomes realtime, not pollingFallback.

Foreground alert works.
Keep driver app foreground on home screen. Create request. Confirm local alert/custom sound fires even when realtime delivers first.

Request sheet dedupes correctly.
Open View Requests. Confirm the ride appears once only.

FCM + realtime duplicate protection works.
If both push and realtime arrive, confirm only one visible notification/alert and one offer row.

Accept ride works.
Accept request. Confirm driver moves to active ride screen/session correctly.

Other pending offers withdraw.
With two drivers online, driver A accepts. Confirm driver B’s request disappears or shows accepted elsewhere.

Realtime-only test.
Run with:

--dart-define=UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED=false
Create request. Confirm it still appears via realtime.

Fallback test.
Run with fallback enabled. Temporarily break realtime/network, then create or recover request. Confirm fallback activates with explicit reason, not quiet-channel silence.

Reconnect test.
Disable network, restore it. Confirm channel retries, resubscribes, and fallback stops after realtime is healthy.

Background/locked-screen test.
Lock driver phone. Create request. Confirm FCM notification arrives. Tap it. Confirm requests sheet opens and request appears once.

Logout/account switch.
Log out driver, log in as another driver. Confirm old channel/offers do not survive.

Backend trace.
In worker logs for one ride, confirm:

ride.requested processed
realtime_broadcast_sent topic=driver:<uid>:offers realtimeEvent=offer.created
fcm_multicast_sent type=new_ride_request



Student-Side Verification
Use student Android app + driver Android app.

Student ride-state channel subscribes.
Create a request and confirm RideRealtimeService subscribes to ride:<rideId>:state.

Waiting search progress updates.
While waiting, confirm search/progress updates arrive without screen-owned polling.

Waiting -> matched realtime transition.
Driver accepts. Confirm student moves from waiting to matched from ride-state update.

No premature FCM snackbar.
If ride_accepted FCM arrives first, confirm snackbar/navigation happens only after authoritative state is applied.

Matched -> waiting transition.
Driver cancels/unassigns/requeues if supported. Confirm student returns to waiting correctly.

Matched -> cancelled.
Cancel ride from driver/admin/student supported path. Confirm student exits matched/waiting correctly.

Matched/active -> completed.
Complete ride. Confirm student sees completed flow and session clears/paywall entitlement refresh happens if applicable.

---.
Manual refresh still works.
Tap manual refresh on waiting/matched. Confirm snapshot recovery updates state.

Notification tap recovery.
Lock student phone. Trigger accepted/cancelled/completed update. Tap notification. Confirm app opens to correct ride state.

Network reconnect recovery.
Disable student network during driver action, restore network. Confirm snapshot/realtime recovery catches up.

App resume recovery.
Background student app during driver accept/cancel/complete, then resume. Confirm state repairs without channel churn.

Auth refresh/session continuity.
Keep app open long enough for token refresh or force refresh/login cycle. Confirm ride channel recovers/resubscribes.

Logout/account switch.
Log out student during active ride state, log in as another student. Confirm old ride subscription/state does not leak.

Backend trace.
For one accepted ride, confirm worker logs:

ride.accepted processed
realtime_broadcast_sent topic=ride:<rideId>:state realtimeEvent=ride.accepted
fcm_multicast_sent type=ride_accepted
Pass condition: driver offers and student ride-state transitions arrive by realtime when healthy, recover by snapshot/FCM when unhealthy, and never duplicate UI rows, notifications, or stale sessions.






Migration Plan

1. Add PostGIS without changing behavior yet

Create a Supabase migration that enables PostGIS and adds a spatial column to public.driver_locations.

Recommended shape:

sql



create extension if not exists postgis with schema extensions;

alter table public.driver_locations
  add column if not exists location_geog extensions.geography(Point, 4326);

update public.driver_locations
set location_geog =
  extensions.ST_SetSRID(extensions.ST_MakePoint(lng, lat), 4326)::extensions.geography
where location_geog is null;

create index if not exists driver_locations_location_geog_gix
  on public.driver_locations
  using gist (location_geog);

create index if not exists driver_locations_available_fresh_idx
  on public.driver_locations(available, updated_at desc);



Keep existing lat, lng, sampled_at, updated_at, and available columns. The app and diagnostics still use them.

2. Update writes first

Change driver-location persistence so every update writes both:

text



lat
lng
location_geog = Point(lng, lat)



Current write path:


driverController.js (line 123)

supabaseStores.js (line 617)

Android native tracking posts into /driver-location, so it remains covered.


Do not change matching behavior in this step. Just make sure every fresh driver row has a spatial point.

3. Replace listAvailableDriversWithinRadius

This is the central change. Replace the current bounding-box + Node Haversine candidate lookup in matchingPlanner.js (line 70) with a Supabase RPC, for example:

sql



create or replace function api.list_available_drivers_within_radius(
  p_pickup_lat double precision,
  p_pickup_lng double precision,
  p_radius_meters double precision,
  p_since_ms bigint,
  p_limit integer
)
returns table (
  driver_id text,
  distance_meters double precision
)
language sql
security invoker
set search_path = ''
as $$
  with pickup as (
    select extensions.ST_SetSRID(
      extensions.ST_MakePoint(p_pickup_lng, p_pickup_lat),
      4326
    )::extensions.geography as geog
  )
  select
    d.driver_id,
    extensions.ST_Distance(d.location_geog, pickup.geog) as distance_meters
  from public.driver_locations d, pickup
  where d.available = true
    and d.updated_at >= p_since_ms
    and d.location_geog is not null
    and extensions.ST_DWithin(d.location_geog, pickup.geog, p_radius_meters)
  order by distance_meters asc, d.updated_at desc, d.driver_id asc
  limit greatest(coalesce(p_limit, 1), 1);
$$;



Then stores.driverLocations.listAvailableSinceInBounds can become listAvailableWithinRadius, or you can keep the JS method name and route it to the RPC for minimal code churn.

4. Preserve every existing matching path

Make sure these still call the same candidate function:


Initial ride request worker: rideRequested.js (line 31)

Search expansion worker: searchExpansionDue.js (line 26)

Requeue worker: server/worker/handlers/rideRequeued.js

Legacy notification sweep: notificationService.js (line 139)


The expanding-radius state remains unchanged in:


matchingService.js (line 78)

internal.ride_search_state

api.create_ride_request

api.apply_search_dispatch


Phase 5. Preserve driver catch-up

Do not remove driver.availability.refreshed.

Current flow:

text



driver posts location
-> server stores new location
-> if online / moved / stale recovery / periodic bucket qualifies
-> enqueue driver.availability.refreshed
-> worker checks waiting rides
-> if driver is within current radius
-> create offer



Keep that exact behavior, but improve the query later.

Minimum safe migration: keep current catch-up loop in driverAvailabilityRefreshed.js (line 35), because it already calculates distance per waiting ride and dedupes through dispatchSearchOffers.

Production hardening after that: add pickup_geog to public.rides too, so driver catch-up can query nearby waiting rides with ST_DWithin instead of scanning NOTIFICATION_SWEEP_RIDE_LIMIT waiting rides.

Phase 6. Add pickup_geog for rides

Add a spatial point for ride pickups:

sql



alter table public.rides
  add column if not exists pickup_geog extensions.geography(Point, 4326);

update public.rides
set pickup_geog =
  extensions.ST_SetSRID(extensions.ST_MakePoint(pickup_lng, pickup_lat), 4326)::extensions.geography
where pickup_geog is null;

create index if not exists rides_waiting_pickup_geog_gix
  on public.rides
  using gist (pickup_geog)
  where status = 'waiting';



Then update api.create_ride_request to write pickup_geog at creation. This makes catch-up production-safe because a driver update can find nearby active searches spatially.

7. Keep offer dedupe exactly as-is

Do not use notifiedDriverIds arrays. Your current design is better:


internal.driver_offers

public.ride_notifications

unique pending offer index on (ride_id, driver_id)

api.apply_search_dispatch


That already prevents duplicate spam and keeps history queryable.

8. Update fallback /available-rides

The driver fallback polling path currently computes nearby waiting rides in Node:


driverController.js (line 375)

driver_request_service.dart (line 21)


For production, convert /available-rides to use either:


hybrid driver_offers snapshot for that driver, preferred; or

PostGIS query against rides.pickup_geog.


Do not leave this as an in-memory scan if thousands of users are expected.

9. Test coverage checklist

Add/adjust tests for:


driver location write creates location_geog

initial ride request finds nearest available fresh drivers

stale drivers are excluded

offline drivers are excluded

expansion 1km -> 2km -> 3km still works

already-notified drivers are not duplicated

driver catch-up still creates an offer

moved driver catch-up works

requeued ride searches again

fallback /available-rides no longer scans all rides

SQL EXPLAIN confirms GiST index use on radius query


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