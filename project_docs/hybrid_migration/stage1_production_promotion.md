# Stage 1 Production Promotion

This document records what UniRide must do if it is ready to move from staging to production **at Stage 1 scope only**.

It is intentionally limited to:

- environment separation
- source-controlled infrastructure
- migration and schema promotion hygiene
- CI and validation
- rollout flags and kill switches

It does **not** cover later-stage cutover work such as:

- worker business processing
- Supabase Realtime client rollout
- Firebase claim migration
- channel authorization rollout
- mobile Realtime behavior

## Purpose

Stage 1 production promotion is an **ops promotion exercise**, not a feature rollout.

The goal is to make production:

- isolated from staging
- reproducible from the repo
- deployable through source-controlled configuration
- safe by default, with hybrid behavior still effectively off

## What Must Be True In The Repo

Before promoting to production, the repo should be the authoritative source for:

- production Render infrastructure in [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml)
- staging Render infrastructure in [render.staging.yaml](/C:/Users/HP/flutter_projects/uniride/render.staging.yaml)
- Supabase CLI workspace in [supabase/config.toml](/C:/Users/HP/flutter_projects/uniride/supabase/config.toml)
- Supabase migrations in [supabase/migrations/](/C:/Users/HP/flutter_projects/uniride/supabase/migrations)
- Supabase DB tests in [supabase/tests/database/](/C:/Users/HP/flutter_projects/uniride/supabase/tests/database)
- CI workflows in [.github/workflows/](/C:/Users/HP/flutter_projects/uniride/.github/workflows)

Branch-to-environment mapping should be explicitly decided and then followed consistently:

- `develop` -> staging
- `main` -> production

## Codebase Checklist

Before promoting to production, complete this checklist:

1. Decide the exact commit on `main` that will become the production baseline.
2. Ensure the production blueprint in [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml) still reflects the intended production service layout.
3. Ensure the Stage 1 rollout posture is conservative:
   - `HYBRID_OUTBOX_WRITE_ENABLED=false`
   - `HYBRID_WORKER_PROCESSING_ENABLED=false`
   - `HYBRID_BROADCAST_PUBLISH_ENABLED=false`
   - `HYBRID_DRIVER_OFFERS_REALTIME_SERVER_ENABLED=false`
   - `HYBRID_RIDE_STATE_REALTIME_SERVER_ENABLED=false`
4. Ensure snapshot-source flags are reviewed and intentionally set for a Stage 1 posture.
5. Ensure required env values fail fast when missing at startup.
6. Ensure all CI workflows are green on the exact production commit:
   - [server-ci.yml](/C:/Users/HP/flutter_projects/uniride/.github/workflows/server-ci.yml)
   - [flutter-ci.yml](/C:/Users/HP/flutter_projects/uniride/.github/workflows/flutter-ci.yml)
   - [student-web-ci.yml](/C:/Users/HP/flutter_projects/uniride/.github/workflows/student-web-ci.yml)
   - [supabase-ci.yml](/C:/Users/HP/flutter_projects/uniride/.github/workflows/supabase-ci.yml)

Recommended local verification before promotion:

- `supabase db reset --local`
- `supabase test db --local`
- server test suite
- Flutter analyze and test
- student-web lint, typecheck, and build

## Render Checklist

At Stage 1, production Render should exist as separate managed infrastructure from staging.

Create or verify these production services from [render.production.yaml](/C:/Users/HP/flutter_projects/uniride/render.production.yaml):

- `uniride-api-production`
- `uniride-worker-production`
- `uniride-student-web-production`

Required Render actions:

1. Confirm the production branch mapping points at `main`.
2. Confirm the region to use for all production services.
3. Keep `autoDeployTrigger: off` until the first production sync is validated.
4. Provide values for every `sync: false` variable during Blueprint creation or sync.
5. Confirm the API health check succeeds at `/health`.
6. Confirm the student-web health check succeeds at `/api/health`.
7. Confirm the worker can boot successfully as a managed service, even if processing remains disabled.

Production Render secrets and config that must be supplied include:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `FLW_SECRET_KEY`
- `FLW_SECRET_HASH`
- `UNIRIDE_PUBLIC_API_BASE_URL`
- `UNIRIDE_STUDENT_WEB_BASE_URL`
- `UNIRIDE_ADMIN_API_SECRET`
- student-web Firebase public config values
- student-web admin session and passcode secrets

## Supabase Checklist

At Stage 1, production Supabase is mainly about environment separation and controlled schema promotion.

Required production actions:

1. Create or verify a separate production Supabase project.
2. Do not reuse the staging project as production.
3. Apply schema changes through the repo-managed migration history, not through ad hoc dashboard edits.
4. Ensure one controlled actor is responsible for applying migrations to production.
5. Verify the local reset and test flow still passes before production promotion:
   - `supabase db reset --local`
   - `supabase test db --local`
6. Confirm production does not drift away from the schema represented in [supabase/migrations/](/C:/Users/HP/flutter_projects/uniride/supabase/migrations).

Stage 1 does **not** require enabling later hybrid behavior in production Supabase. At this stage, the important thing is that:

- production exists separately
- schema promotion is source-controlled
- tests are reproducible
- operational ownership is clear

## Firebase Checklist

At Stage 1, production Firebase is about clean environment separation, not Realtime cutover.

Required production actions:

1. Create or verify a separate production Firebase project.
2. Register the production mobile app configuration against that project.
3. Register the production student-web app configuration against that project.
4. Ensure production Firebase config values are the ones used by production builds and production Render services.
5. Keep staging and production Firebase projects fully separate.

The repo-level environment split should remain reflected in [.firebaserc](/C:/Users/HP/flutter_projects/uniride/.firebaserc).

## Go-Live Posture For Stage 1

The production environment should go live in a conservative state:

- production services exist
- production secrets are loaded
- production health checks pass
- production Supabase is separate and migration-managed
- production Firebase is separate and correctly wired
- CI is green on the production commit
- hybrid runtime behavior remains effectively off

This means production is ready as an operational environment, while later hybrid stages can still be introduced gradually.

## Current Repo-Specific Notes

The current repo already contains work from later stages. Because of that, a Stage 1-only production promotion should explicitly verify that production-facing configuration is still consistent with a safe Stage 1 posture.

In particular:

- do not assume that every current flag value in production config is still Stage 1-safe without review
- do not assume later Supabase auth or Realtime settings should be enabled just because the repo already contains them
- do not treat later-stage code presence as a reason to enable later-stage runtime behavior in production early

## Not Part Of Stage 1 Production Promotion

Do not treat these as Stage 1 requirements:

- enabling worker processing
- enabling outbox writes
- enabling Broadcast publish
- enabling driver or ride Realtime client flows
- enabling Supabase channel authorization rollout
- enabling Firebase claim-based role migration
- enabling client rollout flags for Realtime behavior

Those belong to later roadmap stages.
