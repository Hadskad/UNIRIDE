# Stage 1 Ops Foundation

This document records the concrete Stage 1 foundation added to the repo.

## Scope Implemented

- `render.staging.yaml` now defines staging API, worker, and student-web services.
- `render.production.yaml` now defines production API, worker, and student-web services.
- `server/worker.js` provides a deployable idle worker shell for staging and production.
- `supabase/` now exists as the source-controlled home for CLI config, migrations, and DB tests.
- `.github/workflows/` now contains an initial CI skeleton for server, Flutter, student-web, and Supabase workspace checks.
- rollout and kill-switch flags are defined with safe disabled defaults in both Render Blueprints.

## Proposed Environment Boundaries

Recommended branch mapping, still requiring owner confirmation before the first Render sync:

- feature branches: CI only
- `develop`: staging
- `main`: production

Recommended Render naming, already used in the split Blueprint files:

- `uniride-api-staging`
- `uniride-worker-staging`
- `uniride-student-web-staging`
- `uniride-api-production`
- `uniride-worker-production`
- `uniride-student-web-production`

Both Blueprint files currently leave `autoDeployTrigger: off` for all services so deploy wiring can be confirmed before automatic deploys are enabled.

## Environment Matrix

| Surface | Local | Staging | Production |
| --- | --- | --- | --- |
| Render API | optional local Node process | dedicated web service | dedicated web service |
| Render worker | not required yet | dedicated background worker shell | dedicated background worker shell |
| Supabase | local CLI stack when needed | separate staging project | separate production project |
| Firebase | current developer setup | separate staging project | separate production project |
| Flutter app | local builds with `--dart-define` values | App Distribution staging build | store-distributed production build |
| Student web | local Next.js dev server | staging deployment surface | production deployment surface |

## Server And Worker Flag Plan

These flags are now declared in the API and worker Blueprint service definitions with safe defaults:

- `HYBRID_OUTBOX_WRITE_ENABLED=false`
- `HYBRID_WORKER_PROCESSING_ENABLED=false`
- `HYBRID_BROADCAST_PUBLISH_ENABLED=false`
- `HYBRID_DRIVER_OFFERS_REALTIME_SERVER_ENABLED=false`
- `HYBRID_RIDE_STATE_REALTIME_SERVER_ENABLED=false`
- `HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE=legacy`
- `HYBRID_RIDE_PROGRESS_SOURCE=legacy`

Interpretation:

- Stage 1 keeps all hybrid behavior off.
- Stage 3 and later can wire code to these flags without renaming them.
- Rollback remains environment-driven and does not require shipping a new client.

## Why Service-Level Secrets

The Render Blueprints store secrets with `sync: false` at the service level instead of in environment groups.

Reason:

- Render supports `sync: false` prompts for service environment variables.
- Render does not support `sync: false` inside environment groups.
- This keeps secret names source-controlled without committing secret values.

## Required Owner Actions

You still need to do the following outside the repo:

1. Create separate staging projects in Render, Supabase, and Firebase.
2. Confirm the branch mapping you want to use before enabling auto-deploys.
3. Confirm the Render region to use for all services. The split Blueprint files now use `frankfurt`.
4. Provide values for every `sync: false` Render environment variable during Blueprint creation.
5. Decide whether the service names in the split Blueprint files should remain as-is or be renamed before first sync.

## Stage 1 Limits

This foundation intentionally does **not** do any of the following yet:

- capture the current remote Supabase schema
- add migrations
- add worker queue processing
- change API runtime behavior
- enable Realtime or client rollout flags

## Which Blueprint To Use

Use these exact combinations:

- `develop` branch -> Blueprint path `render.staging.yaml`
- `main` branch -> Blueprint path `render.production.yaml`

## Related Document

For the Stage 1-only checklist for promoting from staging to production, see:

- [stage1_production_promotion.md](/C:/Users/HP/flutter_projects/uniride/project_docs/hybrid_migration/stage1_production_promotion.md)
