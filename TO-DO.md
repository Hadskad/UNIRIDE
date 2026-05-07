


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


Launch rider app with Stage 7 env defines and confirm driver channel subscribes.
Launch student app and create a ride request.
Confirm driver-offers realtime callback hits breakpoint.
Accept the ride.
Confirm ride-state callback hits breakpoint on student side.
Background/resume both apps.
Confirm they resubscribe and still receive the next event.
Disable network briefly, then restore it.
Confirm fallback/recovery catches up.
Log out and back in.
Confirm old subscriptions do not survive account change.




Do it as a pure tracing exercise. No code changes, no flag changes unless something is currently off.

The goal is to prove one single path:

student action hits API
API enqueues the right work
worker processes it
worker publishes to Supabase
rider app receives the broadcast callback
UI shows realtime, not just pollingFallback

Preconditions

Before the trace, make sure these are already true:


rider app is a fresh flutter run build with the current Stage 7 banners

rider is signed in, online, available, and has no active ride

student account is valid and can create requests

Render staging API and worker are both running

these backend flags are already on:

HYBRID_OUTBOX_WRITE_ENABLED=true

HYBRID_WORKER_PROCESSING_ENABLED=true

HYBRID_BROADCAST_PUBLISH_ENABLED=true





What success must look like

On the rider device, for the request you create, you want all of these:


subscribe banner becomes subscribed

delivery banner becomes realtime

delivery message becomes:

driver_offers_broadcast_received event=offer.created rideId=... offerId=...





That is the clean proof.

Exact trace procedure

Start from a clean rider state

On the rider device:

open driver home

make rider ONLINE

wait for the realtime banner




What you need to see before creating the request:


subscription banner:

subscribed




not:

starting

failed

disconnected





If it is still starting, stop there. The trace is not valid yet.

Note the driver topic

From the rider UI banner, note:

driver:<uid>:offers




This is the exact channel that should receive offer.created.

Open logs in parallel

Have these open before creating the request:

Render API logs

Render worker logs

Supabase Realtime logs if you want extra confirmation

rider app screen with the debug banners visible




You are not changing anything here, only watching.

Create exactly one new ride request

From student web or student mobile, create one fresh request.

Immediately record:


approximate timestamp

student UID if known

pickup/destination used


Confirm the API ingress

In Render API logs, around that timestamp, you should see the POST /ride-requests request log.

That proves:


student action reached backend

backend accepted the student token and route


If you do not see that, stop there. The trace failed before Realtime.

Confirm the worker processed the event

In Render worker logs, around the same timestamp, look for the event-processing path for the new request.

At a minimum, you want evidence that the worker handled the request-side event and attempted downstream side effects.

Most importantly, you want Realtime publisher logs from realtimePublisher.js (line 52):


event: "realtime_broadcast_sent"


For the driver offers path, the topic should be:


driver:<that_driver_uid>:offers


If you see realtime_broadcast_failed, then the problem is server-side publish, not mobile subscribe.

Watch the rider app banner immediately after publish

On the rider app, the delivery-source banner should change from:

notStarted

or

pollingFallback




to:


realtime


And the raw message should become:


driver_offers_broadcast_received event=offer.created rideId=... offerId=...


This is the key proof that the actual callback fired.

Distinguish Realtime from polling

Interpret the banner exactly like this:


realtime

means the last state-changing offer update came from the Realtime callback




pollingFallback

means the last state-changing offer update came from polling






If you get:


pollingFallback

lastRealtimeDeliveryMessage=no_realtime_delivery_observed

lastRealtimeFailureMessage=no_realtime_failure_observed


that means:


polling found the request

no Realtime broadcast callback was observed

no Realtime failure callback was observed either


That is not a successful Realtime trace.

Optional terminal proof

If you are attached to flutter run, also look for:

[DriverOffersRealtimeService] driver offers broadcast received event=offer.created ...




That is the same proof as the banner, just from the debug log stream.

How to interpret outcomes

Best case:


API log for POST /ride-requests

worker realtime_broadcast_sent for driver:<uid>:offers

rider app banner switches to realtime

rider app message shows driver_offers_broadcast_received ...


That proves end-to-end driver-offers Realtime delivery.

Case: request appears but banner stays pollingFallback

That means:


polling surfaced the request

Realtime delivery is still unproven


Then narrow it by checking:


worker publish log

rider subscribe state


Case: worker shows realtime_broadcast_sent but rider still shows no Realtime delivery

That narrows it to:


wrong topic/user mismatch

rider app subscription not actually live

app callback not receiving/processing despite publish


Case: rider banner still starting

That means:


do not even test delivery yet

subscribe handshake is not complete


How to do this without breaking anything

Do not change code.

Do not change schema.

Do not change flags if they are already correct.

Do not restart services mid-trace.

This is only:


one rider app session

one student request

log observation across existing systems


So the safe run is:

confirm rider banner says subscribed
create one request
inspect API log
inspect worker publish log
inspect rider delivery-source banner

That is the minimal, non-breaking, decisive trace.

If you want, after your next run, paste:


the rider banner state/message

the relevant API log line

the relevant worker realtime_broadcast_* log line


and I’ll tell you exactly where the path succeeded or broke.