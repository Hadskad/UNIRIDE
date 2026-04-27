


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






3. Driver Offers Polling
For:

driver_home_screen.dart (line 274)
driver_requests_list.dart (line 36)
backend hot path driverController.js (line 78)
backend matching loop matchingService.js (line 73)
Rules:

Only one offers poller may run per driver session.
If the requests sheet is open, suspend home-screen offer polling.
If the driver has an active ride, stop offers polling completely.
On becoming available or opening the requests UI: immediate refresh.
If the last response had at least one offer: poll every 8s.
After 3 consecutive empty responses: poll every 15s.
After 10 consecutive empty responses: poll every 30s.
If driver location changes by >= 150m since the last offers fetch: trigger an immediate refresh and reset to the fast interval.
If app is backgrounded/inactive: pause polling.
On resume: immediate refresh.
This is the highest-value change because /available-rides is your most expensive polling endpoint.

4. Driver Location Posting
For:

driver_location_service.dart (line 72)
Rules:

If driver is available and has no active ride:
moving: post every 10s
stationary for >= 60s: post every 20s
If driver has an active ride:
moving: post every 5s
stationary for >= 60s: post every 10s
“Moving” means location changed by >= 25m since the last successful post.
If driver toggles offline/unavailable:
send one immediate available=false
stop periodic posting after that
If app resumes and driver is available: do one immediate location post.
This cuts idle location traffic significantly without hurting active-ride responsiveness.

5. Student Web Ride Polling
For:

ride-status-overview.tsx (line 26)
Rules:

On page open: immediate refresh.
While page is visible:
unchanged for < 2 min: poll every 15s
unchanged for > 2 min: poll every 30s
If ride becomes terminal: stop polling.
If browser tab is hidden: pause polling.
On tab visible again: immediate refresh.
Web can be slower than mobile because it is not your primary real-time experience.

6. Admin Dashboard
Optional, but I’d change it too.

For:

admin-dashboard.tsx (line 10)
Rules:

If tab visible: poll every 15s
If tab hidden: pause
Manual refresh remains available
Current 5s is unnecessarily aggressive for admin.

Expected Effect

These rules should cut idle polling a lot:

student status polling: roughly 33-66% fewer requests during long waits
driver offer polling: much larger reduction when offers are usually empty
driver location posts: roughly 40-60% reduction for idle available drivers
Recommended First Implementation Order

Driver offers polling
Driver location posting
Student mobile adaptive ride polling
Web ride polling
Admin dashboard polling
If you want, I can now convert these exact rules into an implementation plan by file, or start coding the driver offers + driver location changes first.
