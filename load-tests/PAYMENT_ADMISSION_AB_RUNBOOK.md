# Staging-only payment admission A/B runbook

This campaign sends real test-mode wallet payments only to
`https://uniride-api-staging.onrender.com` and Firebase project
`uniride-staging`. The tools cannot deploy, scale, or contact production. Render
scaling remains a manual action; tooling uses a read-only API key for evidence.

Stop after any financial-safety, wallet-integrity, identity, stale-token, clock,
or rollback failure. A completeness failure with `financialSafetyPassed: true`
remains a failed load-test cell, but may authorize the conditional scale stage.

## 1. Freeze and verify the candidate

From the repository root in a new PowerShell terminal, choose an unused short
lowercase campaign ID:

```powershell
$env:LOAD_TEST_TARGET_ENV = 'staging'
$env:RELEASE_ENV = 'staging'
$env:LOAD_TEST_CONFIRM_RELEASE_ENV = 'staging'
$env:API_BASE_URL = 'https://uniride-api-staging.onrender.com'
$env:LOAD_TEST_CONFIRM_API_BASE_URL = $env:API_BASE_URL
$env:GCLOUD_PROJECT = 'uniride-staging'
$env:LOAD_TEST_FIREBASE_PROJECT_ID = 'uniride-staging'
$env:LOAD_TEST_CONFIRM_PROJECT = 'uniride-staging'
$env:LOAD_TEST_RUN_ID = 'abmorning01'
$env:LOAD_TEST_RELEASE_SHA = 'REPLACE_WITH_FULL_40_CHARACTER_STAGING_SHA'
$profile = node -e "const fs=require('fs'),c=require('crypto');process.stdout.write(c.createHash('sha256').update(fs.readFileSync('load-tests/payment-admission-ab-profile.json')).digest('hex'))"
$env:LOAD_TEST_CONFIRM_PROFILE_SHA256 = $profile
if ((git rev-parse HEAD).Trim() -ne $env:LOAD_TEST_RELEASE_SHA) { throw 'Local HEAD is not the staging release SHA.' }

Push-Location server
npm test
Pop-Location
node load-tests/check-qr-k6-scripts.cjs
```

Use only staging Firebase Admin, wallet-integrity keyring, Firebase Web API,
and Flutterwave test-mode variables. Never load production credentials.

## 2. Reuse the morning pool

Dry-run first. It reports the exact pool, balance ceiling, deterministic
alternating execution order, and intended output without writing remotely:

```powershell
Push-Location server
npm run loadtest:prepare-payment-ab -- `
  --profile ../load-tests/payment-admission-ab-profile.json `
  --source-fixtures ../load-tests/.secrets/morning-qr-payment-fixtures.json
```

After review, reauthenticate and validate the existing 520 students and 50
drivers, repair only missing test actors, and top up only verified deficits:

```powershell
$env:LOAD_TEST_AB_PREPARE_CONFIRM = 'reuse-refresh-and-replenish-staging-fixtures'
npm run loadtest:prepare-payment-ab -- `
  --apply `
  --profile ../load-tests/payment-admission-ab-profile.json `
  --source-fixtures ../load-tests/.secrets/morning-qr-payment-fixtures.json
Pop-Location
$fixtures = "load-tests/.secrets/$($env:LOAD_TEST_RUN_ID)-payment-admission-ab-fixtures.json"
```

This creates a separate campaign snapshot and preserves the old morning
manifest and evidence.

## 3. Configure read-only Render verification

```powershell
$env:RENDER_READ_API_KEY = 'REPLACE_WITH_READ_ONLY_KEY'
$env:RENDER_OWNER_ID = 'REPLACE_WITH_OWNER_ID'
$env:RENDER_STAGING_SERVICE_ID = 'srv-REPLACE_WITH_STAGING_SERVICE_ID'
$env:LOAD_TEST_CONFIRM_RENDER_SERVICE_ID = $env:RENDER_STAGING_SERVICE_ID

node load-tests/verify-payment-admission-ab-stage.cjs `
  --instances 1 `
  --output "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/stage-1-ready.json"
```

The verifier requires three samples 30 seconds apart, clean deep health, and
the exact `uniride-api-staging` service/hostname. Production is rejected.

## 4. Prepare the Frankfurt generator

Use an ephemeral Frankfurt VM with NTP, Node, Git, OpenSSH, and k6 versions
matching the laptop. Check out exactly `$env:LOAD_TEST_RELEASE_SHA`. Do not give
the VM Firebase Admin, Flutterwave, wallet-integrity, or Render credentials.

Measure both signed clock offsets immediately before each split run. Record
`local clock - reference UTC` in milliseconds (positive means the generator's
clock is ahead). The absolute value must be at most 25 ms; never enter zero
without measuring. The coordinator and k6 subtract this offset when calculating
the shared epoch, waiting, and measuring start skew.

```powershell
w32tm /stripchart /computer:time.cloudflare.com /dataonly /samples:5
```

On Linux use `chronyc tracking` or the provider equivalent.

## 5. Prepare and run one cell

Follow `executionOrder` in the campaign fixture. Prepare immediately before
execution so tokens and opening balances are current:

```powershell
$cell = 'i1-laptop-cloud-split-cold-u300-r1'
$cellSecrets = "load-tests/.secrets/$($env:LOAD_TEST_RUN_ID)/$cell"
Push-Location server
npm run loadtest:prepare-payment-ab-cell -- `
  --profile ../load-tests/payment-admission-ab-profile.json `
  --fixtures "../$fixtures" `
  --cell $cell
Pop-Location
```

Start the all-50-driver observer in a second terminal with the same staging
variables and `FIREBASE_WEB_API_KEY`:

```powershell
Push-Location server
npm run loadtest:observe-payment-ab-drivers -- `
  --profile ../load-tests/payment-admission-ab-profile.json `
  --fixtures "../$fixtures" `
  --expected "../$cellSecrets/expected.json" `
  --output "../load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/$cell/driver-observer.ndjson" `
  --duration 180
Pop-Location
```

For a single-laptop cell, choose an epoch at least 45 seconds ahead:

```powershell
$localClockOffsetMs = 4.2
$epoch = [long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $localClockOffsetMs + 60000)
node load-tests/run-payment-admission-ab-cell.cjs `
  --profile load-tests/payment-admission-ab-profile.json `
  --plan "$cellSecrets/cell-plan.json" `
  --shard "$cellSecrets/shard-0.json" `
  --generator-id windows-laptop `
  --burst-epoch-ms $epoch `
  --clock-offset-ms $localClockOffsetMs
```

For a split cell, encrypt only shard 1. The coordinator transfers ciphertext,
passes the key separately over stdin, starts both generators at one epoch,
copies evidence back, and removes remote temporary files in `finally`:

```powershell
$env:LOAD_TEST_AB_SHARD_KEY_B64 = node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))"
$encrypted = "$cellSecrets/shard-1.enc.json"
node load-tests/payment-admission-ab-secret.cjs --encrypt "$cellSecrets/shard-1.json" --output $encrypted

node load-tests/coordinate-payment-admission-ab-cell.cjs `
  --profile load-tests/payment-admission-ab-profile.json `
  --plan "$cellSecrets/cell-plan.json" `
  --local-shard "$cellSecrets/shard-0.json" `
  --remote-encrypted-shard $encrypted `
  --remote-host 'loadtest@FRANKFURT_VM_HOST' `
  --remote-repo '/opt/uniride' `
  --local-clock-offset-ms 4.2 `
  --remote-clock-offset-ms -3.1 `
  --output "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/$cell/coordinated"
Remove-Item Env:LOAD_TEST_AB_SHARD_KEY_B64
```

## 6. Audit, observe, and analyze every cell

After the observer finishes, run the authoritative staging audit:

```powershell
$resultRoot = "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/$cell"
Push-Location server
npm run loadtest:audit-payment-ab-cell -- `
  --expected "../$cellSecrets/expected.json" `
  --output "../$resultRoot/financial-audit.json"
Pop-Location
```

Capture exact-window read-only Render evidence. The tool derives the UTC window
from the validated generator manifests, so it cannot be mistyped. For a split
cell pass both manifests; for a single-source cell pass only its manifest:

```powershell
node load-tests/capture-payment-admission-ab-render.cjs `
  --expected "$cellSecrets/expected.json" `
  --run "$resultRoot/coordinated/windows-laptop/manifest.json" `
  --run "$resultRoot/coordinated/frankfurt-cloud/manifest.json" `
  --expected-instances 1 `
  --output "$resultRoot/render.json"
```

For a split cell use both generator manifests; for single-source use one:

```powershell
node load-tests/analyze-payment-admission-ab-cell.cjs `
  --expected "$cellSecrets/expected.json" `
  --run "$resultRoot/coordinated/windows-laptop/manifest.json" `
  --run "$resultRoot/coordinated/frankfurt-cloud/manifest.json" `
  --audit "$resultRoot/financial-audit.json" `
  --observer "$resultRoot/driver-observer.ndjson" `
  --output "$resultRoot/analysis.json" `
  --csv "$resultRoot/requests.csv" `
  --markdown "$resultRoot/analysis.md"
```

Stop on any safety failure. Otherwise wait at least 60 seconds and require
three clean deep-health samples before preparing the next cell.

A harness-invalid cell may be prepared exactly once more with `--execution 2`.
Supply its financially safe `--prior-audit` and failed `--prior-analysis`; the
tool requires `harnessValid: false` and generates a disjoint request-ID range.
A financially unsafe or ordinary product-failed cell cannot be relabeled as a
replacement run.

## 7. Capacity stages and transport controls

At one instance, run the existing cold/warm connection-admission matrix from
the laptop and Frankfurt VM, then all stage-1 payment cells. Manually scale
only `uniride-api-staging` to two instances, verify with
`verify-payment-admission-ab-stage.cjs --instances 2`, repeat the transport
matrix, then stage 2.

Run stage 3 only when stage 2 fails admission, immediate completion, or the
20-second deadline while every financial-safety audit is clean. Preparing any stage-3
cell requires `--stage-2-failure-evidence PATH_TO_FAILED_STAGE_2_ANALYSIS.json`;
the tool validates the campaign, release, profile, failure type, and passing
financial-safety audit. Never scale production.

## 8. Consolidate and restore staging

Point the consolidator at the campaign evidence root. It recursively discovers
only JSON documents with the exact cell-analysis and Render-evidence manifest
types, avoiding Windows command-line limits for the full matrix:

```powershell
node load-tests/consolidate-payment-admission-ab-campaign.cjs `
  --evidence-root "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)" `
  --output "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/campaign.json" `
  --csv "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/campaign.csv" `
  --markdown "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/campaign.md"
```

In success and abort paths, manually restore only `uniride-api-staging` to one
instance and verify rollback:

```powershell
node load-tests/verify-payment-admission-ab-stage.cjs `
  --instances 1 `
  --output "load-tests/results/payment-admission-ab-$($env:LOAD_TEST_RUN_ID)/rollback-to-one.json"
```

Verify hashes, remove cell secrets, and destroy the Frankfurt VM. Retain raw
k6 output, summaries, expected manifests, audits, observer and Render evidence,
analyses, profile hash, and release SHA with the release record.
