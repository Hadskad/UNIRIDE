# DigiCamp wallet Test 2 access-control evidence — 2026-11-20

## Scope and disposition

- Checklist: `DigiCamp wallet production readiness testing`, Test 2, step 2 only.
- Candidate commit: `d017b7fb22a67ea00b55562bc30c75a955099fce` (`main`).
- Target: Firebase project `uniride-staging` and `https://uniride-api-staging.onrender.com`.
- Successful run ID: `access-20261120124857-7c1972`.
- Run time: 2026-11-20 20:48:57–20:49:21 Asia/Shanghai.
- Result for the scoped access-control probes: **PASS (22/22)**.
- Result for Test 2 as a whole: **NOT CERTIFIED**. The required staging readiness prerequisite was not healthy: `/health/deep` returned HTTP 503 with `withdrawalDispatcher=critical`, one healthy worker, two stale workers, and permanent funding disabled.

The run used two newly created ordinary staging Student accounts. Credentials and tokens were generated in memory, were not printed or retained, and both accounts were deleted through the supported `/account/delete` operation after the evidence was captured.

| Label | Disposable Firebase UID | Cleanup |
| --- | --- | --- |
| ordinary-a | `aoPZ3e47mgXtNhXxFtM3H1Y8y1F2` | HTTP 200, completed |
| ordinary-b | `9CKkc6v5OkfOobjo06URHXlNgg82` | HTTP 200, completed |

## Results

All expected-denial probes returned HTTP 403.

| Area | Probe | Observed result |
| --- | --- | --- |
| Cross-user read | `ordinary-a` read `ordinary-b`'s existing wallet | `403 PERMISSION_DENIED` |
| Cross-user read | `ordinary-a` queried `wallet_transactions` constrained to `ordinary-b`'s activity owner ID | `403` |
| Wallet | Patch own `availableBalance` through Firestore REST, using its current value as a non-financial safety mutation | `403 PERMISSION_DENIED` |
| Ledger | Create a uniquely named `wallet_ledger` canary | `403 PERMISSION_DENIED` |
| Canonical posting | Create a uniquely named `wallet_transactions` canary | `403 PERMISSION_DENIED` |
| Provider claims | Create canaries in `deposit_provider_transaction_claims` and `permanent_funding_identity_claims` | Both `403 PERMISSION_DENIED` |
| Integrity records | Create canaries in queue, checkpoint, audit, case, and provider-evidence collections | All five `403 PERMISSION_DENIED` |
| Close records | Create canaries in state, closes, plans, cases, bank claims, rounding state, and rounding claims | All seven `403 PERMISSION_DENIED` |
| Admin funding | `POST /admin/permanent-funding/deposits/:chargeId/approve` with a valid reason | `403 Admin role required.` |
| Admin payout | `POST /admin/withdrawals/:id/return-funds` with a valid reason | `403 Admin role required.` |
| No financial change | Re-read the wallet after all probes | Canonical fields SHA-256 unchanged; Firestore `updateTime` unchanged |

Wallet evidence:

- Before canonical-fields SHA-256: `011ca259db987daa4d235d48c1dd03d2e6e440db83cf628be618dc0c50aaac78`
- After canonical-fields SHA-256: `011ca259db987daa4d235d48c1dd03d2e6e440db83cf628be618dc0c50aaac78`
- Before and after `updateTime`: `2026-11-20T12:49:02.136655Z`

No protected probe write succeeded. No wallet balance, posting, ledger, claim, integrity record, or close record was created or changed by the test.

## Readiness observation

Immediately after the run, `/health/deep` reported:

| Check | State |
| --- | --- |
| Overall | HTTP 503, `degraded` |
| Database | `ok` |
| API writes | `ok` |
| Wallet worker | `ok` |
| Withdrawal dispatcher | `critical` |
| Workers | 1 healthy, 2 stale |
| Permanent funding | `disabled` |

This does not invalidate the observed Firestore and API authorization denials, but it prevents marking the checklist's deployed Test 2 gate as complete. Restore dispatcher readiness, remove or resolve stale worker registrations, confirm the intended permanent-funding state for the candidate, and rerun the full Test 2 sequence before certification.

## Evidence-method note

The first execution, `access-20261120124802-1bf8a0`, returned all 21 authorization denials as expected and deleted both disposable accounts, but its final wallet comparison hashed raw JSON with order-sensitive object keys. Firestore returned identical document `updateTime` values while serializing fields in a different key order, producing a false mismatch. That assertion was corrected to canonicalize keys, and the complete test was rerun with fresh accounts. Only the successful rerun above is used for the pass count.

The reproducible harness is `scripts/staging-wallet-access-control-test.mjs`. It is pinned to `uniride-staging`, uses non-financial canary records, prints no secrets, and always attempts supported account cleanup.
