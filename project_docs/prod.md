                                     Shared Scheduled Ride
                                    




Plan
Build the test around the real user paths already in the repo.Use server/scripts/shared-scheduled-mobile-audit.js for correctness on the exact student phone flow and push/tap recovery path.
Use a dedicated shared-scheduled load harness for concurrency and service stability. The existing ride-lifecycle-soak.js is useful for traffic patterns and health checks, but it is not precise enough for the scheduled-state matrix you listed.

Split verification into two layers.Path correctness layer: one real phone user on the actual app, real FCM delivery, real /ride-status/{rideId} recovery, real worker transitions.
Service stability layer: many synthetic students/drivers hitting the same public API endpoints real users hit, with metrics around API latency, worker lag, outbox age, FCM attempts, and Supabase query health.

Cover the listed states with explicit scenario groups.Request creation
Batch full
Grouping
Grouping failed at T-30
Dispatch open
Driver assigned
Driver assignment failed at T-30
Driver later accepts after failure
Driver completes ride
User pays from Pay button path

Run the correctness layer first.walkthrough_happy_path
matching_failed
driver_assignment_failed
observer_cancel_before_dispatch
observer_cancel_after_dispatch
grace_missed
This proves the frontend, FCM, worker, API, and recovery path all behave correctly for a single real user before we add concurrency.

Add a dedicated shared-scheduled load harness.Students create shared scheduled rides through POST /ride-requests
Helper students fill groups on the same route/time
Driver identities post availability and accept through the same public driver endpoints
Admin/test-only phase forcing is used only for the exact time-based cutoffs that would otherwise take too long, and only in non-prod
Payment path is exercised through the same user-side pay endpoint/path the app triggers, not by writing DB rows directly

Define the load matrix.Low steady: 25 to 40 concurrent students, 6 to 10 drivers
Peak burst: 80 to 120 student requests in a 10 to 15 minute window targeting overlapping departure slots
Failure burst: concentrated rides that intentionally stay ungrouped to trigger matching_failed
Dispatch burst: many grouped rides crossing dispatch open at nearly the same time
Driver shortage burst: enough grouped rides at dispatch with too few drivers to trigger driver_assignment_failed
Recovery burst: delayed acceptance after failure for a subset
Completion + payment burst: drivers complete many rides within a short window, then users pay

Verify exact correctness invariants during load.Every created scheduled request either groups, becomes matching_failed, or is cancelled cleanly
Batch-full responses return alternatives and do not create ghost rides
Grouping failure occurs only at the intended T-30 condition
Dispatch opens at T-60, not later
Driver assignment failure occurs only at T-30 while still unaccepted
Later driver acceptance moves failed rides back onto the normal path
Completed rides recover as completed
Shared passenger fare remains passenger-scoped
One passenger cancelling does not corrupt remaining passengers’ snapshots
Pay uses the same path the app uses and reflects the correct passenger payable amount

Measure service stability explicitly.API: p50/p95/p99 latency by endpoint, 4xx/5xx rates, timeout rate
Worker: outbox backlog count, oldest ready event age, event processing latency, reconcile cycle duration
Firebase/FCM: enqueue-to-send latency, send success rate, duplicate suppression, delivery confirmation in phone-audit checkpoints
Supabase: query latency, connection pressure, slow query logs, RPC duration for scheduled lifecycle scans

Gate pass/fail with hard thresholds.No 500 spikes on core ride endpoints
No stuck ready outbox events older than 2 minutes
No scheduled rides stuck in impossible states
No duplicate notifications for one event type on one ride
No mismatch between phone UI state and /ride-status/{rideId} in correctness runs
Payment path succeeds end to end for completed rides in the sampled set

Execution order.Stage A: one-device correctness runs
Stage B: small scheduled-load dry run
Stage C: peak scheduled-load run:
$env:MOBILE_AUDIT_STAGE_B_HEALTHY_RIDES="50"
$env:MOBILE_AUDIT_STAGE_B_BATCH_FULL_ATTEMPTS="20"
$env:MOBILE_AUDIT_STAGE_B_MATCHING_FAILED_RIDES="10"
$env:MOBILE_AUDIT_STAGE_B_DRIVER_ASSIGNMENT_FAILED_RIDES="10"
$env:MOBILE_AUDIT_STAGE_B_RECOVERY_RIDES="0"

$env:MOBILE_AUDIT_STAGE_HEALTHY_CONCURRENCY="10"
$env:MOBILE_AUDIT_STAGE_BATCH_FULL_CONCURRENCY="10"
$env:MOBILE_AUDIT_STAGE_MATCHING_FAILED_CONCURRENCY="10"
$env:MOBILE_AUDIT_STAGE_DRIVER_ASSIGNMENT_FAILED_CONCURRENCY="4"
$env:MOBILE_AUDIT_STAGE_RECOVERY_CONCURRENCY="1"
$env:MOBILE_AUDIT_STAGE_WAVE_PAUSE_MS="2000"
$env:MOBILE_AUDIT_STAGE_SAMPLE_HEALTH_EACH_WAVE="true"

node server/scripts/shared-scheduled-stage-b-dry-run.js

Stage D: failure-path stress run
Stage E: recovery and payment run
Stage F: rerun one-device audit after load to catch stale-state regressions

What needs to be built or adapted
A scheduled-specific load harness, likely alongside server/scripts/ride-lifecycle-soak.js
Metrics capture for API latency, worker backlog, FCM attempts, and Supabase slow operations
A result report that maps each tested ride to expected lifecycle milestones and final outcome
Environment prerequisites
Non-production backend only
Real staging Firebase config and device push delivery
Admin secret for non-prod phase control
Seed student and driver identities for load
Supabase access for monitoring query behavior during the run









                                PRIVATE SCHEDULED RIDE
-Wire in prvate scheduled rides, which is basically a shared scheduled ride with maxed out seats.

                                PRIVATE ON-DEMAND RIDE
-Audit and polish the flow

-Diable shared on-demand ride
-Remove the notification icon at the top rigt
-Make the booking flow self explanatory by making it dumb clear
-Cut down locations
-Rename app to DigiCamp
-Remove wallet transactions section
-Determine what needs to be done to the worker and api service, for public release(900 users across all timeframes)
-Determine what needs to be done to supabase for public release
-implement reminder notifications for all lecture times. it should be hours before each lecture time.
                     
                     THEN FOR THE LAST TIME, TEST THE WALKTHROUGH HAPPY PATH, MATCHING FAILED, AND DRIVER ASSIGNMENT FAILED.




\\The Worker Is Too Small for Rush-Hour Scale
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

 $env:API_BASE_URL="https://uniride-api-staging.onrender.com"                                                       
>> $env:MOBILE_AUDIT_ADMIN_SECRET="unirideadmin@2026"
>> $env:MOBILE_OBSERVER_UID="UhU1coM6tzdB2YBlgYiM5COmdTf2"
>> $env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
>> $env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"