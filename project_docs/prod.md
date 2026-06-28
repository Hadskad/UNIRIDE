                                     Shared Scheduled Ride


Database
-Fix passenger fare/payment metadata in scheduled recovery RPCs.
-Verify fare locks remain correct after cancellation and no-show.
-Revalidate capacity, unique-active-passenger, cancellation, grace, and transition constraints.
-Run concurrent booking, acceptance, cancellation, replacement-join, and no-show race tests.

Worker And Notifications

-Trigger authenticated snapshot polling when realtime delivery becomes stale.
-Increase worker batch size and reconciliation frequency from the current low-throughput production settings.


Flutter And UI/UX
-Display payableAmountNaira on the shared passenger fare card instead of the group fareNaira.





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