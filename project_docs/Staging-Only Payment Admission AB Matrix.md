# Staging-Only Payment Admission A/B Matrix

## Summary

Implement a reproducible A/B campaign that determines whether 300 and 500 simultaneous payments are constrained by cold connections, the source network, Render admission, API instance capacity, or payment processing.

:codex-annotation{index="1" id="bb99f375-ad62-48c6-83ac-b1902cfd864d"}

- Test only `https://uniride-api-staging.onrender.com` and Firebase project `uniride-staging`.
- Make no production API, mobile, database-schema, worker, deployment-manifest, or runtime-code changes.
- Preserve the existing `POST /wallet/pay-driver` body using `driverId`.
- Compare cold requests against connections warmed through authenticated `GET /payments/driver-profile/:driverId`.
- Use the laptop and an ephemeral Frankfurt cloud VM.
- Compare one staging API instance against two; test three only if two fails.
- Scale the existing staging API manually. Never scale or contact production.
- Use three valid repetitions per matrix cell and all 50 driver observers.
- Characterize p50/p90/p95/p99/max before freezing tighter rollout SLOs.

## Implementation Changes

### Campaign harness

Add a dedicated A/B profile and guarded runner alongside the existing connection-admission suite.

The editable profile will freeze:

- Loads: `300` and `500`.
- Modes: `cold` and `warm`.
- Topologies: `laptop-single` and `laptop-cloud-split`.
- Repetitions: `3`.
- API instance stages: `1`, `2`, and conditional `3`.
- Payment amount: ₦50 plus the current ₦10 service charge.
- Client deadline: 20 seconds.
- Warm-up spread: 30 seconds; settle time: 5 seconds.
- Inter-cell cooldown: at least 60 seconds and three consecutive clean deep-health checks.
- Burst precision: p95 start skew ≤100 ms and maximum ≤250 ms.
- Generator clock offset: ≤25 ms.
- Warm reuse validity: every profile lookup succeeds and at least 99% of payment requests report zero TCP-connect and TLS-handshake time.

Expose guarded commands for:

1. Importing, revalidating, refreshing, and selectively replenishing an existing staging fixture pool.
2. Generating immutable cell plans and exact expected-payment manifests.
3. Running an individual local or remote shard.
4. Coordinating the laptop and VM at one absolute UTC epoch.
5. Collecting Render evidence.
6. Auditing a cell and consolidating the campaign.
7. Verifying that staging was restored to one API instance.

Every entry point must independently reject:

- Any non-staging URL, Firebase project, release environment, or Render service.
- A missing or mismatched full release SHA/profile hash.
- A production service ID or production hostname.
- Reused evidence directories, stale tokens, insufficient balances, missing expected manifests, or invalid clock synchronization.

Treat fixture identity and campaign identity as separate concepts. The existing
actors retain `fixturePoolId: morning`, while every A/B campaign receives a new
`campaignId`, release SHA, profile hash, expected-payment set, and evidence
directory. Load-test validation must no longer require an existing actor UID to
contain the new campaign ID. This change is confined to load-test tooling.

### Accurate traffic generation

- Cold cells perform no prior request from the measured VU before `POST /wallet/pay-driver`.
- Warm cells have each VU fetch and validate its assigned driver profile, retain that VU’s connection, wait for the shared epoch, and submit payment.
- Single-source cells run all 300/500 payments from the laptop.
- Split cells deterministically assign:
  - 3 of each driver’s 6 students to each generator.
  - 5 of each driver’s 10 students to each generator.
- Global sequence numbers remain unique across stages, modes, topologies, repetitions, and any permitted harness rerun.
- Keep the existing recognizable `distributed_6` and `distributed_10` request-ID phases so current server logging continues to identify load-test payments without runtime changes.
- Emit per-request transport timing, status, k6 error/error code, protocol, TLS version, response validation, client request ID, and `Rndr-Id` where available.
- Alternate cell ordering with a recorded deterministic seed to reduce time/order bias.

### Fixtures, observers, and evidence

- Reuse the existing `morning` pool of 520 staging students and 50 staging drivers. Do not create another full actor pool.
- Preserve the original `morning` fixture manifest and its prior evidence unchanged. Create a new campaign snapshot containing fresh hashes and opening state.
- Reauthenticate every actor immediately before the campaign and write fresh short-lived tokens only to the new secret campaign snapshot.
- Revalidate every actor's staging-project identity, role, wallet, PIN state, driver profile, integrity state, and absence of unresolved payment attempts. Provision a replacement only when an existing actor is missing or fails validation.
- Calculate required funds per student from the exact immutable campaign manifest. Include the ₦1,000 untouched reserve and enough allowance for one replacement execution of any harness-invalid cell.
- Read each student's current authoritative balance after the earlier load test and top up only the deficit. Under the frozen maximum matrix, the calculated ceiling remains ₦10,000 per student; this is a ceiling, not a blanket funding amount.
- Give the VM only its minimal fixture shard.
- Encrypt the shard with AES-256-GCM, transfer it over SSH, pass the key through an environment variable, decrypt into a permission-restricted temporary directory, and delete it in `finally`.
- Destroy the Frankfurt VM after evidence is copied and verified.
- Run Firestore wallet/activity observers for all 50 drivers for every payment cell. Validate against that cell’s expected IDs rather than transaction-count prefixes.
- Store raw results, summaries, expected manifests, audits, observer output, hashes, and platform evidence under ignored `load-tests/results/` directories; never log tokens, PINs, passwords, API keys, or decrypted fixtures.

Use a read-only Render API key to capture exact-window:

- Instance count and instance identities.
- CPU and memory.
- HTTP request count and latency.
- Service events, restarts, and scaling events.
- Request/application logs filtered to the campaign request IDs.

The harness may read Render state but must not deploy or scale services. Render supports manual multi-instance scaling and load-balances public traffic across instances; read-only keys can retrieve monitoring evidence. [Render scaling](https://render.com/docs/scaling), [Render API-key permissions](https://render.com/docs/api-keys).

## Campaign Procedure

1. Verify the candidate SHA is deployed to staging; run unit tests, k6 inspection, staging identity checks, deep health, clock checks, and targeted 300/500 loopback validation on both generators.
2. Import the existing `morning` fixture pool, refresh credentials, reject or replace invalid actors, capture fresh authoritative opening state, calculate per-student funding requirements, and replenish only verified deficits through the normal staging test-mode funding path.
3. Generate a new immutable campaign snapshot and expected-payment manifests without modifying the original fixture or previous load-test evidence.
4. Confirm the staging API has exactly one instance for at least three consecutive 30-second samples.
5. At one instance, run:
   - Independent full transport matrices from laptop and cloud to locate the admission knee.
   - Coordinated 300/500 cold and warm transport cells.
   - Single-source and split-source real-payment cells for 300/500, cold/warm, three repetitions.
6. Manually scale only `uniride-api-staging` to two instances. Wait for stable instance-count evidence, clean deep health, and both instances to become observable.
7. Repeat the coordinated transport and complete real-payment matrix.
8. Scale to three instances only when two instances fail an admission, immediate-completion, or latency-deadline gate while every financial safety audit remains clean.
9. Abort immediately on any safety/integrity violation; do not increase load or rerun to obtain a pass.
10. A harness-invalid cell may be repeated once with new IDs only after its financial effects are audited and staging is healthy.
11. After every cell, wait for outstanding handlers to settle, reconcile unknown client outcomes, audit authoritative database state, and fail closed before continuing.
12. In every completion or abort path, manually restore staging to one instance and run the machine-verifiable rollback check. Production remains untouched throughout.

## Acceptance, Analysis, and Tests

A cell is valid only when both generators are ready before the epoch, clock/skew gates pass, expected iterations are complete, evidence hashes reconcile, and the warm condition proves connection reuse.

A payment cell passes when:

- 100% of connections are admitted.
- 100% return a correct HTTP 200 receipt within 20 seconds.
- There are no dropped iterations, transport failures, timeouts, HTTP failures, or ambiguous client outcomes.
- Each expected request produces exactly one payment operation, receipt, student debit, driver credit, and balanced ledger posting.
- There are no duplicate or unexpected operations and all opening/closing wallet totals reconcile.
- Every driver’s expected payments become visible through its server-backed wallet/activity observations.
- p50/p90/p95/p99/max and 95% confidence intervals are reported, without inventing tighter certification SLOs during characterization.

Interpretation must be evidence-driven:

- Cold fails and warm consistently passes at the same topology/capacity → connection preparation/reuse is a viable client-design fix.
- Laptop fails while the Frankfurt generator succeeds → source OS/network/NAT is implicated.
- Single-source fails while split-source passes → shared-source/NAT concentration is implicated.
- One instance fails and two pass → horizontal API scaling is the verified capacity fix.
- Admission succeeds but requests exceed 20 seconds → API/Firestore processing is the bottleneck.
- Pre-HTTP failures persist across sources and instance counts → escalate to Render edge/ingress investigation; repeat one short cell with narrowly filtered packet capture.
- Three instances still fail → do not recommend production scaling based on this experiment; investigate edge limits, vertical capacity, and backend contention separately.

Automated verification must cover:

- Reuse of an existing fixture pool with a distinct campaign ID, including rejection of cross-project actors and preservation of prior evidence.
- Fresh-token generation, authoritative opening-state capture, per-student funding calculations, deficit-only replenishment, and replacement of invalid actors only.
- Exact shard partitioning and per-driver 3+3 / 5+5 distribution.
- Unique IDs and expected-manifest generation.
- Cold/warm connection semantics and reuse measurement.
- Encryption round-trip, secret redaction, cleanup, and evidence hashes.
- Production-target rejection and staging service identity verification.
- Conditional scale-stage logic and mandatory rollback verification.
- Audit behavior for success, late commit, duplicate, missing, and unexpected payment states.
- Multi-generator evidence merging, confidence intervals, and skew reconciliation.
- Full server tests, load-test tests, k6 inspection, `git diff --check`, and a final assertion that no production runtime or production deployment file changed.

## Assumptions Locked

- The existing `morning` pool is reused; a new 520-student/50-driver pool is not provisioned unless individual invalid actors require replacement.
- Old tokens and recorded opening balances are never trusted as current state; the campaign refreshes credentials and captures a new baseline.
- Funding is deficit-only against exact per-student requirements, with ₦10,000 as the frozen worst-case ceiling rather than an automatic top-up target.
- The payment body intentionally remains `driverId`, per your decision.
- Warm connections use driver-profile lookup.
- The cloud generator is an ephemeral Frankfurt VM.
- Minimal staging fixture shards may be encrypted, transferred, and destroyed.
- Render evidence is collected with a read-only key.
- All 50 drivers are observed.
- No other staging test overlaps the campaign.
- Physical-device and degraded-network testing remain separate.
- Existing unrelated worktree changes are preserved and not edited.
