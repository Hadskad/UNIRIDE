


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


Recommended Stage 9 Phases

Phase 9.1: Harden RideRealtimeService Before Screen Cutover

Remove quiet-channel stale behavior for ride state where silence is normal.
Do not force resubscribe on harmless resume if topic is unchanged and channel is healthy.
Add explicit subscribe status diagnostics like we did for driver offers.
Add controlled fallback/recovery reasons: cold_start, app_resume, notification, channel_error, timed_out, closed, network_reconnect, auth_refresh, manual_refresh.
Acceptance: ride-state channel can stay subscribed quietly without triggering false recovery loops.




Phase 9.2: Student Waiting Flow Cutover

Keep WaitingForDriverScreen as UI/navigation only.
Let RideRealtimeService push ride.search_progress, ride.accepted, ride.cancelled, and ride.completed into SyncService.
Keep manual refresh and recovery fallback.
Remove or disable _pollTimer only after realtime + fallback is proven.
Acceptance: waiting-to-matched transition happens through realtime, while snapshot recovery still works.


Phase 9.3: Student Matched Flow Cutover

Make RideMatchedScreen consume SyncService state updated by realtime.
Handle ride.waiting by navigating back to waiting.
Handle ride.cancelled and ride.completed exactly as today.
Remove the matched-screen polling timer only after behavior parity is verified.
Acceptance: matched-to-waiting, matched-to-cancelled, and matched-to-completed transitions work without screen polling.


Phase 9.4: Driver Active-Ride Cutover

Make ActiveRideScreen subscribe through RideRealtimeService using the current active ride session.
Move the 10s _statusTimer behavior into centralized recovery/fallback logic.
Preserve complete/cancel actions, session clearing, fare updates, and unassignment handling.
Acceptance: driver active ride exits correctly on waiting, cancelled, or completed, and fare/student details update from realtime or recovery snapshot.
Phase 9.5: Notification And Lifecycle Recovery

Ensure notification taps always call authoritative recovery first, then attach/reconcile realtime.
Ensure app resume triggers snapshot recovery only when needed, not forced channel churn.
Ensure auth refresh/network reconnect causes controlled recovery and resubscribe.
Acceptance: locked-screen notification open restores the correct ride state even if websocket was disconnected.


Phase 9.6: Remove Screen-Owned Polling

Remove waiting-screen timer.
Remove matched-screen timer.
Remove active-ride 10s timer.
Keep manual refresh and centralized recovery.
Acceptance: no screen owns periodic ride-state polling; fallback is centralized in RideRealtimeService/recovery services.