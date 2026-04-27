                     Below is a list of what needs to be done. Every listed has been expanded upon in /project_docs/hybrid_migration.
                     Note: This is not the implementation Roadmap, the implementation roadmap has been provided in /project_docs/hybrid_migration/implementation_roadmap.md



1. Architecture decisions  C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\architecture_decisions.md

You need to lock these first, otherwise implementation will thrash.

Choose the realtime transport.
Best fit here: Supabase Realtime Broadcast
Define what becomes realtime vs what stays polling fallback.
Realtime: driver offers, ride accepted, ride cancelled, ride completed, ride status changes
Polling fallback: cold start recovery, resume after disconnect, missed event recovery, rare sanity checks
Decide the backend ownership model.
HTTP remains for commands: create ride, accept ride, update ride status, post driver location
Realtime becomes for state delivery only
Decide whether offer delivery is:
direct from rides table changes, or
through a new targeted driver_offers table
The second is the correct option for this app.


2. Data model and backend redesign
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\data_model+backend_redesign.md

This is the real core of the migration.

You will need new server-side state for targeted delivery:

driver_offers
one row per active driver-offer assignment
status like pending, accepted, expired, dismissed
timestamps, TTL/expiry, ride id, driver id, distance snapshot
ride_events or outbox_events
durable events for async processing
used for retries, idempotency, observability
possibly ride_search_state
current search step, radius, last expansion time, notified count
avoids recomputing search state from scratch all the time
indexes for hot access paths
driver_offers(driver_id, status, created_at)
rides(student_id, status, updated_at)
rides(driver_id, status, updated_at)
ride_events(status, created_at)
whatever supports current active ride lookup and cleanup efficiently
You also need cleanup rules:

expire stale offers
archive/trim old events
prevent duplicate active offers for same ride/driver
ensure only one active driver owns a ride at acceptance

3. Async worker and event pipeline
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\async_worker+event_pipeline.md

Hybrid only works well if you stop doing hot matching/delivery work inline on request paths.

You need a worker flow like this:

API receives command
API writes source-of-truth row(s)
API writes outbox/event row
worker consumes event
worker computes target drivers / offer rows / notifications
worker emits updates and/or sends FCM
Needed worker responsibilities:

create driver offers when a ride is requested
expand search radius over time
expire offers
notify drivers via FCM when appropriate
notify students on accept/cancel/status changes
retry failed delivery safely
guarantee idempotency
Current logic that should move into this model:

setInterval notification sweep
in-memory matching scans
availability catch-up paths tied too closely to HTTP calls


4. Mobile app changes
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\mobile_app_changes.md

You need a new client-side realtime layer, not just backend changes.

For drivers:

add a DriverOffersRealtimeService
subscribe to that driver’s active offers
update driver_home_screen and driver_requests_list to read from realtime state first
keep polling fallback only when:
realtime disconnected
app resumed
explicit refresh
stale subscription window exceeded
For students/drivers ride status:

add a RideRealtimeService
subscribe to the current ride’s state changes
feed updates into SyncService / RideRecoveryService
keep polling fallback for:
reconnect recovery
app cold start
notification-open recovery
stale/no-event timeout
For app integration:

connect realtime auth to current Firebase-authenticated user flow
define subscription lifecycle on login/logout/app background/foreground
merge realtime events into existing cached state without fighting polling timers
make sure missed events don’t corrupt local state


5. Security and auth
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\security+auth.md

This is easy to underestimate.

If mobile clients connect to Supabase Realtime directly, you need:

proper client auth strategy
RLS policies so users only receive rows they are allowed to see
no service-role key in the app
driver can only see their own driver_offers
student/driver can only see rides they belong to
status/event payloads must not leak unrelated rides
This is a major design step. It has to be solved before rollout.

6. Fallback and recovery rules
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\fallback+recovery_rules.md
This is what makes hybrid reliable instead of fragile.

You need explicit fallback rules for:

app launched cold
app resumed from background
websocket disconnected
token/auth refresh
missed notification
realtime lag/stall
backend worker lag
duplicate or out-of-order events
Recommended fallback behavior:

on app resume: immediate snapshot refresh
on realtime disconnect: re-enable bounded polling
on reconnect: fetch authoritative snapshot, then resubscribe
if no realtime event arrives within freshness SLA: trigger fallback poll
notification tap should always route through authoritative recovery, not trust notification payload alone


7. Ops, testing, rollout
C:\Users\HP\flutter_projects\uniride\project_docs\hybrid_migration\ops+testing+rollout.md


This is not optional for this migration.

You need:

DB migrations
environment/config changes for Supabase realtime usage
feature flags to enable hybrid per flow
logs for:
event created
worker processed
offer published
subscription connected/disconnected
fallback polling triggered
duplicate/late event ignored
dashboards/alerts for:
worker lag
realtime connection count
offer creation failures
event retry counts
missed acceptance notifications
fallback poll rate spikes
Testing required:

unit tests for offer/event reducers
backend integration tests for worker idempotency
auth/RLS tests
mobile tests for reconnect, background/resume, and stale fallback
load tests for 300 drivers + 1000 users
race tests for two drivers accepting the same ride
chaos tests for dropped notifications and websocket disconnects
What can be reused from the current app
You already have useful pieces:

FCM service and backend token registration
local notification routing
SyncService for snapshot merge and polling fallback
RideRecoveryService for cold-start recovery
route-specific backend auth and current-ride endpoints
driver location posting flow
So this is not a rewrite from zero. But it is still a substantial architecture change.

What must be built new
The critical new pieces are:

targeted driver_offers model
event/outbox + worker
realtime subscription services in Flutter
RLS/auth model for realtime
fallback orchestration between realtime and polling
rollout/observability layer
Recommended implementation order

Finalize target architecture and security model.
Add new tables/indexes/events without changing app behavior.
Build worker/outbox pipeline.
Generate driver_offers server-side.
Add driver realtime subscriptions with polling fallback retained.
Add ride-status realtime subscriptions with polling fallback retained.
Roll out behind flags and compare realtime vs polling behavior.
Reduce polling only after stability is proven.
Blunt summary
To do this properly, you need:

new backend data structures
a worker pipeline
realtime client subscriptions
auth/RLS design
fallback/recovery rules
staged rollout and observability


------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------


