# DigiCamp wallet Test 3.3 concurrency evidence — 2026-11-20

## Scope and disposition

- Checklist: `DigiCamp wallet production readiness testing`, Test 3, step 3.
- Source HEAD: `b12c15981ebc16f2f708ef0f641f89f39f5b0b53` on `main`.
- Test-only diff SHA-256: `13bd6586674a9c679607452fdabefb1651544ef989e338701eb7935b1b0244b0`.
- Deterministic Firestore-emulator concurrency result: **PASS**.
- Deployed app retry result: **NOT RUN — BLOCKED BY READINESS PREREQUISITES**.
- Overall Test 3.3 certification result: **NOT YET CERTIFIED**. The deterministic financial-safety portion passed, but the checklist also requires one deployed retry through the staging app.

No application, API, Functions, Firestore rules, wallet implementation, provider record, or deployed staging data was changed. The only source change made for this test was additional emulator coverage in `server/test/qr-payment-firestore-integration.test.js`.

## Deterministic concurrency results

The final focused QR suite passed all three tests with zero failures, cancellations, skips, or todos. The final complete Firestore rules/integration suite passed **37/37**, also with zero failures, cancellations, skips, or todos. It ran with Node 22, Java 21, and Firebase CLI 15.34.0 against the local `demo-uniride-funding` Firestore emulator.

The command used for the final complete gate was:

```powershell
npx --yes firebase-tools@15.34.0 emulators:exec --config firebase.json --project demo-uniride-funding --only firestore "node --require ./server/test-support/wallet-config.cjs --test --test-concurrency=1 server/test/firestore-wallet-activity-rules.test.js server/test/funding-firestore-integration.test.js server/test/permanent-funding-firestore-integration.test.js server/test/qr-payment-firestore-integration.test.js server/test/wallet-close-firestore-integration.test.js server/test/wallet-integrity-firestore-integration.test.js"
```

### Same request submitted concurrently twice

Fixture and retained assertions:

- Opening Student wallet: available ₦500, held ₦0, fractional 0 kobo, wallet version 1.
- Opening Driver wallet: available ₦0, held ₦0, fractional 0 kobo, wallet version 0.
- Two concurrent calls used the same Student, Driver, amount and `clientRequestId`, but deliberately supplied different candidate transaction IDs.
- Both calls fulfilled and returned the same committed transaction ID.
- Exactly one response was new (`idempotent=false`) and one was recovered (`idempotent=true`).
- Final Student wallet: available ₦190, held ₦0, fractional 0 kobo, wallet version 2.
- Final Driver wallet: available ₦300, held ₦0, fractional 0 kobo, wallet version 1.
- One receipt and exactly two linked ledger rows existed.
- The committed journal was balanced: Student debit ₦310 = Driver credit ₦300 + platform fee credit ₦10.

### Two distinct requests exceeding available funds

Fixture and retained assertions:

- The same opening wallet values were used.
- Two concurrent requests had different `clientRequestId` and transaction IDs. Each requested ₦300 and therefore required a ₦310 wallet debit; their combined ₦620 debit exceeded the Student's ₦500.
- Exactly one request fulfilled and exactly one rejected with `wallet/insufficient-balance`.
- The final wallet values and versions were exactly the same as the single-payment outcome above; neither wallet became negative and held/fractional values did not move.
- Exactly one receipt, two linked ledger rows and one successful payment operation existed.
- The losing request created no financial operation in the store-level transaction test.
- The successful journal retained the exact ₦310 = ₦300 + ₦10 balance.
- The pre-existing independent integrity integration test, `distinct concurrent QR payments cannot both spend the same funds`, also passed in the complete gate.

An earlier cold-emulator focused run reached the original 30-second test timeout without a financial assertion failure. The two new emulator-only cases were given a 60-second timeout to remove the Windows cold-start flake. The subsequent focused run passed 3/3 and the final complete run passed 37/37; only those successful final runs are used for the result above.

## Deployed prerequisite checks

At 22:00 Asia/Shanghai on 20 November 2026:

- `GET https://uniride-api-staging.onrender.com/health` returned HTTP 200 with `status=ok`, `releaseEnv=staging` and `process=ok`.
- `GET https://uniride-api-staging.onrender.com/health/deep` returned HTTP 503 with `status=degraded`.
- Deep health reported `database=ok`, `walletWorker=ok`, `apiWrites=ok`, `withdrawalDispatcher=critical`, one healthy worker, two stale workers, and permanent funding disabled.
- The withdrawal dispatcher reason was `gateway_unavailable`.
- A physical Android 13 device was connected, but its installed `com.neurax.uniride` package was version name 1.0.7, version code 120. The checked candidate metadata is version `1.0.7+125`.
- No operator Firebase credential or wallet-integrity keyring environment was available in the testing shell, so protected staging wallet, posting, ledger and operation evidence could not be inspected safely.

The checklist requires healthy deep readiness, the identified candidate build, and operator inspection capability before financial staging execution. No deployed retry or staging payment was attempted while those conditions were unmet.

## Required continuation

Before completing Test 3.3:

1. Restore `/health/deep` to HTTP 200, including dispatcher readiness and stale-worker cleanup.
2. Install the identified staging candidate build on the physical device and verify its staging Firebase project/API destination.
3. Provide operator Firebase inspection credentials without placing secrets in the evidence.
4. Use the controlled funded Student and active Driver fixtures, then recover one deployed retry through the app with the original request identity.
5. Retain the deployed before/after wallet fields, versions, operation ID, receipt, posting and both ledger rows before marking Test 3.3 certified.
