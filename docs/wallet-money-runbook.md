# Integer-kobo accounting release and operations

The canonical ledger uses safe integer kobo. Wallet projections and spending APIs retain whole naira. Server and Functions share identical `money.js` and seal implementations, enforced by CI. Decimal parsing and percentage intermediates use `BigInt`, while Firestore stores supported integer numbers and decimal audit strings. No money calculation may silently truncate an unsafe value or coerce a canonical string into an accounting amount.

## Monetary boundaries

Provider adapters require JSON numeric-source support in the deployed Node runtime. Startup fails if that support is missing. Deploy the supported Node 22 or 24 release used in validation and the gateway image with its copied money module. Run CI before changing runtime versions. The current policy is `ngn_half_up_v1`: principal rounds half up to kobo and fee components are summed exactly before their total rounds once. Preserve support for this policy while historical journals and deferred evidence reference it.

Verified provider principal controls funding value. Customer charges and settlement figures do not replace principal. Hosted underpayments and exact amounts above the per-transfer limit enter review before rounding. Hosted overpayments within the limit and valid native principal differences use actual verified value. V3 `app_fee` is a separate provider expense. V4 fee components are separately aggregated. Existing DigiCamp commission and withdrawal pricing rules retain their whole-naira rounding.

One-time and permanent funding share the fractional remainder. The posting, sealed balance, remainder and mirror, provider claim, ledger row and receipt commit together. Completed whole naira becomes spendable. The rest remains in the 0–99 kobo liability. A confirmation retry creates no new financial version. Never directly edit the remainder, counters, balance or normalization evidence.

Receipts expose `grossAmountKobo`, `digiCampFeeKobo`, `netDepositKobo`, `remainderBeforeKobo` and `remainderAfterKobo`. `creditedAmount` is the actual whole-naira increase, including completed prior carry. Keep the requested amount separate from the actual received amount. New Flutter and admin readers show exact received amounts and the carry. Existing whole-naira fields remain available to older readers.

## Reviews and recovery

Malformed, unsafe or zero-rounded principal, malformed supplied fees and fees exceeding principal must not produce credit. Permanent deposits retain bounded monetary evidence and enter `provider_money_invalid` review. The authenticated admin approval path retrieves fresh successful NGN bank-transfer evidence from Flutterwave before approving. Invalid money cannot be overridden by an approval reason. Corrected evidence must retain the charge ID, reference, customer and original wallet binding. The transaction rechecks the customer and virtual-account indexes. The approval audit retains original and accepted money evidence. Refunds and disputes block approval. A changed valid normalized amount requires investigation rather than overwriting previously accepted evidence.

One-time deposit review uses its existing provider verification workflow. Corrected provider evidence must still pass reference, principal, currency, provider ID and original funding binding checks. A conflicting provider claim cannot be reassigned through review.

Integrity holds retain already verified provider outcomes with their accepted normalization policy and amounts. The worker retries those outcomes through the normal posting path after recovery. A policy update must continue to validate existing accepted evidence. Do not manually replay provider submissions or substitute newly calculated amounts. Follow the [integrity runbook](wallet-integrity-runbook.md) for repair and restore.

Use the [daily close runbook](wallet-daily-close-runbook.md) for residuals and evidence-backed rounding adjustments. Rounding adjustments affect clearing and platform gain/loss accounts, never user liabilities.

## Activation evidence

Use the coordinated cutover in the integrity runbook. Confirm the production empty-history assumption with `wallet:integrity --check-empty` under a spending pause before relying on it. If financial history exists, preserve it and revise cutover. Deploy server, worker, provisioning Functions, indexes, gateway and compatible clients together. Retain the tested revision and configuration.

Local unit, emulator, Functions, gateway, Flutter and admin checks establish implementation evidence. Production activation additionally requires the paired QR/API and app p95/p99 runs in the [load test runbook](../load-tests/README.md), with distributed, concentrated-driver, burst and mixed traffic while verification and close run. The successful QR transaction must retain five reads and six writes, or six reads and seven writes when PIN lock cleanup is required. No provider call, shared accounting update or remainder read belongs on that path.

Exercise fractional deposits, boundary amounts, repeated confirmations, provider failures, deferred credits, payout success/reversal and deletion cancellation in staging. Reconcile two consecutive closes against actual provider and bank evidence, rehearse restore, and confirm alert delivery. Retain all reports. A suspended staging endpoint, missing credentials or unperformed certification is a release blocker, regardless of local pass counts.

## Local validation record, 19 November 2026

These results apply to the uncommitted workspace based on `3cbf9772ee0c4ab430d88f291414caa59249c647`. Record the eventual committed candidate SHA and repeat release certification against that deployed candidate. Server and Functions checks used Node 22.23.3. The SQLite gateway check used Node 24.22.1.

| Check | Result |
| --- | --- |
| Server suite | 405 passed, 35 emulator-only tests skipped in this invocation |
| Firestore rules and integration suite | All 35 passed in the emulator |
| Functions suite | All 39 passed |
| Gateway SQLite persistence suite | Passed |
| Flutter wallet, QR service and funding service suites | All 107 passed |
| Flutter analysis of changed wallet readers and receipt widgets | No issues |
| Admin production build | Passed |
| Admin lint | No errors, one existing TanStack Table compatibility warning |
| QR operation regression assertions | Five reads/six writes, or six reads/seven writes with PIN cleanup |
| Shared contracts, syntax, wallet-only boundary and changed-file whitespace checks | Passed |
| Clean server dependency install and audit | Passed with zero reported vulnerabilities after updating the optional XML parser dependency |
| Functions production dependency audit | Zero reported vulnerabilities after the documented scoped dependency updates; all 39 Functions tests rerun successfully |

The monetary module digest is checked against the Functions copy in CI. Tests exercise numeric JSON source preservation, half-kobo ties, exact aggregate fees, safe-integer boundaries, raw funding limits, hosted over/underpayment, cross-rail concurrent carry, duplicates, deferred credits, corrected review approvals, payout evidence retries and evidence-backed close adjustments over consecutive days. Existing integration tests also cover account deletion, reversals, integrity repair and QR concurrency. The follow-up [implementation audit](wallet-money-audit.md) records the concurrency, receipt and reconciliation fixes and added regressions. The emulator audit used Firebase CLI 15.34.0 through `npm exec --package=firebase-tools@15.34.0`, matching the version pinned in CI. An older global CLI is insufficient for reproducing this run.

**Activation remains blocked.** The staging health endpoint returned HTTP 503 with `x-render-routing: suspend-by-user`. Application Default Credentials and all Firebase credential environment variables supported by this server were absent. Live API/app p95/p99 certification, deployed provider/bank reconciliation, restore and alert-delivery evidence, and confirmation that production has no funded history were therefore not performed. Local passes do not establish those results.
