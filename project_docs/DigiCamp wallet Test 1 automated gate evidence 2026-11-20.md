# Test 1 — automated correctness and access-control gate

**Result: PASS for the required automated checks, with the nonblocking findings below retained for follow-up.** This is not certification of the remaining deployed, recovery or load-testing gates.

Date: 20 November 2026, Asia/Shanghai.

## Tested source

- Wallet repository: `d017b7fb22a67ea00b55562bc30c75a955099fce` on `main`. No tracked wallet source changes were present or made during this run.
- Admin repository: `723735fb803124b0d86266862d49903ebde25892`, including its existing uncommitted changes. SHA-256 of `git diff --binary HEAD` before and after testing: `fc719788c343ea45b773d1cfde0c91c262e082bd3e5b36bb1ea6b53814602e5d`. This describes a tested workspace snapshot, not a committed admin release.
- Existing admin edits and unrelated untracked Test 2 files were preserved. Those Test 2 files were not executed as part of this gate.

## Checks performed

A fresh [Server CI run, 44737231563](https://github.com/Hadskad/UNIRIDE/actions/runs/44737231563), was dispatched for the verified candidate commit. All three jobs passed. The complete logs were downloaded and inspected, including the separate emulator execution.

| Check | Evidence/result |
| --- | --- |
| Server unit suite | 405 passed; 35 emulator-only tests skipped in this invocation |
| Firestore rules and integration suite | All 35 executed and passed; zero skips |
| Functions suite | All 39 passed |
| Gateway SQLite persistence suite | Passed, using the Node 24 CI job |
| Shared money, seal and queue contracts | CI comparisons passed |
| Entry-point syntax and wallet-only reference gate | Passed in CI |
| Server production dependency audit | Passed; local clean install also reported zero vulnerabilities |
| Functions `npm ci` and `npm audit --omit=dev --audit-level=high` | Passed locally; zero vulnerabilities |
| `flutter pub get` | Passed without changing tracked dependency files |
| Full-project `flutter analyze` | Passed; no issues |
| Selected wallet/QR/funding Flutter suite | All 107 passed |
| Admin `npm ci` | Passed against its existing lockfile |
| Admin `npm run lint` | Exit zero; no errors and one reviewed warning |
| Admin `npm run build` | Passed; production routes generated |
| Admin production dependency audit | Zero vulnerabilities with `--omit=dev` |

The CI workflow uses Node 22 for server/Functions, Node 24 for the gateway, Java 21 and Firebase CLI 15.34.0. Local Flutter checks used Flutter 3.41.3 / Dart 3.11.1.

The Flutter test command was:

```powershell
flutter test test/features/wallet test/services/student_qr_payment_service_test.dart test/services/wallet_funding_service_test.dart
```

## Required scenario review

The inspected output confirms execution of money decimal-source parsing, half-up ties, exact fee aggregation, unsafe-integer rejection, raw funding boundaries and principal mismatch cases; concurrent debits and cross-rail fractional carry; repeated webhooks and lost-response recovery; deferred funding and payout outcomes; deletion/forfeiture/restoration; altered, unsigned, copied and older wallet seals; incomplete ledger history; repair races; key rotation; incremental closes and competing rounding adjustments. The corresponding emulator cases ran rather than merely appearing as skipped tests in the unit suite.

The successful QR tests retain explicit assertions of **5 document reads / 6 writes**, and **6 reads / 7 writes with PIN cleanup**. These assertions passed. They do not measure end-to-end payment latency; that remains a separate load gate.

## Findings retained, not suppressed

1. **Admin lint:** `src/components/attempts-ledger.tsx:188` produces the existing `react-hooks/incompatible-library` warning for TanStack Table's `useReactTable`. Lint and build pass. `next.config.ts` does not enable React Compiler. No memoization or table behavior was changed merely to silence this warning.
2. **Admin development dependencies:** the full audit reports **24 advisories: 13 moderate, 10 high, one critical**. The production-only audit reports **zero**. The critical advisory is on the development dependency chain's `proxy-addr`; other findings include shadcn/MCP tooling and lint/build utilities. These remain development-tool security work, not a clean full-tree security audit. Address them before exposing affected development services. No forced upgrades, overrides or unrelated source edits were made during this test.

Only this evidence document was added by the test task. No application code, dependency manifest or lockfile was changed. No deployed wallet data was modified, and no provider transfer or load test was performed.

Local detailed logs are retained under the Windows temporary directory with the `wallet-gate-` prefix, including the fresh CI log archive. Preserve the CI run and this tested admin snapshot with the release evidence before moving to the next gate.
