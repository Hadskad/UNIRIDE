1. Worker crash matrix
Not just “worker delayed.”
Test these specifically:

worker stopped before claim
worker stopped after claim before handler runs
worker stopped after some offers written but before side effects finish
worker restarted after each case
Expected:
no permanently stuck rides
no stuck outbox events
no duplicate active offers
search resumes correctly
                     

2. Add deterministic crash injection
We should not rely on physically killing the process at random. Add test-only hooks or scripts that stop execution at exact points:
after outbox claim
before handler starts
after apply_search_dispatch
after first driver offer broadcast
before complete_outbox_event

Run crash cases
For each case:
create ride
force worker to stop at that point
restart worker
assert final DB state

Required pass conditions
no outbox_events.status = 'processing' older than threshold
ride remains waiting or progresses correctly
ride_search_state.status = 'searching' while waiting
no duplicate pending offers for same ride_id + driver_id
drivers eventually see offers through realtime or polling
outbox backlog drains






2. End-to-end concurrent request soak
Not a short burst only.
Run 30-60 minute soak with:

sustained student request/cancel/re-request traffic
driver availability changes
accept/cancel/requeue/completion churn
Expected:
stable latency
no runaway retries
no stuck waiting rides
no orphan passenger rows
outbox backlog drains continuously

3. Accept-race soak
Repeatedly hammer the same rides with many driver accept attempts.
Expected:

exactly one accepted driver
losing offers withdrawn
no driver keeps stale active UI
no split-brain passenger state

$env:API_BASE_URL="https://uniride-api-staging.onrender.com"
$env:SUPABASE_DB_URL="postgresql://postgres.yzpqfwrjnhojxowqpyko:@Musbaujr99@aws-1-eu-central-1.pooler.supabase.com:6543/postgres"                         
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:ACCEPT_RACE_RIDE_COUNT="10"
$env:ACCEPT_RACE_DRIVER_COUNT="10"
$env:ACCEPT_RACE_ATTEMPTS_PER_RIDE="15"

npm --prefix server run soak:accept-race



4. Shared lifecycle churn
For filled and unfilled shared rides:

join
cancel before full
switch to private
fill to full
attempt individual cancel after full
driver accept
requeue
complete
Expected:
seat counts always correct
passenger terminal states correct
no student locked out by stale active-passenger state

$env:API_BASE_URL="https://uniride-api-staging.onrender.com"                       
$env:SUPABASE_DB_URL="postgresql://postgres.yzpqfwrjnhojxowqpyko:@Musbaujr99@aws-1-eu-central-1.pooler.supabase.com:6543/postgres"                         
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:SHARED_CHURN_CYCLE_COUNT="10"
$env:SHARED_CHURN_CONCURRENCY="3"
$env:SHARED_CHURN_DRIVER_COUNT="6"

npm --prefix server run soak:shared-lifecycle-churn



4.5 Focused shared join/grouping soak
tests:

many students requesting the same shared route concurrently
multiple route groups in parallel
simultaneous waves plus delayed/staggered waves
exact minimum group count: ceil(requestsPerRoute / 5)
no duplicate underfilled waiting_for_match groups
exact ride seat_count / passenger_count totals
every passenger row is active and reserves exactly 1 seat
no student gets duplicated into multiple active passenger rows
API responses point back to the actual route groups

$env:API_BASE_URL="https://uniride-api-staging.onrender.com"                       
$env:SUPABASE_DB_URL="postgresql://postgres.yzpqfwrjnhojxowqpyko:@Musbaujr99@aws-1-eu-central-1.pooler.supabase.com:6543/postgres"                         
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:CLEANUP_ON_SUCCESS="true"

npm --prefix server run soak:shared-join-grouping

5. Realtime-off / bad-auth / partial-delivery tests
Validate under active rides and driver offers:

Supabase realtime off
channel auth failure
FCM failure
delayed worker broadcasts
Expected:
state converges by snapshot/polling
no ghost waiting/accepted screens
no duplicated notifications causing wrong UI

$env:API_BASE_URL="https://uniride-api-staging.onrender.com"                       
$env:SUPABASE_DB_URL="postgresql://postgres.yzpqfwrjnhojxowqpyko:@Musbaujr99@aws-1-eu-central-1.pooler.supabase.com:6543/postgres"                         
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:CLEANUP_ON_SUCCESS="true"
$env:REALTIME_CONVERGENCE_STRICT_OUTBOX="true"

npm --prefix server run soak:realtime-fallback-convergence

6. Operational cleanup / recovery drills
You need to prove you can recover staging from bad test runs cleanly:

cancel noisy waiting rides
clear waiting_for_match pools
verify no pending offers remain
verify no stuck processing events remain

7. Invariants after every load run
These should be checked automatically:

one active ride/passenger per student
one driver per accepted ride
no shared ride over capacity
no active passenger on cancelled/completed invalid state
no orphan ride_search_state
no stuck processing outbox events past threshold
no duplicate pending offers for same ride_id + driver_id




--------------------------------------------------------------------------


FLUTTERWAVE DASH

What you must set up
Flutterwave dashboard / account
For this codebase, you need all of these:

v4 live API credentials

Client ID
Client Secret
official auth doc: https://developer.flutterwave.com/docs/authentication
Production payout base environment

production host is https://f4bexperience.flutterwave.com/
official environments doc: https://developer.flutterwave.com/docs/environments
Payout / transfer access enabled on the account

your “payout rule” change likely belongs here
official transfer orchestrator docs explicitly say direct transfers require payout setup/access:
https://developer.flutterwave.com/docs/direct-transfer-flow
IP whitelisting

Flutterwave’s payout docs list this as a requirement
if your Render service outbound IPs are not the same IPs whitelisted on Flutterwave, payout requests can fail
docs: https://developer.flutterwave.com/docs/direct-transfer-flow
Sufficient Flutterwave payout balance

also an explicit requirement in the payout docs
docs: https://developer.flutterwave.com/docs/direct-transfer-flow
Webhook configured on Flutterwave dashboard

URL should point to your backend webhook endpoint
set a secret hash in Flutterwave dashboard
enable webhook events / retries
docs: https://developer.flutterwave.com/docs/webhooks
UniRide backend env vars
Set these on the API service:

FLW_CLIENT_ID=...
FLW_CLIENT_SECRET=...
FLW_TRANSFER_API_BASE_URL=https://f4bexperience.flutterwave.com
FLW_IDP_BASE_URL=https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect

FLW_SECRET_KEY=...
FLW_SECRET_HASH=...   # or FLW_WEBHOOK_SECRET_HASH
FLW_TRANSFER_CALLBACK_URL=https://YOUR-API-DOMAIN/webhooks/flutterwave
# or set UNIRIDE_PUBLIC_API_BASE_URL and let the code derive the callback URL

WALLET_BANK_ACCOUNT_ENCRYPTION_KEY=YOUR_RANDOM_BASE64_KEY

MIN_WITHDRAWAL_NGN=200
MAX_WITHDRAWAL_NGN=20000
DAILY_WITHDRAWAL_LIMIT_NGN=50000

                                      TO-DOs
2. A Scheduled Ride Can Be Marked “Missed” Through the Wrong Path
In plain English: there are two ways the system can say “the student missed the ride.”
One path is the proper path:
driver reports no-show
5-minute grace window starts
if time expires, ride becomes missed
But there is also a shortcut path where a scheduled accepted ride can be marked missed directly through the generic ride-status update route. That is like having a front door with security, but also a side door that skips the rules.
Why this matters:
The student can lose the ride without the intended grace process.
Notifications and lifecycle behavior can become inconsistent.
Different code paths can produce slightly different outcomes for the same business event.
Best fix:
Remove direct missed updates for scheduled rides from the generic /ride-status-update flow.
Make markStudentNoShow the only allowed way to begin a missed-ride flow for scheduled rides.
Make grace expiry the only path that turns grace_window into missed.
What to change:
In [rideController.js (line 1635)](C:/Users/HP/flutter_projects/uniride/server/rideController.js:1635), reject status === "missed" for scheduled rides in the generic update endpoint.
If needed, allow direct missed only for admin/test tooling, not production user routes.
Consider deprecating legacy_update_ride_status for scheduled terminal transitions.
The best implementation shape:
Scheduled flow:accepted
driver triggers markStudentNoShow
ride enters grace_window
worker expires grace
ride becomes missed

No other production path should set scheduled rides to missed.
3. The Worker Is Too Small for Rush-Hour Scale
In plain English: the architecture depends on a background worker to do important tasks like:
dispatch scheduled rides
send reminders
expire grace windows
process outbox events
But production is configured like a very small single-lane road. One starter worker, small batch sizes, and a 60-second reconcile interval. If thousands of students schedule rides around the same few times, the worker can fall behind.
Why this matters:
Dispatch may start late.
T-20/T-10 reminders may arrive late.
Grace windows may expire late.
Users may see stale states for too long.
Best fix:
Treat the worker as a horizontally scalable subsystem, not a single helper process.
Increase worker replicas.
Reduce reconcile intervals.
Increase batch sizes carefully.
Add backlog and lag metrics.
What to change:
Production config in [render.production.yaml (line 77)](C:/Users/HP/flutter_projects/uniride/render.production.yaml:77).
Current values like WORKER_BATCH_SIZE=4 and WORKER_RECONCILE_INTERVAL_MS=60000 are too conservative for peak-load scheduled operations.
Recommended target direction:
Multiple worker replicas.
Reconcile every 5s to 10s, not 60s, for scheduled lifecycle checks.
Higher batch sizes, e.g. 50-200, after profiling.
Per-queue metrics:outbox backlog
oldest unprocessed event age
scheduled dispatch lag
grace expiry lag
notification attempt backlog

The best implementation shape:
Keep SQL idempotent so multiple workers are safe.
Scale workers horizontally with SKIP LOCKED.
Alert if queue lag exceeds a small threshold near scheduled departure windows.
4. Payment and Penalty Are Not Truly Connected to the Ride
In plain English: the ride screen talks as if payment belongs to the ride, but the backend payment API still only knows:
driver ID
amount
client request ID
PIN
So the system knows “student paid driver X amount Y,” but not reliably “student settled ride Z.” That is a problem if you want proper:
fare reconciliation
underpayment detection
overpayment detection
missed-ride penalty charging
Why this matters:
The ride can be completed without a trustworthy ride-linked payment record.
Penalty charging cannot be enforced cleanly.
Finance and support become messy later.
Best fix:
Introduce a real ride-payment object in the backend.
Payments should be created against a rideId, not just a driverId.
The payable amount should be server-derived and locked from the ride record.
What to add:
ride_payments or equivalent table with:ride_id
student_id
driver_id
expected_amount_naira
paid_amount_naira
status
payment_type (fare, penalty, partial, adjustment)
timestamps

A ride-linked endpoint like:POST /rides/:rideId/pay
server resolves allowed amount
client cannot arbitrarily change it unless explicitly allowed

For no-show penalties:
Add a policy table/config:penalty type
fixed amount or percentage
when it applies
wallet minimum rules

On grace expiry to missed, create a penalty charge record, not an immediate ad hoc deduction hidden in controller logic.
Run deduction through the same wallet ledger model as normal money movement.
The best implementation shape:
Ride owns fare state.
Payment endpoint references rideId.
Wallet ledger references both the ride and transaction.
paymentStatus and payableAmountNaira come from real persisted finance records, not placeholders.
5. A Ride Can Stay Marked “Failed” Even After It Starts Recovering
In plain English: if the system says “we failed to find enough matching passengers,” and then later another student joins that same ride, the failure label may stay attached even though the ride is now alive again. That is like a delivery app still showing “order failed” after the restaurant actually accepted it.
Why this matters:
Students can see the wrong state.
The UI can show recovery actions when the ride is already recovering.
Notifications and support logic can become confusing.
Best fix:
Whenever a new passenger joins a scheduled ride, recompute and normalize student_status_detail.
If the ride is no longer in a genuine failure state, clear failure fields immediately.
What to change:
In the scheduled shared join logic in [20260622120000_shared_terminal_passenger_repair.sql (line 356)](C:/Users/HP/flutter_projects/uniride/supabase/migrations/20260622120000_shared_terminal_passenger_repair.sql:356), after passenger totals are updated:if status is waiting_for_match, set detail back to seat_reserved
if status is scheduled_confirmed, set detail to driver_assignment_pending
if status is waiting, set detail to assigning_driver
clear stale suggested_alternatives, keep_waiting_until, and related failure fields when recovery occurs

The best implementation shape:
Do not treat student_status_detail as a write-once flag.
Treat it as a derived state that must be normalized whenever booking, cancellation, dispatch, requeue, or recovery changes the ride.
Add tests for:matching_failed -> later join -> back to seat_reserved
driver_assignment_failed -> later successful driver search -> driver_assigned

Overall Best Path
If I were fixing this for real production scale, I would do it in this order:
Narrow the scheduled advisory lock.
Remove the direct scheduled missed shortcut and force the grace-window path.
Resize and instrument the worker subsystem.
Make payment truly ride-linked and add a proper penalty ledger flow.
Normalize stale failure states on every recovery mutation.
That order gives the biggest risk reduction first:
concurrency correctness
lifecycle correctness
operational throughput
financial correctness
UX/state consistency
If you want, I can turn this into a concrete engineering plan with exact schema changes, controller changes, and test cases for each fix.