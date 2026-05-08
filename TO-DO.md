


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


Reliability Target
The scalable model should be: foreground uses Supabase Realtime first; background/locked uses FCM first; snapshot fallback is recovery only. Do not try to guarantee an always-on Supabase socket in background/locked states. Supabase Realtime sends to connected clients, while Android background execution and foreground-service restrictions make persistent background websocket delivery unreliable at scale. FCM high priority is the correct user-visible wake-up path for urgent ride offers.

Sources: Supabase Realtime/Broadcast docs, Firebase Android message priority docs, Android background execution limits, Flutter lifecycle docs.

1. Stop False Stale Detection
Current issue: _staleAfter = 25s treats silence as suspicious. That is wrong for driver offers because no ride request for 25 seconds is normal.

Plan:

Remove or disable the “no event in 25s means stale” behavior for driver:{uid}:offers.
Only mark driver-offers realtime as degraded/stale from concrete signals: CHANNEL_ERROR, TIMED_OUT, CLOSED, connectivity offline/online recovery, auth refresh failure, topic mismatch, or explicit missed-event suspicion.
Keep optional diagnostics like lastRealtimeHeartbeatAt, but do not trigger polling from ordinary silence.
Acceptance: app can sit idle for 5-10 minutes with channel subscribed and no fallback activation.
2. Keep Foreground Realtime Stable
Goal: if app is foreground and subscribed, polling should not interfere.

Plan:

Keep the recent fix: harmless resume events must not force resubscribe if topic is unchanged and health is connected/connecting.
Prevent fallback refresh on attach/resume when realtime is healthy unless this is cold start or explicit user refresh.
Keep fallback available for degraded states only.
Add internal reason codes for fallback activation: cold_start, manual_refresh, channel_error, timed_out, closed, network_reconnect, notification_tap, auth_refresh, sequence_gap.
Acceptance: while foreground/subscribed, creating a ride request produces offer.created via realtime and UI shows no polling fallback unless realtime actually fails.
3. Use FCM As Background / Locked Delivery Bridge
Goal: background delivery should be push-first, not websocket-first.

Plan:

Ensure offer.created FCM payload includes enough data to display notification immediately: eventId, offerId, rideId, driverId, pickupName, destinationName, createdAt, type=new_ride_request.
Send Android high-priority FCM only for user-visible urgent ride offers.
Do not make network calls before displaying the notification in background message handling.
On notification tap, open app and run snapshot recovery for that rideId / driver offer.
Foreground FCM should not show a duplicate local notification if realtime/in-app UI already handles the offer.
Acceptance: locked-screen test receives one notification; opening it reconciles the offer state even if realtime socket was disconnected.
4. Restrict Snapshot Fallback To Unavoidable Recovery
Fallback should be an authoritative repair mechanism, not normal delivery.

Plan:

Keep the mobile-only realtime-only flag for testing.
In normal mode, trigger driver-offer snapshot only on cold start, notification tap, manual refresh, channel error/timeout/closed, network reconnect after offline, auth token refresh, or detected event gap.
Do not trigger snapshot because “no realtime events happened recently.”
Add telemetry for every fallback trigger with reason and active channel state.
Keep fallback bounded and rate-limited to avoid thousands of users creating spikes after reconnect.
Acceptance: fallback rate is low during healthy realtime testing, and any fallback event has an explicit reason.
5. Add Event IDs And Dedupe Everywhere
This is required for correctness when realtime, FCM, and snapshot all race.

Plan:

Backend offer.created realtime payload must include stable eventId, offerId, rideId, driverId, createdAt.
FCM payload must include the same identifiers.
Client maintains a small in-memory processed-event cache keyed by eventId, plus offer identity keyed by offerId or rideId + driverId.
UI list dedupes by offer identity.
Notification display dedupes by offerId / rideId + driverId, so FCM retries or duplicated tokens do not show duplicate alerts.
Backend FCM sending should be idempotent per offer, not per worker attempt.
Acceptance: one ride request cannot produce duplicate offer rows or duplicate visible notifications for the same driver/offer.
6. Make Delivery Telemetry Per Offer
Current global banner is useful but not enough.

Plan:

Track per-offer delivery metadata: arrivedBy=realtime|fcm|snapshot, firstSeenAt, lastUpdatedAt, eventId, offerId, rideId.
If snapshot later confirms an offer first seen by realtime, keep arrivedBy=realtime and add confirmedBy=snapshot.
If FCM wakes the app and snapshot loads it, use arrivedBy=fcm, confirmedBy=snapshot.
Show per-offer diagnostics in debug/staging UI only, not production user UI.
Add worker logs with same IDs so one request can be traced across API, worker, FCM, Supabase, and client.
Acceptance: for any test ride, we can say exactly which path delivered it first.
Recommended Implementation Order

Remove quiet-channel stale fallback for driver offers.
Tighten fallback trigger reasons and logging.
Add per-offer delivery metadata on mobile.
Add stable event IDs to realtime and FCM payloads.
Add client-side dedupe for realtime/FCM/snapshot.
Harden FCM foreground/background behavior.
Load test fallback rate and worker fanout behavior.
This should be implemented before relying on Stage 9 broadly, because Stage 9 will reuse the same realtime/fallback principles for more sensitive ride-state flows.

    