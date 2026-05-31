                           PROUCTION RELEASE CHECKLIST In Sha Allah
1. Audit wallet Deposit, Pay, and Withdraw architecture for thousands of concurrent users.

1.5 Add logic to the Transaction history of the wallet screen. the logic is simple, display any action that caused money addition or removal. whether it's qr pay to x user, penalty fee on x to x ride, etc.

2. Optimize app for speed, end-to-end. study and optimize frontend architecture for speed, then study ride request lifecycle, and see areas that could be optimized for speed.`

3. Optimize User side UI(home screen refactor)/UX.

4. Implement shared Scheduled ride logic, Also, implement a way that when a user requests a share scheduled ride and the driver is at the pickup point, if the user does not appear, the user is penalized. A certain amount is deducted, so plan for these two. On the driver's side, add a way to start the timeout or something like that. Just plan the flow to make users stick to the time. 

4.5 Audit Private->On Demand, Private->Scheduled, Shared->On demand, Shared-> Scheduled ride logic for production readiness for thousands of concurrent users

5. Clarify pricing

6. Add pay button to user side active ride screen that navigates to ride pay screen

7. Confirm user receives high urgency notification when a driver accepts 

10. Add an "Active Ride" pill button on homescreen that takes user to any ride state they're actively in(applies to both user and driver).

11. Order pickup and dropoff locations alphabetically

12. Onboarding screens explaining app benefits and usage.

13. Add a floating whatsapp icon to the homescreens that start a chat with customer care.

14. Prompt users to allow required permissions, and make it possible to navigate to each permission setting from in-app

15. Add an in app way that strictly prompts users to update the app when there's a new update. Block continous old version usage after a specific time window.


flutter run --release --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com

flutter build appbundle --release --dart-define=UNIRIDE_API_BASE_URL=


flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com

set SHARED_RIDE_SEAT_CAPACITY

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





CURRENTLY: 
WORKER_BATCH_SIZE=10
WORKER_MAX_EVENT_CONCURRENCY=2
OUTBOX_PROCESSING_LEASE_MS=300000 i.e 5 min

INCREASE VAULUES AS LOAD GROWS



.\node_modules\.bin\supabase.cmd start
.\node_modules\.bin\supabase.cmd db reset --local
.\node_modules\.bin\supabase.cmd test db --local


.\node_modules\.bin\supabase.cmd stop






flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com --dart-define=UNIRIDE_SUPABASE_URL=https://yzpqfwrjnhojxowqpyko.supabase.co --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_SVQ8ZdV0yCH2TTZIOZtBtg_vIWl3jbL --dart-define=UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED=true --dart-define=UNIRIDE_RIDE_STATE_SNAPSHOT_FALLBACK_ENABLED=true



FOR RLS, DO NOT STORE SUBSCRIPTION STATUS AND RATE LIMIT(IF ANY) ON THE SAME TABLE WHERE USERS CAN READ AND WRITE THEIR OWN DATA
ADD RATE LIMIT TO BACKEND

WHEN SHARED_ROUTE_BUSY THROWS EXCESSIVELY
 

-----------------------------------------------------------------.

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


---------------------------------------------------------------.


Great. Now, without making any edits, very strictly audit the implementation against the final desired outcome. Audit it for end-to-end functionality, best practice compliance, and production readiness for thousands of concurrent users.

Great. Now let's build the user side Pay Ride UI. 
I've attached an image of exactly how the UI should look.
Build just the UI in a scalable and efficient manner, so it is easy to implement actual logics into the screen, later on.
Write simple, easy to understand, scalable, and production ready codes that follow best practices.

Now we'll be moving to implementing the UI for the Pay Ride system. 
But first of all, should we move the Pay Ride screen to a separate folder, that will later carry other frontend and backend related files for the Pay Ride implementation, or how should it be like?
--------------------------------------------------------------.
                      Pay ride flow
                    

Medium/High: Firestore wallet balance documents can become hot documents under heavy concurrent payments.
The transaction is correct for atomicity, but every payment to a driver reads/writes the same wallets/{driverId} doc. Thousands of concurrent users distributed across many drivers should be fine; many students paying the same driver at once can hit Firestore transaction contention/retry limits.
Reference: walletStore.js (line 795)

Medium: student payment service error handling is uneven.
fetchDriverProfile maps socket/format/http failures to user-safe exceptions, but isWalletPinSet, setupWalletPin, and payDriver rely mostly on generic catch handling in the widget. Production diagnostics and user recovery would be better with consistent typed failures and retry states.
Reference: student_qr_payment_service.dart (line 200)

Medium: analyzer/full backend certification is incomplete.
The focused backend tests passed, backend syntax checks passed, focused Flutter tests passed, and full Flutter tests passed. However, flutter analyze repeatedly timed out, and the full backend suite was interrupted by your audit request. I would not mark the implementation fully certified until those complete.








                    WALLET DEPOSIT RELATED STUFF


No wallet pending-deposit query helper yet in walletStore.
No pending deposit cleanup policy implemented.
No wallet-specific alerting/monitoring hooks yet.
No alerts for repeated webhook failures.
No alerts for many review_required deposits.
No alerts for pending deposits aging too long.
No alert destination/config documented or wired.

No wallet optional-work queue yet.Push notifications, emails, analytics, and admin dashboard updates are not queued for wallet events.

Verification endpoints are fairly lightweight already, but reconciliation is needed to recover from provider/API/webhook failures.

------------------------------------------------------------------.
1. API CPU / Memory
In Render:

Render Dashboard -> uniride-api-staging -> Metrics
Render Dashboard -> uniride-worker-staging -> Metrics
Check during the exact soak window:

CPU: ideally below 60-70%, no long flatline at 100%
Memory: stable, not climbing toward 500MB
Restarts: none during test
Render’s Metrics page shows CPU and memory for services.

2. DB CPU / Connections
In Supabase:

Supabase Dashboard -> Reports / Database metrics
Check:

DB CPU below 60-70%
Connections below pool/direct connection limit
No spikes matching soak failures
Also run:

show max_connections;

select
  state,
  count(*)
from pg_stat_activity
group by state
order by count(*) desc;
3. Statement Timeouts
In Supabase Logs Explorer, query postgres_logs:

select
  datetime(postgres_logs.timestamp) as timestamp,
  event_message,
  parsed.sql_state_code,
  parsed.user_name,
  parsed.query
from postgres_logs
cross join unnest(metadata) as metadata
cross join unnest(metadata.parsed) as parsed
where postgres_logs.timestamp > timestamp_sub(current_timestamp(), interval 1 hour)
  and (
    parsed.sql_state_code = "57014"
    or regexp_contains(lower(event_message), "statement timeout")
  )
order by postgres_logs.timestamp desc
limit 100;
Success means: no 57014.

4. Lock Waits
Run during or immediately after the soak:

select
  pid,
  usename,
  state,
  wait_event_type,
  wait_event,
  now() - query_start as age,
  query
from pg_stat_activity
where wait_event_type = 'Lock'
order by query_start asc;
Success means: returns no rows, or only very short-lived locks.

5. Slow Queries
Use:

Supabase Dashboard -> Database -> Query Performance
Also run:

select
  calls,
  round(mean_exec_time::numeric, 2) as mean_ms,
  round(max_exec_time::numeric, 2) as max_ms,
  round(total_exec_time::numeric, 2) as total_ms,
  left(query, 300) as query
from pg_stat_statements
where calls > 10
order by max_exec_time desc
limit 20;
Success means: no hot app query has extreme max/mean time matching your soak failures.

6. Worker / Outbox
Use your endpoint:

$h = Invoke-RestMethod https://uniride-api-staging.onrender.com/health/deep
$h.outbox | ConvertTo-Json -Depth 8
$h.workers | ConvertTo-Json -Depth 8
Success:

outbox.pendingCount = 0
outbox.readyCount = 0
outbox.processingCount returns to 0 after drain
outbox.failedCount = 0
workers.activeCount >= 1
workers.staleCount = 0
7. API Latency
The soak output already tells you this:

"gateFailures": {
  "absoluteLatency": [],
  "latencyRegression": []
}
Success means:

p95 for every operation < 10000ms
no latencyRegression entries
no AbortError / fetch failed
Definition Of Passing
You can trust the run only when all are true:

Render CPU/memory stable
DB CPU/connections healthy
no 57014 statement timeouts
no meaningful lock waits
no slow query outliers
worker backlog drains
p95/p99 within budget
no latency growth over time
no unexpected 500/503/fetch failures




                        TO-DOs AFTER UPGRADING SUPABASE AND RENDER PLANS In Sha Allah

Chat reference title: Run ride lifecycle soak test
 students / 2 drivers
then 10 students / 4 drivers
then 100 students / 10 drivers
Expected: no invariant failures
no outbox backlog
no stale workers
no unexpected 500/503/fetch failures
no statement timeouts
p95/p99 under budget
no latency regression
CPU/memory/DB/disk/connections healthy



For Render, same idea:

You do not need a different “plan” as much as larger service instances.
Upgrade:

API service: more CPU/RAM
Worker service: more CPU/RAM

$env:API_BASE_URL="https://uniride-api-staging.onrender.com"                    
$env:RUN_ID="soak_20260521_01"      
$env:SUPABASE_DB_URL="postgresql://postgres:@Musbaujr99@db.yzpqfwrjnhojxowqpyko.supabase.co:5432/postgres"                         
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:SOAK_STUDENT_COUNT="10"                
$env:SOAK_DRIVER_COUNT="4"
$env:REQUEST_TIMEOUT_MS="120000"


npm --prefix server run soak:ride-lifecycle











                FUTURE OPTIMIZATIONS WHEN NECESSARY

Stop initial driver fallback snapshot when realtime is healthy. DriverOffersRealtimeService can call an initial fallback snapshot even with healthy realtime. Keep it for cold start before subscription health is known, but skip when subscribed and a recent realtime delivery exists.



Add TTL/versioning for managed locations and ride config. Managed locations sync on init and every reconnect with no age check; ride config refreshes on init/reconnect. Use local updatedAt plus a TTL, and ideally backend ETag/version. Suggested TTLs: config 15-60 minutes, managed locations 6-24 hours.



Persist entitlement cache per user. Entitlement has only a 30s in-memory freshness window: ride_entitlement_service.dart (line 8). Persist it with expiresAt, use stale-while-revalidate on the request screen, and invalidate after ride completion or subscription changes. Server validation on create remains authoritative.



Return updated ride snapshots from mutation endpoints. /ride-status-update currently returns { ok: true } for many paths. Returning the updated snapshot lets the client update local cache immediately and avoid a follow-up recovery/status GET after complete, cancel, or requeue.








-------------------------------------------------------------------.
Yes — we can identify the most expensive queries (without optimizing yet)
Your database has pg_stat_statements enabled, so I pulled the top 15 statements by total execution time. The largest consumers are dominated by PostgREST/Edge RPC calls related to your outbox + worker runtime status polling, plus a couple ride-lookup endpoints.

Top expensive statements (by total time)
The snippets below are truncated (that’s why they look like WITH pgrst_source...), but they’re enough to identify the RPC / endpoint being called:

api.list_available_drivers_within_radius

Calls: 1,152,303
Total exec time: ~1,434,588 ms
api.claim_outbox_batch

Calls: 293,399
Total exec time: ~1,150,192 ms
Poll/query of internal.worker_runtime_status via an RPC (worker runtime status scalar)

Calls: 2,025,539
Total exec time: ~1,111,789 ms
Ride lookup / ride detail RPC (scalar returning many rows)

Calls: 1,121
Total exec time: ~709,221 ms
Outbox failure path / api.fail_outbox_event-like RPC

Calls: 1,803,864
Total exec time: ~682,818 ms
A high-volume “set_config … request.jwt.claims / request.path …” wrapper statement

Calls: 6,906,192
Total exec time: ~572,432 ms
(This is usually the PostgREST overhead wrapper; not always “your query” but it contributes.)
api.get_outbox_runtime_metrics

Calls: 118,795
Total exec time: ~556,890 ms
Worker/outbox search state related RPC (from internal ride search state)

Calls: 9,549
Total exec time: ~400,123 ms
Another api.claim_outbox_batch variant

Calls: 8,620
Total exec time: ~313,060 ms
api.list_due_ride_search_states

Calls: 54,308
Total exec time: ~274,880 ms
What this means (high-level)
Your “compute exhaustion” warning is very likely being driven by:

Very frequent driver lookup (list_available_drivers_within_radius)
Outbox processing workload (claim_outbox_batch, fail_outbox_event, outbox metrics)
High-frequency worker runtime status polling (internal.worker_runtime_status access)
Next step (still no optimization)
If you want, I can run one more read-only query to break these down further by:

avg time per call
most expensive by mean
which exact tables/joins are hit most (via shared_blks_* and statement text mapping)*_
Just tell me whether you care more about reducing total DB time or reducing p95/latency.



--------------------------------------------------------------------.

Medium-High: Profile-load failures have a disabled “Try again”.
In uniride_shell.dart (line 53), profile errors render _ClaimSyncError with retryLabel: 'Try again' but onRetry: null. That creates a dead-end except sign-out/restart. Production flow should resubscribe or rebuild the profile stream on retry.

Medium: Offline/cache-uncertain auth can hang forever.
auth_service.dart (line 104) treats every cached snapshot as loading. That is secure against stale onboarding decisions, but if Firestore cannot reach the server, the user may see indefinite loading. Firestore metadata is explicitly intended to distinguish local/cache state from server state. (firebase.google.com) Best practice is a timeout/offline state with retry/sign-out, not an endless spinner.

Medium: Global auth sign-out cleanup is not centralized.
Settings logout resets AppController after sign-out in settings_screen.dart (line 241), but if auth becomes null from token revocation, account deletion elsewhere, or provider state changes, uniride_shell.dart (line 35) only clears ride recovery state. Local profile/userType can remain in storage. It is not used for routing now, which is good, but it is still stale identity data.

Medium: Most backend API routes do not check revoked/disabled users.
The server verifies ID tokens in authMiddleware.js (line 26), but most routes use requireVerifiedToken, not requireRevocationCheckedToken; only account deletion uses revocation checking in server.js (line 280). Firebase documents that normal verifyIdToken() does not check revocation. (firebase.google.com) For production, decide which sensitive routes need revocation checks or session invalidation guarantees.

Medium: Email/password users can submit an unverified phone number.
profileInput.js (line 30) trusts authToken.phone_number when present, otherwise accepts the submitted phone. Email/password signup in email_password_auth_screen.dart (line 175) does not require email verification or phone verification before profile completion. If phone is operationally trusted for rides, this is not production-grade.

Low-Medium: Auth token attachment silently degrades to unauthenticated requests.
Services like ride_service.dart (line 135) and account_service.dart (line 49) swallow token-fetch failures and continue. The backend rejects these, but the app loses the ability to distinguish “auth expired” from network/API failure cleanly.
------------------------------------------------------------------------------.
                  WITHDRAWAL IMPLEMENTATION FIXEFindings
Critical: admin withdrawal endpoints are public.
server/server.js (line 37) marks /admin/withdrawals and /admin/withdrawals/* as public routes, and server/server.js (line 270) wires retry/mark-review behind only public rate limiters. In production, anyone who can reach the API can list withdrawals and trigger retry/review actions. This is not production-ready.

Critical: dispatch failure locks driver funds and still returns success.
server/walletController.js (line 1347) catches Flutterwave dispatch failure, marks the withdrawal review_required, then server/walletController.js (line 1360) returns 201 success with the stale processing withdrawal. The funds remain in pendingWithdrawalBalance, and the reconciler only scans processing rows server/services/walletWithdrawalReconciler.js (line 124), so this can strand real driver money until manual admin action.

High: production defaults point transfer traffic at Flutterwave sandbox.
server/flutterwaveClient.js (line 96) defaults transferApiBaseUrl to https://developersandbox-api.flutterwave.com. If production forgets FLW_TRANSFER_API_BASE_URL, withdrawals will not go to live payouts even if other credentials are live. This needs an environment-mode guard or fail-fast behavior.

High: transfer finalization can trust webhook payload without provider verification.
The webhook handler retrieves provider status only if a transfer id is present server/walletController.js (line 1721). If a signed webhook has a withdrawal reference but no transfer id, it finalizes using webhook fields alone server/walletController.js (line 1739). Flutterwave’s docs emphasize verifying webhook data and checking amount/currency/reference before giving value; payout docs also describe initiate + verify as the transfer flow.

High: encrypted bank account numbers are readable by clients.
Firestore allows drivers to read their own driver_bank_accounts documents firestore.rules (line 158), but those documents include encryptedAccountNumber server/walletStore.js (line 835). Ciphertext is not plaintext, but exposing encrypted secrets to clients is avoidable risk and weakens the blast-radius boundary.

Medium: review-required withdrawals are shown to drivers as “Processing”.
review_required falls through to Processing lib/services/wallet_read_model_service.dart (line 129), and wallet banner copy is based only on pending balance lib/features/wallet/rider_wallet_screen.dart (line 611). A real driver with a stuck withdrawal receives no accurate “needs review” state.

Medium: failed withdrawals keep consuming the daily limit.
Daily limit is incremented during lock server/walletStore.js (line 1155), but finalizeWithdrawal does not decrement it on provider failure/reversal server/walletStore.js (line 1346). This can block a driver from retrying after a provider-side failure.

Medium: full Flutter analyzer did not complete.
Targeted Node tests pass, and one Flutter wallet test passed, but flutter analyze --no-pub timed out. I would not call the Flutter side production-ready until analyzer completion is confirmed.

Docs Check
The direct transfer payload shape largely matches Flutterwave’s current bank-transfer docs: access token, /direct-transfers, X-Trace-Id, X-Idempotency-Key, callback_url, reference, and payment_instruction are aligned. Official references used:
https://developer.flutterwave.com/docs/bank-transfer
https://developer.flutterwave.com/docs/making-a-transfer
https://developer.flutterwave.com/docs/webhooks
https://developer.flutterwave.com/v3.0.0/docs/bank-account-verification-1

-