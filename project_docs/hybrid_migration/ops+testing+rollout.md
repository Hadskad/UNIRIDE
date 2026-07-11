# Phase 7: Ops, Testing, And Rollout

This document finalizes phase 7 of [hybrid_migration.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/hybrid_migration.md): the end-to-end operations, testing, and rollout plan required to ship UniRide's hybrid realtime plus polling-fallback architecture safely.

It is intentionally aligned to the current repo implementation:

- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js) currently exposes only one web-service health endpoint and still boots background notification behavior inside the API process.
- [server/logger.js](/C:/Users/HP/flutter_projects/uniride/server/logger.js) currently uses a minimal `pino` logger with only `LOG_LEVEL`, so there is no structured rollout or worker telemetry yet.
- [server/package.json](/C:/Users/HP/flutter_projects/uniride/server/package.json) currently has only `start` and `test` scripts, so there is no worker runtime script or deployment split yet.
- [server/test/](/C:/Users/HP/flutter_projects/uniride/server/test) already contains useful Node test coverage for rides, drivers, billing, storage mode, and current notification semantics, but it does not yet cover the hybrid worker, RLS, or rollout invariants.
- [pubspec.yaml](/C:/Users/HP/flutter_projects/uniride/pubspec.yaml) currently has Flutter test support but no integration-test setup, no Supabase dependency yet, and no crash or rollout-control tooling.
- [test/](/C:/Users/HP/flutter_projects/uniride/test) currently contains only lightweight unit tests plus the default widget test; there is no `integration_test/` suite yet.
- [student-web/package.json](/C:/Users/HP/flutter_projects/uniride/student-web/package.json) currently has `lint`, `typecheck`, and `build`, but no test suite.
- [TESTING.md](/C:/Users/HP/flutter_projects/uniride/TESTING.md) already provides a good manual bad-case checklist, but it predates the hybrid migration and does not cover worker, realtime, auth-bridge, or phased rollout validation.
- The repo now has split Render Blueprints in [render.staging.yaml](/C:/Users/HP/flutter_projects/uniride/render.staging.yaml) and [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml), a repo-managed Supabase workspace under [supabase/](/C:/Users/HP/flutter_projects/uniride/supabase), and CI workflows under [.github/workflows/](/C:/Users/HP/flutter_projects/uniride/.github/workflows), so deployment and schema promotion can be source-controlled.

## Goal

Phase 7 makes the hybrid migration operationally safe.

At the end of phase 7:

- staging and production environments are explicit and isolated
- Render API and Render worker are deployed as separate managed services
- Supabase schema changes are versioned, tested, and promoted through environments
- Firebase is set up for staged release management, client kill switches, and release diagnostics
- CI gates block unsafe changes before deployment
- rollout happens gradually behind feature flags and checklists
- rollback is explicit, tested, and fast

## Official Guardrails

This phase follows these external platform constraints and recommendations:

- Render health checks are for web services and should verify operation-critical readiness such as database connectivity.
- Render background workers are separate long-running services and do not receive incoming HTTP traffic.
- Render Blueprints are the correct way to keep multi-service infrastructure in source control.
- Supabase recommends managing schema changes with migrations through the Supabase CLI and versioning them in the repo.
- Supabase supports database testing through the CLI and SQL tests, including pgTAP.
- Flutter recommends using a testing pyramid of unit, widget, and integration tests.
- Flutter integration tests use the `integration_test` package and can be run on Firebase Test Lab for device coverage.
- Firebase recommends using a separate Firebase project for each environment in your workflow.
- Firebase App Distribution is the correct pre-release distribution path for trusted testers.
- Firebase Remote Config can change app behavior without shipping a new binary, but it must not store secrets.
- Firebase Crashlytics should be validated by sending a test crash before relying on it for rollout monitoring.

Official references:

- Render health checks: https://render.com/docs/health-checks
- Render background workers: https://render.com/docs/background-workers
- Render Blueprints: https://render.com/docs/infrastructure-as-code
- Render Blueprint spec: https://render.com/docs/blueprint-spec
- Render service metrics: https://render.com/docs/service-metrics
- Render metrics streams: https://render.com/docs/metrics-streams
- Supabase local development and migrations: https://supabase.com/docs/guides/cli/local-development
- Supabase database migrations: https://supabase.com/docs/guides/deployment/database-migrations
- Supabase database testing: https://supabase.com/docs/guides/database/testing
- Supabase pgTAP: https://supabase.com/docs/guides/database/extensions/pgtap
- Flutter testing overview: https://docs.flutter.dev/testing/overview
- Flutter integration testing: https://docs.flutter.dev/cookbook/testing/integration/introduction
- Flutter integration-test guide: https://docs.flutter.dev/testing/integration-tests
- Firebase general environment best practices: https://firebase.google.com/docs/projects/dev-workflows/general-best-practices
- Firebase App Distribution: https://firebase.google.com/docs/app-distribution
- Firebase App Distribution CLI for Android: https://firebase.google.com/docs/app-distribution/android/distribute-cli
- Firebase Remote Config for Flutter: https://firebase.google.com/docs/remote-config/flutter/get-started
- Firebase Crashlytics for Flutter: https://firebase.google.com/docs/crashlytics/flutter/get-started
- Firebase Test Lab: https://firebase.google.com/docs/test-lab
- Firebase Test Lab Android CLI: https://firebase.google.com/docs/test-lab/android/command-line

## Current Ops Baseline

### What already exists

- The API already exposes `GET /health` in [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js).
- The backend already uses structured JSON logging through `pino`, even though the fields are still minimal.
- Server-side automated tests already exist under [server/test/](/C:/Users/HP/flutter_projects/uniride/server/test).
- Manual QA guidance already exists in [TESTING.md](/C:/Users/HP/flutter_projects/uniride/TESTING.md).
- Firebase project wiring already exists for mobile through [firebase.json](/C:/Users/HP/flutter_projects/uniride/firebase.json) and generated app config.
- The student web app already validates required environment variables in [student-web/lib/env.ts](/C:/Users/HP/flutter_projects/uniride/student-web/lib/env.ts).
- Split Render Blueprints already exist in [render.staging.yaml](/C:/Users/HP/flutter_projects/uniride/render.staging.yaml) and [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml).
- The repo now has a Supabase CLI workspace under [supabase/](/C:/Users/HP/flutter_projects/uniride/supabase) and a Supabase CI workflow in [.github/workflows/supabase-ci.yml](/C:/Users/HP/flutter_projects/uniride/.github/workflows/supabase-ci.yml).
- Firebase project aliases now exist for both staging and production in [.firebaserc](/C:/Users/HP/flutter_projects/uniride/.firebaserc).

### What is missing

- No dedicated worker service script exists yet.
- No integration-test suite exists for the Flutter app.
- No automated student-web tests exist.
- No explicit release flags or kill switches exist.
- No Crashlytics, Remote Config, or App Distribution rollout workflow exists.
- No worker heartbeat, queue-lag dashboard, or realtime rollout dashboard exists.

## Locked Phase 7 Decisions

These decisions are locked for phase 7:

- UniRide will operate with separate `staging` and `production` environments for Render, Supabase, and Firebase.
- Infrastructure must be source-controlled through [render.staging.yaml](/C:/Users/HP/flutter_projects/uniride/render.staging.yaml), [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml), and a repo-managed Supabase CLI workspace.
- Database migrations will be applied by one controlled deployment actor only. Do not let both API and worker deploys run migrations independently.
- Hybrid rollout will be guarded by both backend feature flags and client-side rollout flags.
- Backend and worker kill switches are environment variables.
- Mobile rollout flags are served by Firebase Remote Config, not hardcoded release-only toggles.
- Pre-release mobile builds will be distributed through Firebase App Distribution.
- Crashlytics must be in place before broad external rollout of the hybrid client behavior.
- Staging must reach parity and pass release gates before production rollout starts.
- Production rollout will be progressive, not big-bang.

## Target Operating Model

### Environments

Phase 7 should standardize three environments:

- `local`
  - developer machines
  - local Flutter builds
  - local Node tests
  - local Supabase CLI stack when database work is needed
- `staging`
  - full pre-production environment
  - separate Render API service
  - separate Render worker service
  - separate Supabase project
  - separate Firebase project
  - App Distribution tester builds
- `production`
  - live user environment
  - separate Render API service
  - separate Render worker service
  - separate Supabase project
  - separate Firebase project

Do not reuse the production Firebase or Supabase project as the staging environment. That creates push, claims, analytics, and rollout contamination.

### Runtime services

The target runtime after phases 2 through 6 should be:

- Render web service for the API
- Render background worker for outbox processing
- optional student-web deployment surface, if you continue hosting it separately
- Supabase for database, Realtime, and migrations
- Firebase for Auth, FCM, App Distribution, Remote Config, and Crashlytics

### Release channels

Use these channels:

- `dev`: local developer builds and local services
- `staging`: internal QA and invited testers only
- `production`: gradual release to real users

## What Phase 7 Must Add

### Source-controlled infrastructure

Add:

- `render.staging.yaml`
- `render.production.yaml`
- `supabase/config.toml`
- `supabase/migrations/`
- `supabase/tests/database/`
- `.github/workflows/`

### Deployment scripts and runbooks

Add:

- documented environment matrix
- documented rollout checklist
- documented rollback checklist
- documented migration apply procedure
- documented incident response notes for worker lag, Realtime failure, and client fallback spikes

### Runtime observability

Add:

- API readiness checks
- worker heartbeat or equivalent health signal
- rollout and fallback structured logs
- queue-lag visibility
- crash visibility for mobile
- release-distribution visibility for staging

## Feature Flag Strategy

Phase 7 should standardize flags before production rollout starts.

### Backend and worker flags

Recommended environment flags:

- `HYBRID_OUTBOX_WRITE_ENABLED`
- `HYBRID_WORKER_PROCESSING_ENABLED`
- `HYBRID_LEGACY_SIDE_EFFECTS_ENABLED`
- `HYBRID_WORKER_FCM_ENABLED`
- `HYBRID_WORKER_RIDE_REQUESTS_ENABLED`
- `HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED`
- `HYBRID_BROADCAST_PUBLISH_ENABLED`
- `HYBRID_DRIVER_OFFERS_REALTIME_SERVER_ENABLED`
- `HYBRID_RIDE_STATE_REALTIME_SERVER_ENABLED`
- `HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE`
- `HYBRID_RIDE_PROGRESS_SOURCE`

Expected values should be simple booleans or tight enums, for example:

- `legacy`
- `hybrid`

Do not use free-form strings for rollout-critical flags.

Recommended backend posture for worker-primary cutover:

- keep `HYBRID_OUTBOX_WRITE_ENABLED=true`
- keep `HYBRID_WORKER_PROCESSING_ENABLED=true`
- keep `HYBRID_WORKER_FCM_ENABLED=true`
- keep `HYBRID_WORKER_RIDE_REQUESTS_ENABLED=true`
- keep `HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED=true`
- keep `HYBRID_LEGACY_SIDE_EFFECTS_ENABLED=false` except during explicit rollback
- keep `HYBRID_BROADCAST_PUBLISH_ENABLED=false` until the Realtime stages are ready
- keep `HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE=legacy` and `HYBRID_RIDE_PROGRESS_SOURCE=legacy` until client cutover

### Mobile rollout flags

Use Firebase Remote Config for client behavior flags once the client-side hybrid code exists.

Recommended Remote Config keys:

- `realtime_global_kill_switch`
- `driver_offers_realtime_enabled`
- `ride_state_realtime_enabled`
- `force_driver_offers_polling_fallback`
- `force_ride_snapshot_recovery`

Rules:

- set safe in-app defaults
- never store secrets
- keep production kill switches independently controllable from backend env flags

## Testing Strategy

Phase 7 should formalize testing at five layers.

### 1. Database and migration tests

Required:

- migration apply tests against local Supabase
- pgTAP tests for:
  - schema objects
  - constraints
  - indexes
  - RPC contracts
  - Realtime authorization policies

This is especially important because phases 2, 3, and 5 introduce RPC boundaries, internal schemas, and `realtime.messages` policies.

### 2. Backend tests

Required:

- existing `node --test` suite remains green
- worker loop tests
- outbox idempotency tests
- handler parity tests
- auth and role middleware tests
- API regression tests for unchanged response contracts

### 3. Flutter tests

Required:

- unit tests for event reducers, policies, and fallback decisions
- widget tests for critical waiting, matched, and active-ride transitions
- integration tests using `integration_test` for:
  - student waiting to matched
  - rider offer receipt and acceptance
  - resume recovery
  - notification-triggered recovery
  - forced disconnect fallback

### 4. Student-web checks

Required:

- `lint`
- `typecheck`
- `build`
- add focused tests for auth gating and admin-session behavior once the claim model changes land

### 5. Manual and load qualification

Required:

- update [TESTING.md](/C:/Users/HP/flutter_projects/uniride/TESTING.md) or add a hybrid-specific manual checklist before rollout starts
- execute scripted load tests against staging
- execute fault-injection scenarios:
  - worker down
  - worker lag
  - Realtime disconnect
  - stale Firebase token
  - duplicate event replay
  - missed FCM wake-up

## Phase Breakdown

The implementation should be done in phases, in order.

## Phase 1: Create Environment Boundaries And Infra-As-Code

### Goal

Make environments explicit and reproducible before rollout work starts.

### Deliverables

- add `render.yaml` to define:
  - API web service
  - worker background worker
  - any shared environment groups you decide to manage in Blueprint
- add a `supabase/` workspace to this repo with CLI-managed config and migrations
- define the environment matrix for:
  - local
  - staging
  - production
- decide branch mapping:
  - recommended:
    - feature branches -> CI only
    - `develop` -> staging
    - `main` -> production

### Repo-specific impact

Expected files:

- `render.yaml`
- `supabase/config.toml`
- `project_docs/hybrid_migration/ops+testing+rollout.md`
- optional environment matrix doc under `project_docs/`

### Test before moving on

- `render.yaml` validates cleanly
- staging API and worker can be created from the Blueprint
- Supabase CLI workspace initializes successfully
- no production service settings remain implicit-only in the Render dashboard

### What you need to do on your end

- create a separate staging Render setup
- create a separate staging Supabase project
- create a separate staging Firebase project
- decide and document which Git branches map to staging and production
- choose the Render region that will remain consistent across API and worker

## Phase 2: Source-Control Supabase Schema Promotion

### Goal

Stop treating the live Supabase project as the migration source of truth.

### Deliverables

- initialize Supabase CLI in the repo
- link the current remote project
- capture the existing remote schema baseline into migrations
- adopt migration flow for all future schema, RPC, policy, and index changes
- add database tests under `supabase/tests/database/`

Recommended sequence:

1. `supabase link`
2. `supabase db pull`
3. review baseline migration
4. `supabase db reset` locally
5. add new forward migrations only after the baseline is committed

### Repo-specific impact

Expected files:

- `supabase/migrations/<timestamp>_remote_schema.sql`
- later hybrid migrations
- `supabase/tests/database/*.sql`

### Test before moving on

- a clean local reset reproduces the expected schema
- pgTAP tests pass locally
- staging can accept the migration history cleanly
- no manual dashboard-only schema drift remains untracked

### What you need to do on your end

- link the repo to the correct staging and production Supabase projects
- stop making production-only dashboard schema edits outside migration capture
- keep one person or one CI job responsible for applying migrations to each environment

## Phase 3: Establish Secrets, Config, And Release Flags

### Goal

Make configuration explicit, split by environment, and safe to rotate.

### Deliverables

- produce an environment-variable inventory for:
  - API
  - worker
  - student-web
  - Flutter build-time defines
  - Firebase Remote Config
- split secrets by environment
- add startup validation for all new required worker and Supabase settings
- define rollout and kill-switch flags before enabling hybrid behavior

Current repo env surface that must be carried forward includes:

- server:
  - `SUPABASE_URL`
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `UNIRIDE_STORAGE`
  - `FLW_SECRET_KEY`
  - `FLW_SECRET_HASH`
  - `UNIRIDE_PUBLIC_API_BASE_URL`
  - `UNIRIDE_STUDENT_WEB_BASE_URL`
  - `UNIRIDE_ADMIN_API_SECRET`
  - `LOG_LEVEL`
- mobile:
  - `UNIRIDE_API_BASE_URL`
  - future Supabase public values
- student-web:
  - `NEXT_PUBLIC_API_BASE_URL`
  - Firebase public config values
  - `ADMIN_PANEL_PASSCODE`
  - `ADMIN_SESSION_SECRET`
  - `UNIRIDE_ADMIN_API_SECRET`

### Repo-specific impact

Expected files:

- `render.yaml`
- future env validation updates in:
  - [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
  - future `server/worker.js`
  - [lib/app/uniride_bootstrap.dart](/C:/Users/HP/flutter_projects/uniride/lib/app/uniride_bootstrap.dart)
  - [student-web/lib/env.ts](/C:/Users/HP/flutter_projects/uniride/student-web/lib/env.ts)

### Test before moving on

- missing required env vars fail fast at startup
- staging and production use different secrets and Firebase projects
- Remote Config defaults are safe even before the first fetch
- no secret values are hardcoded into the repo or mobile app

### What you need to do on your end

- generate and store separate secrets for staging and production
- create the Remote Config parameters in Firebase
- decide who in your team can rotate Render, Supabase, and Firebase secrets
- keep a secure copy of the environment matrix outside chat history

## Phase 4: Add Observability, Diagnostics, And Runbooks

### Goal

Make rollout behavior measurable before exposing it to real users.

### Deliverables

- extend backend structured logs with rollout-critical fields:
  - `requestId`
  - `workerId`
  - `eventId`
  - `eventType`
  - `rideId`
  - `driverId`
  - `channel`
  - `fallbackReason`
  - `flagState`
- upgrade `/health` to include an operation-critical readiness check, such as a simple Supabase connectivity probe
- define worker health through:
  - heartbeat logging
  - queue-lag monitoring
  - oldest-pending-event monitoring
- persist worker runtime status in a dedicated table so health and rollout checks do not rely only on logs:
  - `internal.worker_runtime_status`
  - `api.upsert_worker_runtime_status(...)`
  - `api.list_worker_runtime_status(...)`
  - `api.get_outbox_runtime_metrics(...)`
- add Crashlytics to Flutter
- optionally add an in-app debug diagnostics surface for current realtime and fallback health
- write runbooks for:
  - worker lag
  - Realtime authorization failure
  - snapshot fallback spike
  - migration failure
  - production rollback

### Recommended dashboards

- API:
  - 5xx rate
  - 429 rate
  - p95 latency
  - CPU and memory
  - outbound bandwidth
- worker:
  - processed events per minute
  - failure count
  - retry count
  - oldest pending age
  - queue depth
- Supabase:
  - database health
  - Realtime connections
  - Realtime messages
- mobile:
  - crash-free users
  - ANRs
  - rollout cohort stability
  - fallback activation frequency if instrumented

### Repo-specific impact

Expected files:

- [server/logger.js](/C:/Users/HP/flutter_projects/uniride/server/logger.js)
- [server/server.js](/C:/Users/HP/flutter_projects/uniride/server/server.js)
- [server/healthService.js](/C:/Users/HP/flutter_projects/uniride/server/healthService.js)
- [server/worker.js](/C:/Users/HP/flutter_projects/uniride/server/worker.js)
- [server/services/workerRuntimeReporter.js](/C:/Users/HP/flutter_projects/uniride/server/services/workerRuntimeReporter.js)
- [supabase/migrations/20260430170000_option2_worker_runtime.sql](/C:/Users/HP/flutter_projects/uniride/supabase/migrations/20260430170000_option2_worker_runtime.sql)
- [pubspec.yaml](/C:/Users/HP/flutter_projects/uniride/pubspec.yaml)
- future diagnostics UI or debug logging in realtime services

### Test before moving on

- staging `/health` fails when the API cannot reach its critical dependency
- a forced worker failure is visible in logs and dashboards
- a forced mobile test crash appears in Crashlytics
- rollout flags are visible in logs or diagnostics during requests and worker processing

### What you need to do on your end

- enable Crashlytics in both staging and production Firebase projects
- force and verify a test crash in staging
- configure Render notifications for deploy failures and health failures
- decide which dashboard or alert destination you will actually monitor during rollout
- assign who is on point during each rollout window

## Phase 5: Add CI And Release Gates

### Goal

Make unsafe code fail before deployment, not after.

### Deliverables

- add GitHub Actions workflows for:
  - server CI
  - Flutter CI
  - student-web CI
  - Supabase migration and SQL test validation
- make pull requests block on all required checks
- ensure staging and production deploys only happen after passing CI

Recommended CI jobs:

- `server-ci`
  - install `server` dependencies
  - run `node --test`
  - run syntax checks for touched server files if needed
- `flutter-ci`
  - `flutter analyze`
  - `flutter test`
  - later `flutter test integration_test` on supported runners where feasible
- `student-web-ci`
  - `npm ci`
  - `npm run lint`
  - `npm run typecheck`
  - `npm run build`
- `supabase-ci`
  - install Supabase CLI
  - `supabase db reset`
  - `supabase test db`

### Repo-specific impact

Expected files:

- `.github/workflows/server-ci.yml`
- `.github/workflows/flutter-ci.yml`
- `.github/workflows/student-web-ci.yml`
- `.github/workflows/supabase-ci.yml`

### Test before moving on

- a broken server test blocks merge
- a broken Flutter test blocks merge
- a broken student-web build blocks merge
- a broken SQL migration or pgTAP test blocks merge

### What you need to do on your end

- add the required CI secrets
- enforce branch protection on the production branch
- decide whether staging deploys are automatic or approval-gated
- make sure no one can merge around failing checks casually

## Phase 6: Build Pre-Release Distribution And Device-Test Paths

### Goal

Make staging usable by real testers before production rollout starts.

### Deliverables

- configure Firebase App Distribution for staging Android builds
- create tester groups such as:
  - internal
  - drivers
  - students
- add release notes generation or a consistent release-note checklist
- add integration-test execution on emulators or physical devices
- add Firebase Test Lab coverage for selected Android device and OS combinations once `integration_test` exists

Recommended device-matrix focus:

- one low-end Android device profile
- one mid-range Android device profile
- one recent Android device profile
- at least one flaky-network scenario in Test Lab or equivalent staging testing

### Repo-specific impact

Expected files:

- future distribution workflow files
- `integration_test/`
- release-notes templates or docs

### Test before moving on

- a staging build reaches the intended tester group
- testers can install it and receive release notes
- at least one integration-test suite runs end-to-end on a device target
- Test Lab or equivalent device-matrix run is reproducible

### What you need to do on your end

- register your staging Android app in the staging Firebase project
- create App Distribution tester groups
- decide who must approve a build before it goes from internal to wider staging
- choose the minimum Android devices you care about for rollout confidence

## Phase 7: Execute Staging Qualification

### Goal

Prove that the hybrid system works under realistic load and failure conditions before production.

### Deliverables

- run the full staging checklist:
  - migrations applied
  - worker processing enabled
  - Broadcast publishing enabled
  - mobile realtime flags enabled for staging builds
  - fallback and recovery scenarios verified
- run load tests toward the target traffic profile
- run failure drills

Minimum required staging drills:

- API restart while worker continues
- worker restart while API continues
- Realtime disabled while fallback remains functional
- Firebase token refresh and logout/login recovery
- dual driver accept race
- delayed worker processing
- dropped or delayed FCM wake-up

### Release criteria for production eligibility

Do not start production rollout until staging has:

- zero unresolved migration defects
- zero critical auth or RLS defects
- no duplicate-accept bug
- no stuck waiting-ride bug
- acceptable API latency under the target staging load profile
- acceptable worker lag under load
- acceptable mobile crash rate in staging builds

### Repo-specific impact

Expected files:

- updated [TESTING.md](/C:/Users/HP/flutter_projects/uniride/TESTING.md) or a hybrid-specific staging checklist
- load-test scripts and notes under a repo path you choose
- release signoff doc or checklist

### Test before moving on

- all staging gates pass
- all manual hybrid scenarios are signed off
- load-test evidence is captured
- rollback switches are validated in staging

### What you need to do on your end

- schedule a real staging test window
- recruit internal testers who can play both student and rider roles
- capture signoff for:
  - backend
  - mobile
  - admin/student-web if affected
- decide the exact production go or no-go threshold before rollout day

## Phase 8: Progressive Production Rollout

### Goal

Enable the hybrid architecture gradually and reversibly.

### Deliverables

- production rollout order documented and followed
- feature flags promoted in controlled steps
- each step monitored before the next one

Recommended production order:

1. deploy dormant code with rollout flags off
2. apply production database migrations
3. start the worker with processing disabled
4. enable backend outbox writes
5. enable worker processing while keeping worker FCM disabled briefly to validate queue health and runtime signals
6. enable worker FCM
7. disable legacy backend side effects so the worker becomes the sole backend side-effect owner
8. enable driver-offers realtime for a small internal rider cohort
9. enable ride-state realtime for a small internal cohort
10. expand to a small real-user cohort
11. expand to wider production only after metrics remain healthy
12. remove remaining legacy paths only after the rollout has stabilized

### Cohorting guidance

If you can cohort users, do it.

Preferred order:

- internal team
- a handful of trusted riders
- a small group of real students
- wider rider base
- wider student base

If client-side cohorting is not available yet, keep production rollout windows narrow and reversible with kill switches.

### Rollback posture

Production rollback must support:

- disabling client realtime via Remote Config
- disabling server Broadcast publish via env flag
- re-enabling legacy backend side effects via env flag
- disabling worker FCM via env flag
- disabling worker processing via env flag
- falling back to legacy snapshot and polling behavior

Do not make rollback depend on a fresh app-store release.

### Test before moving on

- each rollout step has a monitoring soak window
- kill switches work from production config without redeploying the app
- worker disablement does not corrupt source-of-truth ride state
- fallback paths remain operational after realtime is disabled

### What you need to do on your end

- be available during rollout windows or assign an explicit owner
- change one flag at a time and observe
- record exact enablement timestamps
- stop the rollout immediately if:
  - worker lag grows unbounded
  - fallback polling spikes unexpectedly
  - acceptance or cancellation events stop propagating
  - crash rate or ANRs regress materially

## Phase 9: Post-Rollout Stabilization And Cleanup

### Goal

Close the rollout loop and remove temporary scaffolding only after confidence is earned.

### Deliverables

- review production metrics after rollout
- review fallback activation rates
- review worker retry and queue-lag trends
- review Crashlytics and support reports
- retire temporary rollout flags only after stability is proven
- remove obsolete legacy paths only after rollback dependence ends

### Repo-specific impact

Expected files:

- updated hybrid docs
- cleanup follow-up issues
- removal PRs for no-longer-needed shadow paths

### Test before moving on

- production remains stable through the agreed observation window
- no hidden reliance on temporary legacy paths remains
- cleanup does not remove the last safe rollback lever too early

### What you need to do on your end

- define the stabilization window explicitly
- decide when a flag can be considered permanent
- keep at least one fast rollback path until you are fully confident in production behavior

## What You Need To Do On Your End

These are the concrete owner actions this phase requires from you, outside pure coding work.

### Environment setup

- create separate staging projects for Firebase and Supabase
- create separate staging Render services for API and worker
- decide branch-to-environment mapping
- decide the final service names and regions

### Secrets and access

- create and store staging and production secrets separately
- provision CI credentials for Render, Supabase, Firebase, and distribution flows
- restrict who can rotate secrets and approve production deploys

### Firebase operations

- register staging and production apps properly
- enable App Distribution
- create tester groups
- enable Crashlytics
- create Remote Config rollout and kill-switch parameters

### Staging and release management

- recruit testers
- schedule staging validation windows
- define production go or no-go criteria before release day
- approve progressive rollout steps

### Monitoring and incident ownership

- choose where alerts go
- decide who is on point during rollout
- keep a written rollback checklist ready during rollout

## Recommended Release Gates

Production rollout should be blocked unless all of the following are true:

- all CI checks are green
- all staging migrations are applied cleanly
- all pgTAP or database tests pass
- server and worker tests pass
- Flutter unit, widget, and integration tests pass at the agreed level
- student-web build and type checks pass
- staging manual checklist passes
- load-test report is reviewed
- Crashlytics is receiving reports correctly
- kill switches are verified in staging

## Non-Goals For Phase 7

These are out of scope here:

- redesigning the hybrid architecture itself
- replacing Render, Firebase, or Supabase with different vendors
- promising a specific production concurrency target without load-test evidence
- removing all legacy polling paths before staged rollout proves the hybrid path

## Implementation Summary

Phase 7 is complete when all of these are true:

- environments are isolated and reproducible
- Render API and worker are source-controlled and deployable independently
- Supabase migrations and tests are source-controlled
- CI gates protect the repo
- App Distribution, Crashlytics, and Remote Config support safe mobile rollout
- observability covers API, worker, database, Realtime, and mobile stability
- staging qualification is repeatable
- production rollout is progressive and reversible

This is the implementation-ready phase 7 plan for UniRide operations, testing, and rollout.
