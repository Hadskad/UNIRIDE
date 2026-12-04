# User-to-driver payment staging certification runbook

This suite exercises the real authenticated `POST /wallet/pay-driver` path and
the real staging Firestore transaction. It is deliberately incapable of
targeting production: every entry point independently requires the exact API
`https://uniride-api-staging.onrender.com`, Firebase project
`uniride-staging`, duplicate confirmation values, a run ID, a release SHA, and
the selected profile's SHA-256.

Do not weaken those guards. Flutterwave must use test mode. A formal run is
invalid if staging differs from production in compute plan, region, runtime,
instance count, rules, indexes, flags, or release SHA.

## Decisions required before spending or running load

The release owner must supply these values; the harness does not guess them:

1. The frozen release-candidate Git SHA deployed to both staging services and
   built into the staging Android APK.
2. Three unique clean-run IDs and the Nigerian campus peak windows for them.
3. Confirmation that no unrelated staging traffic will overlap each run.
4. After all three characterization runs, the fixed API p95 and p99 SLOs.
   Enter those in `qr-payment-profile.json`, switch `mode` to
   `certification`, commit the decision, and rerun. Do not set or relax SLOs
   after seeing certification results.

The default clean profile schedules exactly 18,952 payments: smoke 1, warm-up
120, same-driver waves 6/10/15, distributed waves 300/500, and 18,000 at
10 payments/second for 30 minutes. Change only the profile for a future scale
test; the profile tool recomputes counts and its hash. Profile validation also
rejects an actor pool that would exceed the real per-user payment limiter and
an opening balance that cannot cover the worst assigned debit plus
`balanceSafetyReserveNgn`.

## 1. Local and emulator verification

From the repository root:

```powershell
Set-Location server
npm ci
npm test
npm run test:firestore-emulator
Set-Location ..
k6 version
node load-tests/check-qr-k6-scripts.cjs
node load-tests/qr-payment-profile-tool.cjs --profile load-tests/qr-payment-profile.json
```

The emulator suite includes 6, 10, and 15 distinct students paying one driver,
idempotent duplicates, cancellation races, and overspending races. Do not
proceed if any test is skipped unexpectedly or fails.

Run k6 from a dedicated host outside Render and Firebase. Verify CPU, memory,
network, open files, and k6 VU capacity stay comfortably below saturation.
Generator saturation or any dropped iteration invalidates the run.

## 2. Set the fail-closed environment

Use a fresh lowercase alphanumeric run ID. Keep secrets in the shell or a
secret manager, never in source control or captured terminal output.

```powershell
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:API_BASE_URL = 'https://uniride-api-staging.onrender.com'
$env:LOAD_TEST_CONFIRM_API_BASE_URL = $env:API_BASE_URL
$env:GCLOUD_PROJECT = 'uniride-staging'
$env:LOAD_TEST_FIREBASE_PROJECT_ID = 'uniride-staging'
$env:LOAD_TEST_CONFIRM_PROJECT = 'uniride-staging'
$env:LOAD_TEST_RUN_ID = '<unique-run-id>'
$env:LOAD_TEST_RELEASE_SHA = '<deployed-release-sha>'
$env:LOAD_TEST_QR_PROFILE = './qr-payment-profile.json'
$env:LOAD_TEST_WALLET_FIXTURES = "./.secrets/$($env:LOAD_TEST_RUN_ID)-qr-payment-fixtures.json"

$profile = node load-tests/qr-payment-profile-tool.cjs `
  --profile load-tests/qr-payment-profile.json | ConvertFrom-Json
$env:LOAD_TEST_CONFIRM_PROFILE_SHA256 = $profile.profileSha256
```

The paths passed to k6 are resolved from the script directory, hence the
`./qr-payment-profile.json` and `./.secrets/...` values above.

## 3. Provision and fund isolated fixtures

First inspect the dry run. The command creates no actors without `--apply`.

```powershell
Set-Location server
$env:FIREBASE_SERVICE_ACCOUNT_JSON = '<staging-service-account-json>'
$env:FIREBASE_WEB_API_KEY = '<staging-firebase-web-api-key>'
$env:LOAD_TEST_FIXTURE_SECRET = '<at-least-32-random-characters>'
npm run loadtest:prepare-qr-payments -- `
  --profile ../load-tests/qr-payment-profile.json
```

After verifying the project, API, SHA, count, and funding budget:

```powershell
$env:LOAD_TEST_PREPARE_CONFIRM = 'provision-and-fund-staging-fixtures'
npm run loadtest:prepare-qr-payments -- `
  --apply `
  --profile ../load-tests/qr-payment-profile.json
Set-Location ..
```

This provisions exactly 520 run-scoped students and 50 drivers, configures
canonical wallets/PINs/profiles, funds students through the normal Flutterwave
test-mode intent and verification path, refreshes Firebase credentials, and
captures authoritative opening wallet state. The secret manifest is written
under `load-tests/.secrets`, which is ignored by Git.

Use a different run ID and pool for each of the three clean runs. Never reuse a
pool for a clean latency distribution.

## 4. Create the expected set and run preflight

```powershell
Set-Location server
$fixture = "../load-tests/.secrets/$($env:LOAD_TEST_RUN_ID)-qr-payment-fixtures.json"
$expected = "../load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-expected.json"
npm run loadtest:manifest-qr-payments -- `
  --profile ../load-tests/qr-payment-profile.json `
  --fixtures $fixture `
  --output $expected

npm run loadtest:preflight-qr-payments -- `
  --profile ../load-tests/qr-payment-profile.json `
  --fixtures $fixture `
  --expected $expected
Set-Location ..
```

Preflight fails unless the checked-out SHA equals the confirmed candidate,
fixture/profile/expected hashes agree, the Render manifests have capacity
parity, and `/health/deep` is fully healthy. It records hashes of Render,
Firebase, rules, and index configuration without contacting production.

## 5. Start the ten-driver observer

In a separate terminal with the same environment and staging credentials:

```powershell
Set-Location server
npm run loadtest:observe-qr-drivers -- `
  --profile ../load-tests/qr-payment-profile.json `
  --fixtures "../load-tests/.secrets/$($env:LOAD_TEST_RUN_ID)-qr-payment-fixtures.json"
```

Leave it running through cooldown. It uses ten independent authenticated
Firebase client sessions and the app's wallet and newest-six activity queries.
The final history read checks up to 50 rows, so the other four receipts in each
ten-payment wave remain independently observable. Any listener error fails the
observer.

## 6. Execute one clean run

Keep Render API/worker CPU, memory, latency and restart views, Firestore
latency/contention/quota views, deep health, and structured logs open. Export
the structured logs to
`load-tests/results/<runId>-server-logs.ndjson`; they contain request, phase,
transaction callback count, Firestore transaction duration, pre-transaction
duration, and total duration, but no PINs or tokens.

Run a one-payment canary with an isolated canary pool before funding the full
campaign. For the formal pool:

```powershell
k6 run `
  --out "json=load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-raw.jsonl" `
  load-tests/qr-payment-flow.js
```

The workload preallocates all measured burst VUs, uses a shared future epoch,
and rejects p95 start skew at 100 ms or any skew at 250 ms. It also rejects any
dropped iteration, authentication failure, rate limit, non-200 response,
idempotent response in a clean run, pricing mismatch, or missing receipt ID.
Smoke and warm-up are retained but tagged out of measured distributions.
After load stops, teardown observes deep health for at least 30 seconds and
fails unless it is clean on three consecutive checks within the configured
cooldown window.

Stop or invalidate the run immediately for a financial mismatch, degraded
health, API restart, listener failure, sustained resource saturation,
Firestore contention/deadline/quota errors, or undrained backlog. Do not merge
partial clean-run results.

## 7. Cool down, analyze, and audit

Wait for all requests/listeners/queues to settle and verify deep health is
clean. Stop the driver observer gracefully. Then:

```powershell
node load-tests/analyze-qr-payment-results.cjs `
  --raw "load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-raw.jsonl" `
  --summary "load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-summary.json" `
  --expected "load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-expected.json"

node load-tests/analyze-qr-payment-server-logs.cjs `
  --expected "load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-expected.json" `
  --logs "load-tests/results/$($env:LOAD_TEST_RUN_ID)-server-logs.ndjson"

Set-Location server
npm run loadtest:audit-qr-payments -- `
  --expected "../load-tests/results/$($env:LOAD_TEST_RUN_ID)-qr-payment-expected.json"
Set-Location ..
```

The analyzers emit per-payment CSV plus p50/p90/p95/p99/max overall, by phase,
by driver, and by phase/driver. The server-log analysis separately reports
authentication/pre-transaction time, Firestore transaction time, total server
time, callback attempts, and contention retries. The authoritative audit compares exact expected
and actual sets, balanced integer-kobo postings, one receipt, exactly two
ledgers, immutable counterparties/pricing, and final balances/totals/versions,
including pending and fractional balances. Any finding exits nonzero.

## 8. Physical Android evidence

Build and install the exact staging release APK from the candidate SHA on one
low-end and one typical supported phone. Both phones must already be signed in
to dedicated mobile-only staging actors funded through Flutterwave test mode.
Do not use any actor from the clean 520-student/50-driver pool or the reliability
pool: app-generated request IDs are intentionally independent of the k6
expected set. Seal the clean financial audit first, then collect mobile evidence
and retain a separate admin transaction/integrity export for these actors.
Put the student on **Scan to pay** and the driver
on **Receive Payment**, with the QR visible. Install Appium 2 and UiAutomator2,
start one Appium server, and set:

```powershell
$env:APPIUM_SERVER_URL = 'http://127.0.0.1:4723'
$env:LOAD_TEST_ANDROID_PACKAGE = 'com.neurax.uniride.staging'
$env:LOAD_TEST_CONFIRM_ANDROID_PACKAGE = $env:LOAD_TEST_ANDROID_PACKAGE
$env:LOAD_TEST_APK_SHA256 = '<sha256-of-installed-release-apk>'
$env:LOAD_TEST_CONFIRM_APK_SHA256 = $env:LOAD_TEST_APK_SHA256
$env:LOAD_TEST_STUDENT_UDID = '<student-phone-adb-serial>'
$env:LOAD_TEST_DRIVER_UDID = '<driver-phone-adb-serial>'
$env:LOAD_TEST_STUDENT_PIN = '<fixture-pin>'
$env:LOAD_TEST_PAYMENT_AMOUNT_NGN = '50'
$env:LOAD_TEST_MOBILE_SAMPLES = '25'
$env:LOAD_TEST_MOBILE_MIN_INTERVAL_MS = '7000'
$env:LOAD_TEST_DEVICE_DIRECTION = 'low_end_student_typical_driver'
$env:LOAD_TEST_NETWORK_PROFILE = 'healthy'
node load-tests/mobile/android-payment-timing.mjs
```

Repeat with `typical_student_low_end_driver`. Then apply an external,
independently verified 250–400 ms RTT, 1–2 Mbps, 1–2% loss profile and repeat
both directions with `LOAD_TEST_NETWORK_PROFILE=degraded`. The four files total
100 samples. The recorder uses monotonic external timing from confirmation to
visible student success and a new server-confirmed driver receipt; it also
records staging clock offsets before and after. The seven-second confirmation
spacing keeps each physical student below the real 10-payments/minute limiter;
do not reduce it below six seconds. Use
`LOAD_TEST_MOBILE_CANARY=true` only for 1–25 sample setup checks.

The authenticated driver observer remains authoritative for balance delivery.
The physical driver view supplies independent release-app visibility evidence.
Repeat at least one lost-response case on each device/network profile.

## 9. Separate reliability campaign

Never mix faults into clean latency data. Use
`qr-payment-reliability-profile.json`, its own fixture file, and a separate run
ID. The 300-student pool keeps the API-restart workload inside the real
per-user payment limiter.

Run each mode separately: `lost_response`, `timeout`, and `restart`. Before
each group rerun the fixture preparation with `--apply`; it refreshes tokens
and captures a new opening state after the previous audited group. Create that
mode's expected manifest with `--reliability-mode <mode>`, run the mode, and
audit immediately before proceeding.

```powershell
$env:LOAD_TEST_RELIABILITY_MODE = 'timeout' # or lost_response / restart
k6 run `
  --out "json=load-tests/results/$($env:LOAD_TEST_RUN_ID)-$($env:LOAD_TEST_RELIABILITY_MODE)-raw.jsonl" `
  load-tests/qr-payment-reliability.js
```

Lost-response mode additionally requires the separately deployed, single
instance staging proxy documented in
`test-tools/qr-lost-response-proxy/README.md`, plus the exact proxy URL and
control-token confirmations. For restart mode, restart only the staging API
once during the two-minute phase and retain Render restart evidence. The
harness continues same-ID status/retry recovery and requires a final retry to
return the original transaction. Never restart or send traffic to production.

## 10. Seal the evidence

After placing the exported server log and all four physical reports alongside
the generated artifacts, run:

```powershell
node load-tests/bundle-qr-payment-evidence.cjs `
  --run-id $env:LOAD_TEST_RUN_ID
```

The command refuses incomplete or failed preflight/analysis/audit sets and
creates a SHA-256 evidence manifest. Add resource screenshots, correlated
transaction-retry log export, fault-proxy evidence, and the human run notes to
the retained run folder.

Safety and reliability are zero-tolerance gates. Characterization reports
speed but cannot pass speed. Only the later unchanged certification workload,
with the owner-approved frozen p95/p99 thresholds, can produce a speed pass.
