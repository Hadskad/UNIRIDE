# User-to-Driver Payment Load-Test Implementation

## Summary

Build a dedicated, repeatable staging certification suite around the existing authenticated `POST /wallet/pay-driver` flow.

The payment path is already atomically safe: Firebase authentication and role checks → wallet PIN verification → one Firestore transaction updating both wallets, receipt, payment operation, balanced posting, and two ledger rows → student receipt → driver Firestore listeners. The main scalability risk is contention on the shared driver wallet document when many students pay the same driver. Firestore automatically retries transaction contention, but sustained single-document updates can increase latency or fail, so transaction attempts and tail latency must be measured directly. [Firestore contention](https://firebase.google.com/docs/firestore/transaction-data-contention), [Firestore best practices](https://firebase.google.com/docs/firestore/best-practices)

The first campaign will be a three-run characterization of one exact release-candidate SHA. It can certify safety and reliability, but it will not claim a speed pass until you review the measured distributions and approve fixed latency SLOs for a subsequent certification run.

## Interfaces and Configuration

- Add a declarative QR-load profile, editable without changing test code, with these defaults:
  - `hotDriverConcurrentUsers: [6, 10, 15]`
  - `driverCount: 50`
  - `distributedUsersPerDriver: [6, 10]`
  - `paymentAmountsNgn: [50]`
  - `steadyRatePerSecond: 10`
  - `steadyDuration: 30m`
  - `observedDriverCount: 10`
  - `phaseGapSeconds: 60`
  - `requestTimeoutSeconds: 20`
  - `formalRuns: 3`
  - `mode: characterization | certification`
- Retain mandatory environment guards: exact staging URL/project confirmations, unique run ID, release SHA, fixture path, and configuration hash. Production URLs and projects must be rejected.
- Require at least 520 students and 50 drivers per clean run. Validate actor uniqueness, roles, active driver profiles, PINs, token freshness, opening balances, and sufficient funds before starting.
- Keep the public payment API response unchanged. Internally add non-persistent diagnostics to the payment-store result and structured logs:
  - Firestore transaction duration;
  - transaction callback invocation/retry count;
  - request ID and test phase;
  - pre-transaction/authentication duration;
  - success, idempotent recovery, contention failure, and total request duration.
- Never log PINs, bearer tokens, raw fixture secrets, or request IDs that embed user identifiers.

## Implementation Changes

### Test identities and funding

- Create a staging-only, fail-closed fixture orchestrator that:
  - provisions run-scoped student and driver identities through canonical wallet/profile logic;
  - configures student PINs through the real API;
  - creates active driver payment profiles;
  - funds students through Flutterwave test-mode and waits for normal verified wallet credits;
  - records authoritative opening balances, wallet versions, totals, held/fractional balances, and funding evidence.
- Prepare three isolated clean-run pools of 520 students and 50 drivers, plus a smaller separate fault-test pool.
- Generate short-lived Firebase credentials immediately before each run. Keep credential manifests under `load-tests/.secrets`; reports contain only hashed or synthetic actor references.
- Validate the funding budget from the configured payment assignment before execution. The default ₦5,000 opening balance must cover all ₦50 payments plus the server-authoritative ₦10 charge and a safety reserve.

### Deterministic k6 workload

- Add a modular QR-payment workload rather than overloading the current mixed-wallet script.
- Run these phases in order:
  1. One-payment smoke test and low-rate warm-up, retained but excluded from measured distributions.
  2. Six students paying one driver at a synchronized epoch.
  3. Ten students paying the same driver.
  4. Fifteen students paying the same driver.
  5. Fifty drivers each receiving six synchronized payments: exactly 300 requests.
  6. Fifty drivers each receiving ten synchronized payments: exactly 500 requests.
  7. Ten payments/second distributed across the 50 drivers for 30 minutes.
  8. Cooldown until requests, listeners, health checks, and integrity queues stabilize.
- Use one VU per burst payment with deterministic student/driver/request-ID assignment and a shared future rendezvous timestamp. Record request-start skew; reject the run if generator scheduling cannot place p95 within 100 ms or any request more than 250 ms from the target.
- Preallocate all VUs before measured phases. Any dropped iteration invalidates the run. Grafana recommends executor-specific scenario modelling and treats dropped iterations as either generator under-provisioning or system degradation. [k6 scenarios](https://grafana.com/docs/k6/latest/using-k6/scenarios/), [dropped iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/)
- Emit raw per-request timing data plus aggregate count, average, median, p90, p95, p99, and maximum, separated by phase and driver.
- Run the candidate three times in the expected Nigerian campus peak window, using isolated fixtures and no overlapping staging activity.

### Driver and physical-app observation

- Run authenticated Firebase client observers for ten fixed drivers using the same wallet-document and unified-activity queries as the app. Record only server-confirmed snapshots.
- Measure:
  - payment commit to authoritative driver-balance update;
  - payment commit to activity-listener delivery;
  - listener errors, disconnects, and reconnects;
  - final balance/version convergence.
- The current Home listener intentionally retains only the newest six activities. For the ten-payment wave, require the newest six to appear promptly and verify the other four through paginated history; database auditing remains authoritative for all ten.
- Use the exact staging Android release APK from the candidate SHA on one low-end and one typical supported phone. Do not add timing code to the app.
- Automate the installed release app with Appium UiAutomator2 and external monotonic timing:
  - 25 low-end-student → typical-driver samples on healthy Nigerian connectivity;
  - 25 samples with roles reversed;
  - repeat both directions under 250–400 ms RTT, 1–2 Mbps, 1–2% packet loss, and controlled brief disconnects;
  - total: 100 app observations per run.
- Capture Pay-confirmation to visible success, driver authoritative balance/activity visibility, and recovery timing. Synchronize and record clocks before and after each run. [Appium Android setup](https://appium.io/docs/en/latest/quickstart/), [Firestore real-time scaling](https://firebase.google.com/docs/firestore/real-time_queries_at_scale)

### Separate reliability campaign

Keep faults out of clean latency distributions.

- Run 30 commit-confirmed lost-response cases through the existing guarded QR proxy. Each client must recover the original transaction with the same `clientRequestId`.
- Run 30 controlled timeout/disconnect cases distributed across ten drivers. Every request must resolve to either the original successful receipt or a proven no-effect outcome; never create a replacement ID while status is uncertain.
- During a separate two-minute 10 payments/second phase, restart the staging API once. Account for every scheduled request after recovery and prove no transaction was duplicated.
- Repeat at least one lost-response case per physical device and network profile.
- After every fault group, run the complete financial audit before continuing.

## Audit, Evidence, and Gates

- Generate a deterministic expected-payment manifest before each run containing every request ID, student, driver, amount, fee, phase, and expected outcome.
- Extend the wallet load audit to compare the exact expected and actual sets and validate each payment:
  - successful operation and unique transaction ID;
  - correct student debit, driver credit, and ₦10 fee;
  - balanced integer-kobo posting;
  - one receipt and exactly two matching ledger rows;
  - immutable counterparty and pricing snapshots;
  - exact wallet balances, totals, versions, held and fractional balances;
  - no unexpected operations sharing the run prefix;
  - no duplicate or missing transaction, ledger, or posting references.
- Preserve a redacted evidence bundle per run: configuration and SHA, environment snapshot, raw k6 output, per-payment CSV, summaries, correlated server logs, transaction retry counts, driver-observer events, device timings, health/resource screenshots, fault-proxy evidence, and final audit.
- Abort or invalidate a clean run on any financial mismatch, dropped iteration, authentication failure, rate limit, unexpected non-2xx response, stale/degraded deep health, API restart, listener failure, or undrained integrity backlog.
- Safety and reliability gates are zero tolerance:
  - zero duplicate/missing/unbalanced money movements;
  - zero incorrect balances or overspends;
  - zero unrecovered ambiguous requests;
  - every same-ID retry returns the original result;
  - all clean-run payments succeed and all queues recover.
- Characterization reports speed without passing it: API, Firestore transaction, sender app, driver visibility, and recovery p50/p95/p99/max by phase and run.
- After the three characterization runs, present the distributions for your approval and freeze a latency-threshold configuration. Formal certification must rerun the same workload in `certification` mode; thresholds must not be relaxed after seeing certification results.

## Test Plan

- Unit-test configuration parsing, staging guards, fund-capacity calculations, deterministic actor assignment, exact 6/10/15 and 300/500 counts, unique request IDs, and invalid fixture rejection.
- Add audit tests proving detection of missing receipts, duplicate transactions, incorrect fees, unbalanced postings, wrong wallet versions, unexpected requests, and stale opening balances.
- Add Firestore-emulator concurrency coverage for 6, 10, and 15 distinct students paying one driver, while retaining the existing idempotency and overspending races.
- Test observability without changing the established successful-payment cost of five reads/six writes, or six reads/seven writes when PIN-failure cleanup is required.
- Run a local/mock smoke, then one staging canary, before allocating and funding the full actor pools.
- Verify the dedicated load generator remains unsaturated and outside Render/Firebase infrastructure; generator bottlenecks invalidate results.

## Assumptions

- The existing repository launch forecast of ten QR payments/second is the default steady rate; future tests change configuration, not code.
- The first campaign tests only the frozen candidate SHA, as selected, and is not a baseline-versus-candidate comparison.
- Staging must match production’s API/worker plan, region, runtime, instance count, Firestore rules/indexes, flags, and release SHA; secrets, Firebase project, provider mode, and test users remain isolated.
- No production load testing is permitted.
- The unrelated local modification to `project_docs/DigiCamp-pilot.md` must be preserved and excluded from implementation changes.
