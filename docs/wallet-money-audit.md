# Integer-kobo implementation audit, 19 November 2026

The audit reviewed the money module, provider decoding and verification, one-time and permanent funding, canonical postings and sealed projections, payout completion and reversal, deferred processing, account deletion, incremental close, financial audits, client receipt readers and deployment gates. The reviewed workspace is uncommitted and based on `3cbf9772ee0c4ab430d88f291414caa59249c647`. Existing unrelated changes were preserved. No deployment or live financial operation was performed.

## Correctness fixes

### Funding retries and status repair

Two native confirmations could both read a pending deposit. The losing credit transaction returned no receipt amounts, so its caller substituted the gross principal for the actual spendable credit. For example, a 50-kobo deposit completing a prior 75-kobo carry correctly added ₦1, but the second confirmation reported ₦0. A later funding status update could then replace the correct credited amount. Repair also treated a legitimate zero-credit receipt as missing and substituted the requested top-up amount.

Retries now return the committed receipt amounts, including its original carry before and after. A second provider transaction ID cannot acquire a claim against an already credited deposit. Funding status updates read the bound committed receipt and derive the credited amount and provider identity from it. They cannot declare an unposted deposit credited, overwrite a credited receipt with a stale failure, or replace zero credit with the request amount. Status updates preserve the receipt's financial fields. Repair validates money and preserves zero.

A malformed one-time remainder mirror could previously throw a money parsing error before entering integrity recovery. The seal and mirror comparison now runs first. Verified outcomes are retained during the hold and replayed after repair. Duplicate credit results use the original receipt carry rather than today's mutable mirror.

The regression test overlaps two provider confirmations, completes a carried naira, submits a stale credit result, rejects an unposted credit and a conflicting provider claim, then repairs a zero-credit intent. Another recovery test corrupts the remainder mirror before retaining and applying a verified deposit.

### Deferred payout evidence

A verified success and a reversal can both arrive while one wallet is held. The attempt document records the newest provider result. Deferred success previously borrowed normalization from that mutable attempt, so later reversal evidence could replace the original payout rounding digits.

Each finalization now validates its supplied normalization and retains it with that specific deferred outcome. Completion and reversal journals use their own accepted evidence. The regression retains a `190.004` success and `190.000` reversal during one hold, repairs the projection, and proves both journals retain their original digits and the driver receives the original gross funds exactly once.

### Rounding adjustment concurrency

An evidence claim and a claim per preview prevented duplicate submissions of one preview. Two different previews of the same unresolved residual could still post separate corrections before the daily checkpoint advanced.

Preview preparation now reads the prior close and shared rounding revision in one consistent transaction. Adjustment posting and close commit compare that revision atomically. An adjustment advances it and invalidates older cutoffs. Identical retries remain idempotent, including a retry that races with the winning adjustment. The test submits two distinct reviewed previews and a repeated submission concurrently, proves exactly one correction posts, and checks the next preview and committed close balance.

### Receipt completeness and audit gates

The native API, Flutter cache and success receipt now carry the exact gross, fee, net and remainder fields. The hosted verification response also returns the actual whole-naira credit, including zero. A fractional-only success explains the carry and displays the received amount from integers. Existing whole-naira contracts remain available.

The financial audit now compares normalized provider fees, net deposit, both remainder fields and the ledger's full exact monetary evidence. It rejects corrupted fields that could previously pass a shallow comparison. Independent withdrawal repair also uses checked naira conversion rather than coercive multiplication.

### Functions dependency maintenance

The Functions lockfile updates its optional XML parser dependency. Scoped overrides also select `rimraf` 6.1.4 for `google-gax` and `gaxios`, replacing their vulnerable glob/minimatch dependency chain. This does not upgrade the Firebase SDK or alter the server dependency tree. The Functions runtime is Node 22. The [maintainer's v6 changelog](https://github.com/isaacs/rimraf/blob/main/CHANGELOG.md) lists dropping Node versions below 20 as the breaking change, retaining the named exports used by v5. The replacement brings a patched glob dependency for the [cancellation advisory](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4). Retain the scoped override until the parent SDK dependencies adopt a patched chain and the removal passes validation.

## Provider contract review

The verification checks were cross-checked against [Flutterwave transaction verification](https://developer.flutterwave.com/docs/transaction-verification). The V4 adapter's amount and fee-component handling was checked against [Retrieve a charge](https://developer.flutterwave.com/v4/api/charges/charges_get). This checks the documented contract. Actual account-specific settlement behavior still requires sandbox and statement evidence.

## Release decision

Validation passed: 405 server tests, 35 Firestore rules/integration tests, 39 Functions tests, 107 Flutter tests and the gateway SQLite test. Changed Flutter code passed analysis, and the admin production build passed. Admin lint retains one existing TanStack Table warning and no errors. Server and Functions production dependency audits reported zero vulnerabilities. The Functions tests were repeated after the dependency updates. The recovery test that previously marked an unposted top-up credited now creates a real posting first.

See the latest local validation table in the [money runbook](wallet-money-runbook.md). Successful QR database counts remain five reads/six writes, or six reads/seven writes when PIN cleanup is required. These fixes add no QR database operation, network call or shared-account write. Operation counts do not certify live latency.

Production activation remains blocked. The staging health endpoint returned HTTP 503 with `x-render-routing: suspend-by-user`. ADC and the Firebase credential environment variables supported by this server were absent. The audit therefore could not certify API/app p95/p99 under load, perform live financial audits or provider/bank reconciliation, rehearse a deployed restore, deliver operational alerts, or confirm empty production financial history. Those remain required gates in the existing launch runbooks. No unconditional production-readiness claim is supported by local tests alone.
