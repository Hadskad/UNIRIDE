# DigiCamp wallet production readiness testing

This is the testing checklist for the wallet launch, balance integrity/reconciliation, and integer-kobo implementations. Run it in order against one identified release candidate. A test passes only with retained evidence. Earlier local test results are useful evidence, but do not prove that the deployed release works.

**Load tests are required only in Tests 13 and 14.** When you reach either, return so we can prepare the fixtures, measurement, fault injection and audit for that run. Do not start an unprepared load test.

## Before starting

Record the candidate commit, app build, environment settings, test date and test account IDs. Commit the intended changes before certification so every deployed component is traceable. Keep credentials and identity information out of test reports.

Use `uniride-staging`, the staging API/worker, test users, verified test beneficiary accounts and Flutterwave test credentials. Obtain operator Firebase credentials for inspection and close commands. In the last audit, staging returned HTTP 503 with `suspend-by-user`, and local Firebase credentials were absent. Resolve those prerequisites first; they have not been verified again by creating this checklist.

Deploy the candidate once for Tests 2–14. For a component already deployed, verify its revision and configuration instead of redeploying it unnecessarily:

1. **Firestore:** deploy rules and indexes to staging and wait for required indexes and TTL policies to become ready:
   ```powershell
   firebase deploy --project staging --only firestore:rules,firestore:indexes
   ```
2. **Secrets:** configure the staging wallet integrity keyring on API, worker and provisioning Functions. Use the same staging signing contract/keyring, with keys separate from production. Configure bank-account encryption, provider credentials, webhook secrets and gateway authentication using the existing runbooks. Do not copy production secrets.
3. **Functions:** deploy the candidate Functions, including Student/Driver provisioning and `queueWalletIntegrityVerification`:
   ```powershell
   firebase deploy --project staging --only functions
   ```
4. **Gateway:** prepare a separate staging Fly app, volume and configuration with sandbox provider endpoints. The checked-in `payout-gateway/fly.toml` names `digicamp-payout-service` and points at live Flutterwave. **Do not use it unchanged for staging faults or load.** Verify the staging gateway's actual provider destination, egress allowlist, durable journal and callback URL.
5. **Render:** deploy the candidate to `uniride-api-staging` and `uniride-wallet-worker-staging`. Start with `WALLET_SPENDING_PAUSED=true`. Enable async withdrawal dispatch/job processing and configure the isolated staging gateway. Keep API/worker settings and capacity representative of production. Confirm `/health`, `/health/deep`, gateway `/healthz`, and authenticated `/admin/withdrawals/health` are healthy; check worker and verifier heartbeats, not just process health.
6. **Clients:** deploy the candidate admin console against staging. Install a staging app build on a supported physical device. For Android:
   ```powershell
   flutter build apk --release --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com
   ```
   Verify the app actually uses the staging Firebase project and staging API. For other launch platforms, use their staging Firebase configuration and equivalent release build.
7. **Provider:** configure the staging webhook and confirm delivery/retries. Before enabling permanent funding, resolve the V3/V4 credential arrangement and activation prerequisites in the [funding runbook](Permanent_Funding_Account_Production_Runbook.md). Set approved daily/monthly limits; enable activation only on staging for its tests. Keep `hold_all` off for normal-credit tests.
8. Once readiness is confirmed, set `WALLET_SPENDING_PAUSED=false` on staging API and worker for normal payment tests. Use new run-scoped accounts and fund them through the supported test funding flow. Do not seed spendable balances by editing Firestore.

For every financial scenario below, retain the before/after available, held and fractional balances, wallet versions, operation/provider IDs, receipt, and linked posting/ledger rows. Check exact integer-kobo debits equal credits, quoted fees are correct, and the wallet changes agree with the posting. A duplicate must not create another financial version, posting or external transfer.

## 1. Automated correctness and access-control gate(DONE)

**Deploy first:** nothing. Use the candidate source and locked dependencies. **Load test: No.**

1. Run the repository's **Server CI** workflow on the candidate commit. Its server, Functions, gateway and Firestore emulator jobs must all pass. It uses Node 22 for server/Functions, Node 24 for the gateway, Java 21 and Firebase CLI 15.34.0. If running the emulator locally, use that pinned CLI rather than an older global installation.
2. From the repository root, run:
   ```powershell
   flutter pub get
   flutter analyze
   flutter test test/features/wallet test/services/student_qr_payment_service_test.dart test/services/wallet_funding_service_test.dart
   ```
3. In `functions`, run `npm ci` and `npm audit --omit=dev --audit-level=high`. In the sibling `digicamp-admin-console`, run `npm ci`, `npm run lint`, and `npm run build`.
4. Review the relevant test output, not only the final process exit: money parsing/overflow, half-kobo ties and aggregate fees; raw funding limits and over/underpayments; simultaneous credits/debits; duplicate/lost-response handling; deferred success/reversal evidence; forfeiture/restoration; invalid/copied/old seals; missing ledger history; repair races; key rotation; and competing close adjustments must execute. Emulator cases skipped in the normal server suite must run in the emulator job.

**Pass:** no failing required check, unsafe money conversion, unbalanced posting, duplicate credit/transfer or security-rule bypass. QR assertions remain **5 reads/6 writes**, or **6 reads/7 writes with PIN cleanup**. Review unrelated analyzer/lint findings rather than silently ignoring them. This gate covers synthetic malformed provider responses and destructive ledger-corruption cases; do not repeat those against real provider records.

## 2. Deployed provisioning and permissions

**Deploy first:** complete the staging setup above. **Load test: No.**

1. Create a new Student through profile completion and a new Driver through the supported registration/approval flow. Check each gets a sealed zero wallet at version zero and its provisioning witness. Restart the app and confirm zero is displayed correctly. (DONE)
2. Using an ordinary test user's Firebase credentials, attempt direct writes to wallet balances, ledger, canonical postings, provider claims, integrity records and close records. Test reading another user's wallet/receipt and calling an admin funding/payout operation.
3. Confirm the admin console offers automated payouts only and retired manual-payout/bank-management routes remain absent. The route-removal assertions are in `server/test/server-wiring.test.js`.

**Pass:** provisioning works through both Functions/API writers without a seal mismatch; forbidden operations are denied without financial changes. A missing wallet is shown as setup incomplete, not silently recreated with money lost.

## 3. QR payment, retry and competing spending

**Deploy first:** staging API, app, provisioning and worker from setup; valid funded Student and active Driver QR profile. **Load test: No; speed certification is Test 13.**

1. Pay the Driver from the app. Compare the quote, both balances, fee and receipt with the committed QR posting and both per-user ledger rows.(DONE)
2. With a controlled test proxy, drop the successful response **after confirming the server committed**. Reopen/reconnect the app and recover the same payment. Do not create a new request ID to retry it.(DONE)
3. Submit the same request concurrently twice, then two distinct payments whose combined debit exceeds the Student's funds. Use the concurrent integration tests in Test 1 for deterministic scheduling; inspect one deployed retry through the app as well.(DONE)
4. Start a Driver withdrawal and make another QR payment to that Driver while it is processing. Confirm incoming earnings remain available and the original withdrawal hold remains exact.

**Pass:** one effect per request, no overspending, both users see the correct result, and a lost response recovers the original receipt. The payment receipt does not wait for background verification, close or provider settlement.

## 4. Funding through every enabled rail

**Deploy first:** staging app/admin, webhook, API/worker and test provider configuration. Permanent funding also needs its enabled/approved activation configuration. **Load test: No here; capacity is Test 14.**

1. Complete one hosted checkout, one native one-time bank transfer and one permanent-account deposit. Verify the provider independently, then compare principal, DigiCamp fee, provider fee, credit, carry, claim, receipt and posting. Check both app and admin displays.
2. Request one amount and pay a different valid amount through each one-time rail. Hosted overpayment within the limit credits actual verified principal; hosted underpayment enters review. Native funding retains its actual-principal policy. Confirm the requested amount remains separately recorded.
3. Where supported by the sandbox, make fractional deposits across different rails into the same wallet. With no DigiCamp funding fee and zero starting carry, ₦1,000.75 followed by ₦1,000.50 adds ₦2,001 spendable and leaves 25 kobo. Otherwise calculate expectations from the configured fees. Check that carry is visible and retries do not move it again.
4. Redeliver a real test webhook and manually verify the same payment concurrently. Temporarily disable webhook delivery for another payment, then confirm the reconciliation scan recovers it after delivery is restored.
5. Exercise one genuine review case and its authenticated, reasoned approval/reverification. Invalid or conflicting provider money must remain blocked. The half-kobo, zero-credit, overflow, malformed-fee and exact-limit cases that the provider cannot generate are covered by Test 1's provider stubs—not fabricated provider transactions.

**Pass:** one credit/claim/posting, exact carry shared across rails, no fallback from zero credit to the requested amount, correct limits, and no reliance on an unverified webhook amount. Provider fees are distinct and not recorded twice.

## 5. Automated withdrawal lifecycle

**Deploy first:** isolated staging gateway with durable journal, healthy async dispatcher, test provider balance and verified test beneficiary. **Load test: No here; capacity is Test 14.**

1. Request an allowed withdrawal, starting with the configured minimum. Check API acceptance returns `202`, exact gross funds move from available to held, and the durable job/attempt exists before dispatch.
2. Observe dispatch, verification and success. Compare provider beneficiary amount with the original quote; check held funds clear and fees post once. Retry the request and redeliver its webhook.
3. Use provider test controls or the controlled fault harness for a verified terminal failure, prolonged pending/unknown outcome and a reversal after success. The synthetic cases already execute in Test 1. Confirm free-window and charged-window fee calculations through that suite; use the original posted fee for returns.
4. Stop the gateway before accepting another request. Confirm the API fails closed when readiness is unavailable. For an already accepted job, interrupt/restart the worker and observe recovery using its original identity.

**Pass:** no duplicate provider transfer; a verified failure returns the original gross hold once; late reversal returns the original amounts once; unknown outcome keeps money held. No direct-provider fallback or manual payout path bypasses the gateway journal.

## 6. Immediate integrity protection and safe repair

**Deploy first:** staging integrity trigger/worker, app and sealed funded canary wallets. **Load test: No.**

1. On an otherwise idle staging fixture, stop the worker so repair cannot hide the failure before observation. Save the wallet's sealed fields. Change only `availableBalance` in the staging Firestore console, then attempt a new payment. Repeat with a missing seal and a seal copied from another canary.
2. Confirm `WALLET_INTEGRITY_HOLD` and no new debit/posting. Check an already committed receipt remains recoverable. Resume the worker and inspect `wallet_integrity_cases`, `wallet_integrity_audit` and the checkpoint: complete, unambiguous history should repair and reopen automatically, without a new financial version.
3. For an older-valid-wallet test, save its sealed fields, make another legitimate payment, pause spending on API/worker, then restore only the older sealed fields while retaining current ledger history. Run the verifier and confirm it detects the newer ledger head. Reopen spending only after the correct projection is restored.

**Pass:** bad seals block immediately; proven repairs restore the ledger-derived values; missing/conflicting history remains held. An older valid seal is a background-verifier case, not an immediate HMAC failure. Never demonstrate rollback safety by spending the stale balance.

## 7. Queue delivery, worker restart and deferred provider outcomes

**Deploy first:** staging wallet-change trigger and integrity/provider workers. **Load test: No here; backlog under traffic is covered in Tests 13–14.**

1. Make a legitimate wallet change and observe its queue entry, checkpoint advancement and verification time. Target completion within 60 seconds.
2. Stop the worker with queued work, allow its existing lease to expire, then restart it. For a dropped-event drill, stop the worker, make a change, wait for its trigger observation, delete **only that canary's operational queue document**, and restart the worker. Confirm the bounded sweep recovers the missed observation; record completion time and sweep cursor.
3. Hold another canary using Test 6's seal mismatch. While held, confirm a test funding outcome and a test payout outcome. Check `wallet_integrity_provider_evidence` retains them. Resume repair/processing and retry their confirmations.
4. Confirm Test 1's deterministic case where payout success and reversal both arrive during one hold retains separate decimal evidence for each outcome.

**Pass:** no dropped outcome or duplicate application, expired leases recover, and checkpoints advance through new versions. A repair racing a new payment retries instead of overwriting it. Sweep recovery and queue lag must also meet the measured launch-scale target in Test 13.

## 8. Fractional funds during account deletion

**Deploy first:** staging deletion flow, permanent funding and provider reconciliation. Use disposable accounts. **Load test: No.**

1. Create a fractional remainder through verified funding and spend/withdraw completed naira. Request deletion: require explicit forfeiture consent for the remaining kobo. Check the forfeiture posting, wallet version and deletion fence.
2. During an active deletion, arrange a verified deposit using the controlled late-charge test. Confirm deletion cancels, the original carry is restored, the charge credits once or enters review, and authentication/profile state remains intact.
3. Verify no deletion completes while a known deposit is unresolved or retained behind an integrity hold. Confirm a post-finalization late charge remains in operator review and does not reopen a purged account.

**Pass:** forfeiture/restoration balance exactly; no funds disappear, no duplicate restoration, and deletion cannot bypass pending financial obligations. Use Test 1 for deterministic transaction races; obtain provider evidence for its actual late-settlement behavior.

## 9. Wallet key rotation and database restore

**Deploy first:** staging key management, backups and verifier tools. **Load test: No.**

1. Publish a second wallet verification key to every writer and verifier while the old key remains active. Then switch the active key. Make a payment and let the worker reseal older canaries. Run from `server` with staging operator credentials/keyring:
   ```powershell
   npm run wallet:integrity -- --project uniride-staging --check-key-retirement
   ```
2. On an isolated restore target, pause spending, stop provider submissions and restore a consistent cut: wallets, postings, ledger, witnesses, claims, checkpoints, close/rounding state and retained provider work. Use the correct seal domain; a different Firebase project is not interchangeable without a deliberately prepared fixture.
3. With the pause also set in the operator shell, run:
   ```powershell
   npm run wallet:integrity -- --project <confirmed-restore-project> --verify-restore
   ```
   Compare restored activity with independent provider/bank evidence and complete the close before reopening.

**Pass:** no key is retired while still required; rotation changes no financial version; restored balances replay correctly; unknown provider outcomes stay held. Restoring both wallet and history to the same old cut requires external evidence—the seal alone cannot detect it. See the [integrity runbook](../docs/wallet-integrity-runbook.md).

## 10. Two consecutive closes, late evidence and rounding

**Deploy first:** candidate operator CLI, Firestore indexes, credentials and actual provider/bank evidence for two completed Lagos dates. **Load test: No here; representative close work must also run during Test 13.**

1. Collect each rail's provider transactions, payouts/reversals, fees, settlements, treasury movements and closing balances. Separate receipt of a deposit from later bank settlement. Build the evidence JSON using the [daily close runbook](../docs/wallet-daily-close-runbook.md).
2. Preview from `server`:
   ```powershell
   npm run wallet:close -- --project uniride-staging --date YYYY-MM-DD --evidence <close.json>
   ```
   Compare liabilities, clearing and bank balances. Commit only the reviewed preview, using its exact `previewId` and `asOf` with the runbook's commit command. Submit it again to prove idempotency.
3. Carry a documented timing difference/open case into the next date. Record a late entry for the earlier date, resolve the case using evidence, and run the next close. Check late adjustments and `scanned` counts: it should read new/outstanding work, not all history again.
4. With a deliberate unmatched amount, confirm no verified checkpoint advance. For rounding, carry a sub-kobo residual across dates, reject an unsupported correction, and post one supported whole-kobo correction. Test 1 covers competing previews and duplicate submissions. Check the adjustment affects clearing and rounding gain/loss, never user balances.

**Pass:** exact matches or explicitly owned timing cases, no silent balancing, no duplicated settlement/fee, and repeat commits are safe. A close does not rebuild or edit user balances. Sandbox exports prove mechanics; if sandbox cannot produce bank-settlement evidence, leave that portion pending for a controlled treasury canary before public activation—do not fabricate a bank statement.

## 11. Gateway volume loss and old-backup recovery

**Deploy first:** isolated staging gateway/volume, off-volume backup, stable journal HMAC key and working provider lookup. **Load test: No; this is a controlled recovery drill.**

1. Follow the [gateway recovery runbook](../docs/withdrawal-production-runbook.md#recover-after-gateway-journal-or-volume-loss). Create a consistent protected backup, then submit a test withdrawal and interrupt processing after provider submission but before its result is saved.
2. Set `WITHDRAWALS_ENABLED=false` on API and `PAYOUT_SUBMISSIONS_PAUSED=true` on worker/gateway. Keep transfer retrieval available. Restore the **older** backup onto a replacement staging volume.
3. Recover the original transfer by its provider reference and reverify it through the supported admin operation. Repeat with a provider outcome that remains unknown.
4. Resume submissions only after signed readiness, dispatcher health and identity checks pass. Observe accepted work draining before accepting new requests.

**Pass:** an old backup missing an operation cannot resend it; confirmed outcomes finalize once; unknown outcomes retain their holds/cases; verified failure is required before returning money. A same-volume restart is not evidence of replacement-volume recovery.

## 12. Alert delivery and incident switches

**Deploy first:** actual staging alert routing and an operator destination, not just dashboards/logging. **Load test: No here; latency/backlog alerts must also work during Tests 13–14.**

1. Pause the staging worker, make a canary wallet change and wait for its trigger queue entry. In that **operational queue document only**, set `dueAt` ten minutes ahead; leave its genuine `firstPendingAt` unchanged. Resume the worker without changing the canary again. Observe the 60-second lag warning and five-minute page while the worker remains alive. Set `dueAt` back to now and confirm processing/recovery. Separately stop the worker and prove the external missing-heartbeat alert: a stopped worker cannot emit its own lag warning.
2. Trigger gateway/dispatcher readiness failure, aged payout work, an ambiguous transfer, an integrity case and an unmatched close item. Check that the configured alert actually reaches the operator and can be acknowledged.
3. Exercise wallet spending pause, withdrawal admission disable and payout submission pause separately. Confirm new actions stop as intended while existing receipts remain accessible and permitted verification/recovery continues.

**Pass:** real delivery, correct affected service/case/reference, recorded acknowledgment and recovery. During verifier lag alone, valid sealed wallets can continue spending; an invalid wallet remains blocked. Manual dashboard polling by itself does not meet the alert-delivery gate.

## 13. QR speed and background-verifier capacity

**Deploy first:** functional Tests 1–12 passed; exact pre-change baseline and candidate identified; matching staging capacity/settings and physical-device/network conditions. Prepare safe dataset isolation for each build. Current load scripts pin `uniride-staging`; do not bypass their guards or alternate incompatible writers over the same funded wallets. **Load test: REQUIRED. Return here to prepare it.**

Run these paired baseline/candidate workloads, three pairs per profile, alternating build order:

| Profile | Traffic |
| --- | --- |
| Distributed | 10 QR payments/second across Drivers, 30 minutes |
| Concentrated | 10/second overall, up to 3/second to one Driver, 30 minutes |
| Headroom | 20/second for 30 minutes |
| Spike | 50/second for 3 minutes, then observe recovery |
| Mixed | 10 QR/second plus 10 top-ups/minute, 5 payouts/minute and a busiest-Driver withdrawal, 30 minutes |

Keep verification active and run a representative, nonempty completed-day close during candidate traffic. Prepare realistic wallet counts and older wallet histories/checkpoints before the run; record the scale certified. Measure new-posting replay, verification lag, sweep completion, queue age, Firestore retries/contention and service resources. A test with only a few fresh wallets does not establish long-term verifier capacity.

Capture API receipt latency and app final-confirmation-to-visible-receipt latency separately. Retain at least 100 device observations per run and the raw k6 reports. Use `load-tests/compare-qr-latency.cjs` as described in the [load runbook](../load-tests/README.md#qr-mixed-wallet-and-payout-certification).

**Pass:** candidate p95/p99 at or below baseline for both API and app, no increased terminal failures, unchanged QR operation counts, verifier meeting its 60-second target, and recoverable backlogs. An inconclusive comparison does not certify speed. Stop on incorrect money, duplicate transfers or sustained unhealthy/undraining queues. Preserve run logs and financial audits.

## 14. Funding/payout capacity, soak and outage recovery

**Deploy first:** Test 13's prepared staging setup, enough independent funded actors/verified beneficiaries, and provider test capacity. **Load test: REQUIRED. Return here to prepare it.**

1. Reuse Test 13's mixed traffic; do not repeat it without a new purpose. Include worker/gateway interruptions followed by recovery. Account for every accepted job as terminal or legitimately held with an operator case.
2. Run the separate native funding smoke/certification profile in the [funding load runbook](../load-tests/README.md): launch 10 completed top-ups/minute, 3× certification at 30/minute, 5× spike at 50/minute, and a one-hour soak at launch rate. Exercise hosted and permanent funding separately at their intended launch shares; agree those shares before preparing fixtures. The native script does not certify the other rails.
3. Record provider response time and account limits separately from API latency and worker queue age. A provider `429` blocks end-to-end certification and needs provider-capacity resolution; it is not proof of an application capacity bug.
4. Allow up to five minutes for the fault-free workload's queues to drain, then run the run-scoped funding and wallet financial audits from the load runbook. Failure to drain blocks certification. Compare every intent/payment/payout with its actual opening balance, posting, fees, final balance, remainder and provider reference. Unknown outcomes deliberately introduced in fault drills must remain explicitly held and owned, rather than being forced to settle for this deadline.

**Pass:** zero financial discrepancies, overspends, missing/duplicate postings or external transfers; all workload counts accounted for; no dropped iterations, unexpected reviews or failed/auth/rate-limited requests in fault-free certification. Fault drills must recover without resubmission or premature release. Native-funding p95/p99 limits are: initiation **2s/5s**, manual verification **10s/12s**, status read **500ms/1s**, confirmation-to-credit **15s/30s**, initiation-to-credit **45s/90s**. Require the runbook's >99% completed-flow success gate and resource/backlog recovery. Retain both load and financial-audit reports.

## 15. Production preflight before public activation

**Deploy first:** passing staging certification and an identified candidate; then deploy the coordinated production release with spending/submissions paused and production-specific secrets. **Load test: No. Do not load-test production.**

1. Before creating production financial history, verify the empty-start assumption from `server` with production operator credentials and `WALLET_SPENDING_PAUSED=true` also set in the operator shell:
   ```powershell
   npm run wallet:integrity -- --project uniride-142c3 --check-empty
   ```
   Stop if history/funded wallets/open cases exist. Preserve them and revise cutover; do not clear them to make the command pass.
2. Verify deployed revisions, ready indexes, provisioning/trigger region, matching keyrings/signing contract, production provider arrangement/webhook, gateway egress and journal, worker heartbeats, restore access and alert routing. Remove/drain incompatible old writers.
3. If actual settlement/bank evidence could not be obtained in staging, complete the controlled treasury-only canary and close before public activation. Perform the empty-start check **before** that canary; its financial history must then be retained.
4. Save a release record with pass/fail for Tests 1–15, deployed revisions/configuration, load comparison, financial audits, closes, restore evidence and alert acknowledgment. Only then open the approved rails. Once postings exist, recover by pausing and fixing forward with a compatible build.

**Pass:** no unresolved safety, latency, reconciliation or recovery gate. The release is certified only for the traffic, wallet/history scale, platforms and rails actually tested.
