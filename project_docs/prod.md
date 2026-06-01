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
