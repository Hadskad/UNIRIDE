# Hybrid Migration Implementation Roadmap

This roadmap converts the planned hybrid migration work into the **actual implementation order** UniRide should follow.

It is based on:

- [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md)
- [data_model+backend_redesign.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/data_model+backend_redesign.md)
- [async_worker+event_pipeline.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/async_worker+event_pipeline.md)
- [mobile_app_changes.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/mobile_app_changes.md)
- [security+auth.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/security+auth.md)
- [fallback+recovery_rules.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/fallback+recovery_rules.md)
- [ops+testing+rollout.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/ops+testing+rollout.md)

## Purpose

This is **not** the same as the conceptual phase order in [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md).

The roadmap is ordered by:

- dependency correctness
- lowest rollout risk
- earliest possible testing
- preserving a working app while new layers are introduced

The main principle is:

- do **not** build the whole hybrid stack first and test at the end
- implement in slices
- test every slice before the next slice starts
- keep rollback and fallback available for as long as possible

## Guiding Rules

These rules should govern implementation:

- Keep the current polling app working until the backend hybrid path is proven.
- Introduce new infrastructure and schema before switching runtime behavior.
- Introduce the worker before removing request-path side effects.
- Introduce Realtime auth and policy controls before client Realtime cutover.
- Introduce mobile Realtime in shadow mode before making it user-visible.
- Cut over driver flows before student ride-state flows.
- Remove legacy paths only after the replacement is tested and observed in staging.

## High-Level Order

Implement in this order:

1. Ops foundation
2. Security and auth foundation
3. Data model and backend foundation
4. Worker foundation
5. Worker business behavior in shadow mode
6. Supabase auth and Realtime authorization
7. Mobile Realtime foundation in shadow mode
8. Driver flow cutover
9. Student and active-ride cutover
10. Staging qualification and production rollout

## Roadmap Stages

## Stage 1: Ops Foundation

### Why first

Before changing behavior, you need:

- staging
- source-controlled infra
- migration flow
- CI skeleton
- rollout flags

Without this, later testing and rollout become fragile and hard to repeat.

### Scope

Take the early parts of [ops+testing+rollout.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/ops+testing+rollout.md):

- create staging environment boundaries
- add `render.yaml`
- add `supabase/` workspace
- define env matrix
- define rollout and kill-switch flag plan
- add initial CI skeleton

### Expected result

- staging API can deploy
- staging worker can deploy as an empty shell
- Supabase migrations have a source-controlled home
- CI exists before risky logic changes begin

### Test checkpoint

Test before Stage 2:

- `render.yaml` validates
- staging services can be created
- Supabase CLI workspace initializes
- CI jobs run successfully
- env validation fails fast when required values are missing

### Related docs

- [ops+testing+rollout.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/ops+testing+rollout.md)

## Stage 2: Security And Auth Foundation

### Why second

Before exposing any Realtime path, the system needs a trustworthy auth model.

The backend currently verifies identity, but role and authorization hardening are not complete enough for hybrid rollout.

### Scope

Take the early and backend-facing parts of [security+auth.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/security+auth.md):

- lock the Firebase claim model
- add trusted profile-completion or claim-assignment path
- add normalized backend auth context
- add `requireStudent`, `requireRider`, and `requireAdmin`
- harden route authorization

Do **not** start client Realtime yet.

### Expected result

- onboarding can issue trusted claims
- backend authorization is no longer UI-assumption-based
- role separation is enforced before Realtime exists

### Test checkpoint

Test before Stage 3:

- new users get the correct claims
- existing users can be backfilled safely
- student routes reject rider tokens
- rider routes reject student tokens
- admin routes are no longer effectively public

### Related docs

- [security+auth.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/security+auth.md)

## Stage 3: Data Model And Backend Foundation

### Why third

The worker and Realtime layers need durable backend state before they can exist safely.

This stage changes the schema and RPC boundary, but should **not** change the user-visible app behavior yet.

### Scope

Implement the schema and RPC foundation from [data_model+backend_redesign.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/data_model+backend_redesign.md):

- add `internal.driver_offers`
- add `internal.ride_search_state`
- add `internal.outbox_events`
- add indexes and constraints
- add backend-only RPC/database functions
- preserve current app behavior

### Expected result

- the backend has the durable structures hybrid needs
- migrations and DB tests can validate correctness early
- the current app still behaves the same

### Test checkpoint

Test before Stage 4:

- migrations apply cleanly in staging
- local Supabase reset reproduces the schema
- pgTAP or database tests pass
- current mobile app still works with no client-side migration yet

### Related docs

- [data_model+backend_redesign.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/data_model+backend_redesign.md)

## Stage 4: Worker Foundation

### Why fourth

Before moving business behavior off the request path, you need the worker runtime itself:

- process model
- claim loop
- failure handling
- graceful shutdown

### Scope

Start with slice 1 from [async_worker+event_pipeline.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/async_worker+event_pipeline.md):

- add worker entrypoint
- add claim/process/fail loop
- add store/RPC wrappers
- add worker scripts
- do **not** cut over business behavior yet

### Expected result

- the worker exists as deployable infrastructure
- outbox processing mechanics are testable in isolation

### Test checkpoint

Test before Stage 5:

- worker boots and stops cleanly
- outbox claim semantics are correct
- retries work safely
- two workers do not double-claim the same event

### Related docs

- [async_worker+event_pipeline.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/async_worker+event_pipeline.md)

## Stage 5: Worker Business Behavior In Shadow Mode

### Why fifth

This is the first major hybrid-behavior stage, but the app should still remain polling-first and user-safe.

The correct approach is:

- backend hybrid behavior first
- client cutover later

### Scope

Implement the worker handlers gradually:

1. `ride.requested`
2. `search.expansion_due`
3. `driver.availability.refreshed`
4. ride-state side effect handlers

Keep current polling and legacy delivery paths available during comparison and shadow verification as defined in [async_worker+event_pipeline.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/async_worker+event_pipeline.md).

### Expected result

- backend can generate offers and search state durably
- worker can preserve notification behavior
- current client can keep working during backend validation

### Test checkpoint

Test after each handler slice, not only at the end:

- initial offers target the right drivers
- expansion reaches new drivers without duplicate re-notify
- driver catch-up works
- accepted, cancelled, completed side effects are preserved
- no duplicate notifications
- no duplicate pending offers

### Major checkpoint

After Stage 5, you have a very important checkpoint:

- hybrid backend exists
- current app still works
- you can test most backend correctness before touching client Realtime

### Related docs

- [async_worker+event_pipeline.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/async_worker+event_pipeline.md)

## Stage 6: Supabase Auth And Realtime Authorization
        
### Why sixth

Do not let the client subscribe to Realtime until:

- Supabase trusts the Firebase JWT correctly
- private-channel authorization rules are in place
- unauthorized joins are blocked

### Scope

Take the Supabase-facing parts of [security+auth.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/security+auth.md):

- configure Firebase third-party auth in Supabase
- expose only the required schema surface
- add `realtime.messages` authorization policies
- add helper SQL functions
- verify client publish is blocked where required

### Expected result

- the server-side Realtime plane is secured before the client uses it

### Test checkpoint

Test before Stage 7:

- valid driver can join only their own offer channel
- student cannot join driver channels
- non-participant cannot join unrelated ride channels
- participant can join only their own ride channel
- unauthorized publish attempts are rejected

### Related docs

- [security+auth.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/security+auth.md)

## Stage 7: Mobile Realtime Foundation In Shadow Mode

### Why seventh

Now that:

- backend hybrid state exists
- worker side effects exist
- auth and policies are ready

you can safely add mobile Realtime without cutting the user over immediately.

### Scope

Take the foundational slices from:

- [mobile_app_changes.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/mobile_app_changes.md)
- [fallback+recovery_rules.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/fallback+recovery_rules.md)

Implement:

- Supabase client bootstrap
- Firebase-to-Supabase auth bridge
- `DriverOffersRealtimeService`
- `RideRealtimeService`
- recovery health and recovery reason models

Do this in shadow mode first.

### Expected result

- subscriptions work
- reconnect and auth-refresh behavior is testable
- polling remains the safe user-visible path while Realtime behavior is verified

### Test checkpoint

Test before Stage 8:

- Realtime channels connect correctly
- logout tears them down cleanly
- auth refresh resubscribes cleanly
- stale or disconnected state activates fallback logic
- no visible app regression yet

### Related docs

- [mobile_app_changes.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/mobile_app_changes.md)
- [fallback+recovery_rules.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/fallback+recovery_rules.md)

## Stage 8: Driver Flow Cutover

### Why eighth

Driver offers are the best first visible cutover because:

- they are already centralized in a shared polling service
- they are less navigation-fragile than the student waiting and matched flow
- they let you validate Realtime plus fallback with lower UX blast radius

### Scope

Cut over driver offers first:

- switch `driver_home_screen.dart`
- switch `driver_requests_list.dart`
- keep the existing polling service as fallback behind the Realtime wrapper

### Expected result

- drivers become Realtime-first
- polling remains available as fallback
- home and sheet behavior stays coordinated

### Test checkpoint

Test before Stage 9:

- offers appear correctly in home and requests sheet
- Realtime-only diagnostic can be run with `--dart-define=UNIRIDE_DRIVER_OFFERS_POLLING_FALLBACK_ENABLED=false`
- subscribed driver-offer channels can stay quiet without triggering stale fallback
- degraded driver-offer channels enter `degraded_recovery_polling` and keep polling with jittered backoff until Realtime subscribes again
- reconnect attempts continue with capped jittered retry while fallback recovery polling is active
- app resume refreshes correctly
- no duplicate offer rows appear
- duplicate FCM/realtime/snapshot delivery for the same offer identity does not create duplicate visible notifications
- accepting an offer still works correctly

### Related docs

- [mobile_app_changes.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/mobile_app_changes.md)
- [fallback+recovery_rules.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/fallback+recovery_rules.md)

## Stage 9: Student And Active-Ride Cutover

### Why ninth

These flows are more sensitive because they affect:

- waiting state
- matched state
- active ride state
- recovery after notification open
- lifecycle resume and reconnect

This should happen only after driver-side Realtime is stable.

### Scope

Cut over in this order:

1. waiting and matched flow
2. active ride flow
3. notification-triggered recovery integration
4. screen-owned polling removal

### Expected result

- student and rider ride-state flows become Realtime-first
- snapshot recovery and fallback remain authoritative
- screen timers can be removed safely

### Test checkpoint

Test after each sub-slice:

- waiting to matched transition
- matched to waiting transition
- cancel and complete transitions
- active ride unassign handling
- app resume recovery
- notification tap recovery
- stale-channel snapshot repair

### Related docs

- [mobile_app_changes.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/mobile_app_changes.md)
- [fallback+recovery_rules.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/fallback+recovery_rules.md)

## Stage 10: Staging Qualification And Production Rollout

### Why last

Only after the backend and client hybrid behavior are stable should you:

- distribute builds broadly
- qualify staging under load
- roll into production
- start removing legacy paths

### Scope

Take the later parts of [ops+testing+rollout.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/ops+testing+rollout.md):

- App Distribution
- Crashlytics validation
- integration-test execution
- staging fault drills
- staged production rollout
- post-rollout cleanup

### Expected result

- rollout becomes observable and reversible
- you can widen safely instead of guessing

### Test checkpoint

Test before widening rollout:

- staging qualification passes
- kill switches work
- load-test evidence is acceptable
- production internal cohort remains healthy
- fallback paths still work when Realtime is disabled

### Related docs

- [ops+testing+rollout.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/ops+testing+rollout.md)

## Recommended Testing Checkpoints

These are the checkpoints you should treat as formal stop points.

### Checkpoint A

After:

- Stage 1
- Stage 2
- Stage 3

You can test:

- staging deploys
- migrations
- auth and claim issuance
- route authorization
- no visible app regression

### Checkpoint B

After:

- Stage 4
- Stage 5

You can test:

- worker runtime
- backend hybrid behavior
- durable offers and search state
- notification parity
- all while the current app still runs on polling

This is the most important early-risk checkpoint.

### Checkpoint C

After:

- Stage 6
- Stage 7

You can test:

- Supabase auth integration
- channel authorization
- client Realtime connectivity
- auth refresh
- fallback activation

without yet forcing the visible app onto Realtime.

### Checkpoint D

After:

- Stage 8

You can test:

- driver Realtime-first behavior
- driver fallback behavior
- driver resume and reconnect behavior

before student ride-state flows are touched.

### Checkpoint E

After:

- Stage 9

You can test:

- full end-to-end hybrid behavior
- waiting, matched, and active ride
- notification recovery
- lifecycle recovery

before broader rollout starts.

## What Not To Do

Avoid these implementation mistakes:

- Do not start with client Realtime before the backend worker and auth model are ready.
- Do not remove polling early.
- Do not expose Supabase channels before RLS and claim flow are tested.
- Do not combine driver and student cutover into one large release.
- Do not roll to production before staging fault drills are complete.
- Do not remove rollback levers before the stabilization window ends.

## Best-Practice Summary

The correct implementation posture for UniRide is:

- infra and auth first
- schema before behavior
- worker before cutover
- backend shadow mode before client cutover
- driver cutover before student cutover
- staging qualification before production rollout

That is the safest order with the earliest bug detection.

## Final Recommended Order

Use this exact order:

1. Stage 1: Ops foundation
2. Stage 2: Security and auth foundation
3. Stage 3: Data model and backend foundation
4. Stage 4: Worker foundation
5. Stage 5: Worker business behavior in shadow mode
6. Stage 6: Supabase auth and Realtime authorization
7. Stage 7: Mobile Realtime foundation in shadow mode
8. Stage 8: Driver flow cutover
9. Stage 9: Student and active-ride cutover
10. Stage 10: Staging qualification and production rollout

This is the recommended implementation roadmap for UniRide's hybrid migration.
