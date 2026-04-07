P0
Target: make the current system safe enough for a real launch on one campus.

Make Supabase the only production storage path and treat SQLite as local-dev fallback only. The current backend still defaults to SQLite in server/storage/index.js:4. Priority result: no production instance should start without UNIRIDE_STORAGE=supabase.
Add server-side idempotency and “one active ride per student” enforcement in the ride-create path at server/rideController.js:89 and server/rideController.js:140. Use the existing active-ride concept in server/rideController.js:244 as the basis for the guard.
Add the missing production indexes in Supabase. The hot queries are active-ride lookups and completed-ride counts in server/storage/supabaseStores.js:252, server/storage/supabaseStores.js:264, server/storage/supabaseStores.js:280, but the schema in server/supabase_schema.sql:40 is too basic. Add indexes for (student_id, status, updated_at desc), (driver_id, status, updated_at desc), and likely (student_id, status) for completed-count checks.
Replace the global IP-only rate limit in server/server.js:39 with route-specific limits, especially for /driver-location, /available-rides, and ride-status endpoints. Campus Wi‑Fi will otherwise create false throttling.
Add real automated backend tests. Right now the repo effectively has one lightweight widget test in test/widget_test.dart:5. Minimum test set: double-accept race, duplicate ride submit, cancellation rules, webhook verification, entitlement blocking.
Add CI. There is no repo CI scaffold in place. Minimum pipeline: backend lint/test, Flutter analyze/test, student-web build/test.
Suggested effort: 1-2 weeks.

Exit criteria:

Production runs only on Supabase.
Double-submit does not create duplicate active rides.
Double-accept yields one winner only.
CI runs on every push.

P1
Target: handle low-thousands of registered students with moderate daily activity.

Move matching work closer to the database. GET /available-rides currently loads all waiting rides and filters in app code in server/driverController.js:78 and server/driverController.js:83. That is acceptable for a pilot, not for growth. Short-term fix: query only recent waiting rides inside a bounded box in SQL/Postgres. Better fix: use Postgres geospatial indexing.


Reduce polling pressure. Current load multipliers are in lib/services/driver_location_service.dart:72, lib/screens/driver_requests_list.dart:36, lib/screens/waiting_for_driver_screen.dart:45, and student-web/components/ride/ride-status-overview.tsx:26. Start by backing off intervals when idle and stopping redundant polling when push notifications already refreshed state.

Take notification fan-out off the request path. Ride creation and status change still call notification work inline in server/rideController.js:178, server/rideController.js:373, and server/rideController.js:613. Move this to a background job or queue so API latency is not tied to FCM.

Add observability beyond basic logs in server/logger.js:1. Minimum additions: request latency histograms, error-rate dashboards, queue depth, notification success/failure rate, and DB query timing.
Add deployment safety: rolling deploys, environment validation, migrations, and backup/restore drills for Supabase.
Suggested effort: 2-4 weeks.

Exit criteria:

Offer lookup does not scan all waiting rides.
Poll traffic per active user is materially reduced.
Notifications can fail without slowing the core API.
You can see latency/error trends per endpoint.

P2
Target: support heavy peak usage and multi-campus growth.

Replace most polling with event-driven updates. For rider assignment and ride-status changes, use push + realtime subscriptions instead of 8-10 second polling loops.

Introduce a proper async architecture for high-churn workflows: job queue for matching, notifications, and billing reconciliation.

Add geospatial storage/querying properly, likely Postgres + PostGIS, for nearby-driver and nearby-ride search. The current bounding-box plus in-process filtering in server/notificationService.js:119 and server/notificationService.js:125 will hit limits first.

Split hot paths if needed: ride API, driver-location ingestion, notification worker, and admin/reporting should not all depend on one Express process in server/server.js:18.
Add load testing before claiming scale. You need synthetic tests for 1,000+ active students and 100-300 active drivers, not just functional smoke tests from TESTING.md.
Suggested effort: 4-8+ weeks depending on how far you push concurrency.

Exit criteria:

Ride-state updates are mostly event-driven.
Matching/notifications run asynchronously.
Peak traffic tests complete within target latency and error budgets.
Recommended Order

P0 first, no exceptions.
P1 before calling the system “production ready for thousands of students.”
P2 only if you expect high concurrent usage, multiple campuses, or aggressive growth.