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
$env:MOBILE_AUDIT_STAGE_B_HEALTHY_RIDES="20"
$env:MOBILE_AUDIT_STAGE_B_BATCH_FULL_ATTEMPTS="10"
$env:MOBILE_AUDIT_STAGE_B_MATCHING_FAILED_RIDES="5"
$env:MOBILE_AUDIT_STAGE_B_DRIVER_ASSIGNMENT_FAILED_RIDES="5"
$env:MOBILE_AUDIT_STAGE_B_RECOVERY_RIDES="0"

$env:MOBILE_AUDIT_STAGE_HEALTHY_CONCURRENCY="5"
$env:MOBILE_AUDIT_STAGE_BATCH_FULL_CONCURRENCY="5"
$env:MOBILE_AUDIT_STAGE_MATCHING_FAILED_CONCURRENCY="5"
$env:MOBILE_AUDIT_STAGE_DRIVER_ASSIGNMENT_FAILED_CONCURRENCY="2"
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

-------------------------------------------------------------------------------.
The worker needs three kinds of changes: throughput, correctness under concurrency, and observability.
1. Make the worker horizontally scalable
Run more than one replica.
Keep work partitioned with row-level claiming, typically FOR UPDATE SKIP LOCKED or equivalent.
Ensure every handler is idempotent so two workers never double-apply the same event.
2. Fix claim/ownership handling
Your log shows:
not_claimed_by_worker
That means a worker tried to mark an outbox event as failed/completed even though it no longer owned that event. The worker should:
re-check claim ownership before updating status
treat “lost claim” as a benign race, not a fatal worker error
avoid throwing a hard failure when another worker or a timeout already moved the event
This is the biggest correctness issue I see.
3. Shorten the reconcile loop for scheduled work
A 60s reconcile interval is too slow for scheduled ride windows if you want timely dispatch and reminders.
Reduce it to something like 5s-10s for scheduled lifecycle checks.
Keep batch sizes moderate at first, then tune upward based on metrics.
If the worker is doing both urgent dispatch and generic backlog processing, split those concerns into separate loops or queues.
4. Add backpressure and retry discipline
Use bounded retries with exponential backoff for transient failures.
Don’t let a single bad event stop the whole loop.
Differentiate:transient DB/network errors
lost-claim races
permanent event/data errors

5. Track the right metrics
Add these at minimum:
outbox backlog count
oldest unprocessed event age
dispatch lag for scheduled rides
grace-expiry lag
notification backlog / send latency
worker claim conflicts
failed vs retried events
6. Stop worker-related operations from becoming synchronous bottlenecks
Anything that can be done asynchronously should not block the request path:
dispatching
reminders
expiry transitions
notification sends
reconciliation sweeps
7. Separate worker roles if needed
If one worker does too many things, split it into logical processors:
scheduled dispatch worker
notification worker
outbox processor
reconciliation worker
That makes tuning and scaling much easier.
What I would do first
Fix the not_claimed_by_worker path so it does not crash the worker on a stale claim.
Lower reconcile latency from 60s to 5-10s.
Add more replicas and keep SKIP LOCKED-style claiming.
Add backlog/lag metrics and watch them during load.
Only then raise batch sizes.
If you want, I can next turn this into a concrete worker hardening checklist for your codebase, including the exact failure handling changes I’d make in the loop.
------------------------------------------------------------------------------.
                             ORDER OF IMPLEMENTATION
Done: Fix claim-loss semantics first.
Treat not_claimed_by_worker and lease-expiry cases as benign ownership loss, not worker errors.
Make completeEvent/failEvent return typed outcomes like ok | lost_claim | terminal_conflict.

Add observability before horizontal scale.
Ship backlog, oldest age, claim-conflict count, reconcile lag, and per-handler failure/retry metrics first.
Without this, adding replicas just increases uncertainty.

Split urgent scheduled reconciliation from generic backlog reconciliation.
Do not just “reduce reconcile to 5s-10s” globally unless needed.
Better: run scheduled dispatch/lifecycle/grace checks on a faster cadence, keep search/wallet/notification cleanup on a slower cadence.

----------------------
Then scale horizontally.
Your store layer already assumes row-level claim RPCs, so this is feasible ([server/storage/supabaseStores.js (line 1674)](/C:/Users/HP/flutter_projects/uniride/server/storage/supabaseStores.js:1674)).
But only after claim-loss handling is safe.

Tighten handler idempotency where side effects are still best-effort.
This matters especially for FCM/realtime fan-out handlers.

Keep request-path work minimal.
This is already the intended architecture, but you should verify remaining inline side effects in API handlers and legacy paths rather than treating this as a new worker-only task ([server/server.js (line 111)](/C:/Users/HP/flutter_projects/uniride/server/server.js:111), [server/rideController.js (line 504)](/C:/Users/HP/flutter_projects/uniride/server/rideController.js:504)).

Two gaps in your list:
Add lease tuning explicitly: processingLeaseMs must be long enough for worst-case handler latency, or you will manufacture claim-loss races under load.
Separate worker classes if needed: scheduled-time-sensitive work and backlog/notification work should probably not contend in one identical pool.
So: good list, but not yet the most efficient one. The efficient sequence is claim correctness -> metrics -> faster scheduled loop split -> scale out -> tune retries/backoff.