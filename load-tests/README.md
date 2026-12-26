# Staging native-funding load-test runbook

The guarded 300/500 simultaneous real-payment staging A/B campaign is in
[`PAYMENT_ADMISSION_AB_RUNBOOK.md`](./PAYMENT_ADMISSION_AB_RUNBOOK.md). It
reuses the `morning` fixture pool, supports cold/warm and laptop/Frankfurt
split cells, performs exact financial audits, and rejects production targets.

Pre-payment TCP/TLS connection-admission failures are isolated with the
staging-only suite in [`CONNECTION_ADMISSION_RUNBOOK.md`](./CONNECTION_ADMISSION_RUNBOOK.md).
It probes the cheap `/health` route and cannot target production or mutate
payment state.

The dedicated user-to-driver QR payment certification suite is documented in
[`QR_PAYMENT_RUNBOOK.md`](./QR_PAYMENT_RUNBOOK.md). It has its own fail-closed
staging guards, deterministic workload, financial audit, reliability campaign,
and evidence-bundling workflow; use that runbook for QR payment rollout work.

This suite certifies the app-controlled NGN bank-transfer funding path against
the existing staging API, staging wallet worker, staging Firebase project, and
Flutterwave test mode. It does not replace Flutterwave, manufacture webhooks,
or deploy special API/worker services.

Flutterwave test-mode NGN bank-transfer charges automatically become paid
after a few seconds. That allows the workload to exercise the same charge,
webhook, server-side verification, worker reconciliation, Firestore
transaction, and wallet-credit path used by real customers without moving
real money.

## Capacity target

- Forecast launch load: 10 completed top-ups/minute
- Certification load: 30 completed top-ups/minute (3x)
- Spike: 50 completed top-ups/minute (5x)
- Soak: 10 completed top-ups/minute for one hour

Change `LAUNCH_TOPUPS_PER_MINUTE` when a better business forecast exists. The
certification and spike rates are derived from it automatically.

## What the workload does

Each iteration uses a unique seeded staging student and:

1. Signs in through staging Firebase Auth.
2. Calls `POST /wallet/funding/intents` on the existing staging API.
3. Validates the real Flutterwave test-mode bank instructions returned by the
   API.
4. Waits 12-20 seconds to model the user leaving the app to make a transfer.
5. Calls `POST /wallet/funding/intents/:id/check`, exactly like the app's
   **I've made this transfer** action.
6. Polls `GET /wallet/funding/intents/:id` with bounded 2/3/5/10-second delays.
7. Passes only when that exact funding intent becomes `CREDITED`.
8. Leaves a run-prefixed audit trail for the post-run financial audit.

The script never calls Flutterwave directly. Flutterwave is reached only
through the normal staging API and worker integration.

## Safety controls

The workload refuses to start unless all of these are true:

- `LOAD_TEST_TARGET_ENV=staging`.
- `API_BASE_URL` is HTTPS.
- `LOAD_TEST_CONFIRM_API_BASE_URL` exactly equals `API_BASE_URL`.
- `LOAD_TEST_CONFIRM_PROJECT` exactly equals
  `LOAD_TEST_FIREBASE_PROJECT_ID`.
- The credential manifest names that same Firebase project and run ID.
- The staging API accepts a token issued by the confirmed staging Firebase
  project.

The seed and audit scripts independently require the staging target marker and
exact Firebase-project confirmation. Never set these confirmations to a
production URL or project.

## 1. Make staging production-representative

Do not load-test an old staging deployment. Before testing:

1. Select the exact Git release-candidate SHA intended for production.
2. Deploy that SHA to both `uniride-api-staging` and
   `uniride-wallet-worker-staging`.
3. Apply the release's Firestore rules and indexes to the staging Firebase
   project.
4. Confirm the staging and production Render manifests use the same service
   plan, region, runtime, worker intervals, batch sizes, and concurrency.
5. Keep environment-specific values different: URLs, Firebase credentials,
   Flutterwave keys, webhook secret, and other secrets.
6. Configure the staging API and worker with Flutterwave **test** secret keys.
   Do not set a custom Flutterwave API base URL.
7. In the Flutterwave test-mode dashboard, set the webhook URL to:
   `https://<staging-api>/webhooks/flutterwave`.
8. Ensure the webhook secret in Flutterwave exactly matches
   `FLW_WEBHOOK_SECRET_HASH` on the staging API.
9. Confirm `DIRECT_BANK_TRANSFER_ENABLED=true` and the API and worker health
   endpoints/logs are healthy.

Record the deployed SHA, Render configuration snapshot, Firebase project ID,
and the test start time with the result artifacts.

## 2. Install the load generator

Run k6 from a machine outside Render and outside the staging Firebase project.
This prevents load-generator CPU or network limits from being confused with
server limits.

Verify the installation:

```powershell
k6 version
```

Run all remaining commands from the repository root unless a command says
otherwise.

## 3. Seed isolated staging students

Use a new lowercase alphanumeric run ID for each certification campaign. The
default 250 users covers the provisional 50/minute spike.

```powershell
Set-Location server
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:GCLOUD_PROJECT = '<staging-firebase-project-id>'
$env:LOAD_TEST_CONFIRM_PROJECT = $env:GCLOUD_PROJECT
$env:LOAD_TEST_RUN_ID = 'lt20261107a'
$env:LOAD_TEST_USER_COUNT = '250'
$env:FIREBASE_SERVICE_ACCOUNT_JSON = '<staging-service-account-json>'
npm run loadtest:seed
Set-Location ..
```

The command creates only `loadtest_<runId>_*` identities and writes their
credentials to `load-tests/.secrets/<runId>-users.json`. The directory is
ignored by Git. Do not upload or commit this file.

## 4. Configure the workload

```powershell
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:API_BASE_URL = 'https://<staging-api-host>'
$env:LOAD_TEST_CONFIRM_API_BASE_URL = $env:API_BASE_URL
$env:LOAD_TEST_FIREBASE_PROJECT_ID = '<staging-firebase-project-id>'
$env:LOAD_TEST_CONFIRM_PROJECT = $env:LOAD_TEST_FIREBASE_PROJECT_ID
$env:FIREBASE_WEB_API_KEY = '<staging-firebase-web-api-key>'
$env:LOAD_TEST_RUN_ID = 'lt20261107a'
$env:LOAD_TEST_USERS_FILE = './.secrets/lt20261107a-users.json'
```

These duplicate confirmation variables are deliberate safeguards against an
accidental production test. `LOAD_TEST_USERS_FILE` is resolved relative to
`load-tests/deposit-flow.js`, so keep the `.secrets/...` form shown above when
running from the repository root.

## 5. Run the smoke test

First complete one manual staging top-up and confirm that Flutterwave test mode
automatically pays it, the webhook reaches staging, and the wallet is credited.
Then run:

```powershell
$env:LOAD_TEST_PROFILE = 'smoke'
$env:SMOKE_DURATION = '2m'
k6 run load-tests/deposit-flow.js
```

The smoke workload creates one top-up per minute. Stop before certification if
any flow fails, any intent enters `REVIEW_REQUIRED`, Flutterwave returns a rate
limit, k6 drops an iteration, authentication fails, or the financial audit
fails. The workload also treats any failed HTTP request as a release-blocking
failure. Smoke runs record initiation, manual-check, status-read,
confirmation-to-credit, and end-to-end latency without applying latency
thresholds; review the resulting minimum, maximum, average, median, p90, and
p95 values before proceeding. Latency budgets remain enforced by the
certification profile, where the sample size is meaningful.

## 6. Audit the smoke test

Wait until the funding-worker backlog is empty. Read the exact number of
successfully created intents from the k6 report, then run the audit from
`server`:

```powershell
$smokeReport = Get-Content -Raw `
  '.\load-tests\results\lt20261107a-smoke-k6-summary.json' | ConvertFrom-Json
$smokeIntents = [int]$smokeReport.metrics.deposit_initiated_total.values.count

Set-Location server
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:GCLOUD_PROJECT = '<staging-firebase-project-id>'
$env:LOAD_TEST_CONFIRM_PROJECT = $env:GCLOUD_PROJECT
$env:LOAD_TEST_RUN_ID = 'lt20261107a'
$env:LOAD_TEST_EXPECTED_MIN_INTENTS = "$smokeIntents"
$env:FIREBASE_SERVICE_ACCOUNT_JSON = '<staging-service-account-json>'
npm run loadtest:audit
Set-Location ..
```

The audit validates every run-prefixed intent and fails on any mismatch among:

- Funding intent and wallet transaction
- Requested, gross, fee, and credited amounts
- Currency and Flutterwave transaction ID
- Wallet ledger entry
- Global provider-transaction claim
- User and funding-intent binding
- Wallet available balance, total deposits, and total fees
- Creation/reconciliation lease cleanup

## 7. Run certification

Keep these views open throughout the run:

- Render API CPU, memory, request latency, restarts, and instance count
- Render wallet-worker CPU, memory, logs, and reconciliation backlog
- Firestore operations, latency, quota, contention, and deadline errors
- Flutterwave test-mode transactions, webhooks, and API errors
- Staging API structured logs, especially provider status `429`

For instruction-creation latency, correlate these structured log events by
`requestId`:

- `api_request_completed.durationMs`: total DigiCamp server request duration.
- `funding_flutterwave_charge_request_completed.durationMs`: time spent waiting
  only for Flutterwave's Direct Charge response.

The difference is the approximate DigiCamp-controlled server time for token
verification, Firestore work, profile lookup, validation, and response
serialization. k6's initiation duration additionally includes the network path
between the load generator and the staging API.

Then run:

```powershell
$env:LOAD_TEST_PROFILE = 'certification'
$env:LAUNCH_TOPUPS_PER_MINUTE = '10'
$env:SOAK_DURATION = '1h'
$env:STATUS_DEADLINE_SECONDS = '120'
k6 run load-tests/deposit-flow.js
```

The arrival rate ramps through 0.25x, 0.5x, 1x, 2x, and 3x, enters and holds a
5x spike for two minutes, returns to 1x over ten seconds, and then remains at
1x for the full one-hour soak. Each virtual user retains a unique Firebase
identity and stays inside the real per-user initiation limit.

Stop the run if any of these occurs:

- A wallet is credited incorrectly or more than once.
- k6 reports a dropped iteration, failed HTTP request, or authentication
  failure.
- An unexplained `REVIEW_REQUIRED` state appears.
- API or worker instances restart or become unhealthy.
- CPU or memory remains above 80% instead of recovering.
- Firestore reports sustained contention, quota, or deadline failures.
- The worker backlog grows without draining.
- Flutterwave starts returning `429` responses.

A Flutterwave `429` means the end-to-end target has not yet been certified, but
it is classified as a provider/account-limit constraint rather than proof that
the DigiCamp API lacks capacity. Preserve the logs and coordinate the required
test/live allowance with Flutterwave before repeating the affected stage.

## 8. Run the final financial audit

Wait up to five minutes for the worker backlog to drain. Read
`deposit_initiated_total.values.count` from the certification report. When the
smoke and certification profiles share a run ID, add their initiated counts
and set `LOAD_TEST_EXPECTED_MIN_INTENTS` to that total before repeating the
audit command from step 6.

Both reports must exist:

- `load-tests/results/<runId>-certification-k6-summary.json`
- `load-tests/results/<runId>-financial-audit.json`

The k6 report preserves minimum, average, median, p90, p95, p99, and maximum
for every latency Trend so the release evidence contains the measured values,
not only threshold pass/fail flags.

## Release gates

The deposit flow is certified only when all of these pass:

- More than 99% of complete flows succeed, with no explicit unclassified flow
  failure.
- No scheduled iteration is dropped, no HTTP request fails, and no Firebase
  authentication or token refresh fails.
- No staging API `429` occurs.
- No provider rejection or `REVIEW_REQUIRED` result occurs.
- Initiation latency: p95 below 2 seconds and p99 below 5 seconds.
- Manual verification latency: p95 below 10 seconds and p99 below 12 seconds.
- Status-read latency: p95 below 500 ms and p99 below 1 second.
- Confirmation-to-credit: p95 below 15 seconds and p99 below 30 seconds.
- Initiation-to-credit: p95 below 45 seconds and p99 below 90 seconds.
- No unexplained review state, duplicate credit, missing ledger entry, or
  intent/wallet divergence exists.
- The final financial audit passes with zero errors.
- Health, CPU, memory, Firestore, and worker-backlog gates pass at 3x and recover
  after the 5x spike.

## Cleanup and evidence retention

Keep the JSON reports, deployed Git SHA, configuration snapshot, and monitoring
screenshots with the release record. Delete the local credential manifest after
the audit. Remove only identities and documents carrying the exact run ID
through a reviewed staging maintenance procedure; never use a broad collection
deletion command.


## QR, mixed wallet and payout certification

Use wallet-flow.js from the repository root. It only targets the DigiCamp staging API and staging Firebase project. The five profiles are distributed, concentrated, headroom, spike and mixed. The first two run at 10 QR payments/sec, with the concentrated profile directing 3/sec to one driver. Headroom runs at 20/sec for 30 minutes and spike at 50/sec for three minutes. The mixed profile adds 10 native top-ups/min, five automated payouts/min, and one payout request by the busiest driver while QR traffic is running. Ramp staging traffic and confirm normal health before increasing load.

Set the staging confirmations above and provide LOAD_TEST_RELEASE_SHA, LOAD_TEST_WALLET_PROFILE, and LOAD_TEST_WALLET_FIXTURES. Use fresh, pre-provisioned and pre-funded test accounts for each run. The fixture JSON contains projectId, runId, students and drivers. Each actor includes uid, token, pin and openingBalanceNgn. Record the actual opening balance after funding the fixture and start with zero pending withdrawals. Drivers in the mixed profile also include bankAccountId. Use uid values with the loadtest_<runId>_ prefix, short-lived staging Firebase ID tokens, distinct users, and verified Flutterwave test bank accounts. Budget enough spendable balance to cover planned payments and fees. Keep the fixture file under the ignored load-tests/.secrets directory and renew tokens before each run. The minimum student count keeps pacing below the per-user API limit. In the mixed test, reserve 151 drivers so a driver can complete a payout before being reused. The first driver must be eligible for an overlapping payout. Keep fixture balances, roles, and amounts equivalent across baseline and candidate.

~~~powershell
k6 run load-tests/wallet-flow.js
~~~

Capture the deployed SHA, settings and k6 report. Run the financial audit from server with the exact counts in the output counters. Use --baseline only when auditing the pre-change build, whose QR and funding records predate the launch journal. Use the independent native funding certification above as well. Exercise permanent account and hosted top-ups separately through Flutterwave test mode, then complete the daily close with their provider evidence.

~~~powershell
npm run loadtest:audit-wallet -- --qr <count> --payouts <count> --deposits <count> --fixtures <wallet-fixtures.json>
~~~

Use the same supported test device and network conditions for the two builds. Record app submit-to-receipt latencies from tapping the final payment confirmation through the visible successful receipt during each load run. Retain at least 100 observations per run. Copy the raw numeric millisecond samples into appSamplesMs on a copy of each k6 JSON report. Keep the originals. Use three baseline/candidate pairs per profile and alternate which build runs first. Supply files in baseline/candidate order within each pair.

~~~powershell
node load-tests/compare-qr-latency.cjs <baseline1> <candidate1> <baseline2> <candidate2> <baseline3> <candidate3>
~~~

Each paired comparison must show no p95 or p99 regression for API or app latency. The comparator requires the full scheduled QR count for the chosen profile and all 300 top-ups and 151 payouts for the mixed profile, including the hot-driver payout. Compare Firestore transaction counts, aborts and retries against baseline, alongside worker queue age and provider response time. For outage testing, interrupt the isolated test payout gateway after submission and restore it using the withdrawal runbook. Retain the provider reference, terminal status and accounting audit as release evidence.
