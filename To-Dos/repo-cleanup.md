# Wallet Testing-to-Production Rollout

## Goal

Make each release predictable: test a specific Git commit, deploy that same commit to staging, approve it using recorded evidence, and promote the identical commit to production. Staging and production must use isolated Firebase, Render, Flutterwave, payout-gateway, credentials, and test identities.

## Release flow

```text
feature branch
  -> pull request
  -> required CI checks
  -> reviewed merge to main
  -> tag/record exact commit SHA
  -> deploy that SHA to staging
  -> staging smoke + integration + weak-network + load gates
  -> explicit release approval
  -> promote the same SHA to production
  -> production smoke checks and observation
```

There is no automatic production deployment. Both Render blueprints use `autoDeployTrigger: off`, so a release owner deliberately selects and deploys the approved commit.

## One-time environment setup

### Firebase

- Keep the `.firebaserc` aliases:
  - `staging` = `uniride-staging`
  - `production` = `uniride-142c3`
- Register separate Android/iOS applications for each environment where supported by the platform packaging.
- Configure Auth providers, authorized domains, APNs/FCM, Remote Config, Firestore rules, indexes, and Functions independently.
- Use separate service accounts with the minimum deployment/runtime permissions. Store their JSON only in the deployment platform's secret store.
- Configure budget alerts, Firestore usage alerts, Auth abuse protection, and log retention.

### Render API and wallet worker

- Create staging from `render.staging.yaml` and production from `render.production.yaml`.
- Each environment has exactly two services: one API and one wallet worker.
- Set all `sync: false` values in Render's secret store. Never commit secret values.
- Confirm API and worker use the matching Firebase project and matching payout gateway.
- Keep `/health` public for liveness. Protect operational access to `/health/deep` at the network/operator layer as appropriate.
- Alert on API 5xx/error rate, p95/p99 latency, stale worker heartbeat, reconciliation failure, and withdrawal dispatcher degradation.

### Payment provider and payout gateway

- Use Flutterwave test credentials and a staging callback URL in staging.
- Use production credentials and the production callback URL only in production.
- Deploy a separately configured staging payout gateway before enabling staging withdrawals.
- Store gateway HMAC keys and journal HMAC keys only in secret storage. Rotate keys using an overlap period in which both old and new key IDs verify, then retire the old key.
- Back up and monitor the payout gateway's durable journal volume.

### Flutter applications

- Staging builds pass:
  - `--flavor staging`
  - `--dart-define=APP_ENV=staging`
  - `--dart-define=UNIRIDE_API_BASE_URL=<staging API>`
- Production builds pass:
  - `--flavor production`
  - `--dart-define=APP_ENV=production`
  - `--dart-define=UNIRIDE_API_BASE_URL=<production API>`
- Release signing keys, Google service files, App Store credentials, and API URLs must be environment-correct and held in CI/app-store secret storage.
- Distribute staging only to internal testers. Production store builds are created from the approved release tag/SHA.

## Pull-request gate

GitHub branch protection should require:

- at least one review;
- no unresolved review comments;
- up-to-date branch before merge;
- successful Server CI and Flutter CI;
- no direct pushes to `main`;
- no force pushes or deletion of protected release tags.

Required automated checks:

1. Flutter formatting/analyze/test and Android staging build.
2. macOS no-codesign iOS staging build.
3. Server syntax, wallet-only reference gate, production dependency audit, and complete retained test suite.
4. Firebase Functions tests.
5. Payout gateway tests on Node.js 24.
6. Firestore emulator rules test whenever rules/indexes change.

CI must not receive production money-movement credentials. Unit tests use fakes/emulators; staging integration uses staging-only secrets.

## Staging deployment for a release candidate

Record the candidate before deployment:

- Git commit SHA and release tag;
- CI run links/results;
- database/rules/index changes;
- environment/config changes;
- expected user-visible changes;
- rollback commit and owner.

Deploy in this order:

1. Deploy additive Firestore indexes first and wait until they are fully built.
2. Deploy Firestore rules and Firebase Functions to the staging alias.
3. Deploy the payout gateway if it changed; verify its health and durable journal.
4. Deploy the wallet worker from the candidate SHA.
5. Deploy the API from the same SHA.
6. Verify `/health`, then `/health/deep`; worker heartbeat and withdrawal dispatcher must be healthy.
7. Build/distribute the staging app from the same SHA and staging API URL.

Example Firebase commands:

```powershell
firebase deploy --project staging --only firestore:indexes
firebase deploy --project staging --only firestore:rules,functions
```

Do not use a production alias or production provider credentials during this phase.

## Staging approval gates

Use `TESTING.md` as the executable checklist. A release requires all of the following:

### Smoke and integration

- Auth/profile/wallet provisioning works for student and driver roles.
- Deposit completes exactly once and recovers correctly after interruption.
- QR lookup verifies the intended driver; scan-to-pay debits/credits exactly once and returns a durable receipt.
- Driver balance, unified activity feed, and unread-transaction popup converge from cache to server state.
- Withdrawal dispatch/reconciliation and pending recovery reach the correct terminal state.
- Account deletion blocks non-empty wallets and safely completes for eligible accounts.
- FCM permission remains optional and token registration/rotation/deletion works.
- Wallet operations/admin and observability endpoints remain functional.

### Failure and weak-network

- Retry deposits, payments, and withdrawals after timeouts, offline transitions, app restart, and duplicate submission.
- Prove no duplicate money movement, false success, stuck lock, listener leak, or cross-account cache leak.
- Verify API restart, worker restart, payout-gateway outage, and provider failure recovery.

### Load and reliability

- Run production-shaped payment traffic with realistic bursts and popular-driver contention.
- Measure API p50/p95/p99, error rate, Firestore transaction retries/contention, driver listener confirmation latency, worker lag, and gateway saturation.
- Agree and record numeric launch thresholds before the test. Do not choose thresholds after seeing the result.
- Reconcile every test payment: total student debits, driver credits, fees, journal entries, receipts, and activity projections must match.
- Soak the API and worker long enough to detect memory growth, overlapping jobs, stale heartbeats, and retry storms.

## Production promotion

Promotion requires a named release approver and an evidence record containing:

- approved commit/tag;
- all staging results and reconciliation totals;
- load-test report against the agreed thresholds;
- active Firestore indexes;
- secrets/config diff reviewed by two people for money movement;
- confirmed rollback owner and observation window.

Deploy the same approved commit in this order:

1. Firestore indexes; wait until ready.
2. Firestore rules and Functions.
3. Payout gateway, if changed.
4. Wallet worker.
5. API.
6. Production mobile build/store rollout.

Example Firebase commands:

```powershell
firebase deploy --project production --only firestore:indexes
firebase deploy --project production --only firestore:rules,functions
```

Start the mobile release with a small staged store rollout. Increase exposure only while health, payment success, reconciliation, worker freshness, withdrawal state, and support signals remain healthy.

## Production smoke and observation

Immediately after deployment:

1. Check `/health` and authorized `/health/deep`.
2. Confirm the wallet worker heartbeat is fresh and each scheduled job has completed.
3. Perform a low-value controlled deposit, QR payment, receipt/history confirmation, and withdrawal using release-test accounts.
4. Reconcile those records across wallet balances, ledgers, journal, receipts, and activity feed.
5. Verify webhook delivery/signature failures and payout-gateway journal health.

Observe continuously during rollout. Stop expansion for elevated error/latency, stale worker runtime, reconciliation mismatches, duplicated operations, unexplained balance changes, withdrawal dispatch problems, or auth/permission regressions.

## Rollback and forward-fix rules

- Mobile: pause the staged rollout; restore the last approved store release where the store supports it.
- API/worker/payout gateway: redeploy the last known-good commit and its matching configuration.
- Remote Config: disable only features with a pre-tested kill switch; do not improvise financial behavior through config.
- Firestore: prefer additive, backward-compatible changes. Do not roll back by deleting financial documents, indexes still required by deployed code, or immutable audit records.
- Provider callbacks must remain accepted while any older release can still produce them.
- If money movement may be inconsistent, disable the affected entry point, preserve evidence, reconcile, and use an audited compensating operation—never manually edit balances.

## Release record template

```text
Release:
Commit/tag:
Approver:
Staging deploy time:
Production deploy time:
CI results:
Rules/index changes:
Configuration changes:
Smoke/integration results:
Weak-network results:
Load thresholds and results:
Reconciliation totals:
Known risks:
Rollback commit/owner:
Observation result:
```

## Remaining one-time retirement work

- Rotate any former student-web admin/session secret that was ever deployed.
- Preserve one offline infrastructure/schema export for disaster recovery, then decommission the retired external project only after the wallet-only staging/production stack has completed a seven-day observation window.
- No financial backfill is required because the locked cleanup assumption is that no real production users or financial records require migration.
