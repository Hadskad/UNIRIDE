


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


FOR RLS, DO NOT STORE SUBSCRIPTION STATUS AND RATE LIMIT(IF ANY) ON THE SAME TABLE WHERE USERS CAN READ AND WRITE THEIR OWN DATA
ADD RATE LIMIT TO BACKEND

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