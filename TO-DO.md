Add a Persistent Disk (SQLite durability)
In the service → Disks → Add Disk

Mount Path: /var/data
Size: choose based on expected usage (start small if needed)
Then add an environment variable:

Key: UNIRIDE_DB_PATH
Value: /var/data/uniride.db
This makes SQLite persist across deploys/restarts (your code already reads UNIRIDE_DB_PATH in server/db.js).


To add a persistent disk in Render, navigate to your service in the Render Dashboard, go to the Disks tab, and click Add Disk. Specify a unique absolute mount path (e.g., /var/data) and choose a size (minimum 1 GB). This enables file persistence across deploys and restarts, as the default filesystem is ephemeral.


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
  ('park', 'complex', 600, true, extract(epoch from now())::bigint * 1000),
  ('park', 'quarters_nh', 1000, true, extract(epoch from now())::bigint * 1000),
  ('park', 'aisha_buhari', 600, true, extract(epoch from now())::bigint * 1000),
  ('park', 'aisha_hall', 600, true, extract(epoch from now())::bigint * 1000),
  ('park', 'new_male_a', 600, true, extract(epoch from now())::bigint * 1000),
  ('park', 'new_male_b', 600, true, extract(epoch from now())::bigint * 1000),
  ('complex', 'gate_4', 900, true, extract(epoch from now())::bigint * 1000),
  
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




Navigate to WaitingForDriverScreen immediately after the local SyncService.createRideRequest(...) write, then let sync happen in the background.
Move initial driver notification fan-out off the critical request-response path on the server.
Parallelize driver notification sends instead of awaiting them sequentially.
Make the waiting-screen loading state explicit: gold spinner, loading text, maybe request ID.
Treat “network available” separately from “backend reachable”.
