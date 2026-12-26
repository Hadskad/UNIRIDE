# DigiCamp integer-kobo accounting hardening

## Summary and agreed decisions

The canonical ledger already stores integer kobo. Harden conversions, arithmetic, provider verification, and reconciliation across every money path.

The agreed scope retains whole-naira wallet fields, payments, and withdrawals. Fractional deposits accumulate until they complete ₦1. Provider amounts with extra decimal places round to the nearest kobo. Hosted checkout credits the verified principal within the funding limit. :codex-annotation{index="1" id="ebb69c93-9ae9-40ee-8de6-be7ea8e20778"}

QR speed remains a release requirement. This work must add zero Firestore reads, writes, network calls, or shared-account updates to successful QR payments.

## Exact money calculations

- Introduce a shared server money module with explicit operations for validating kobo, converting whole naira, parsing provider decimals, checking arithmetic, and formatting provider amounts. Keep currency and units explicit at each boundary.
- Persist accounting amounts as safe integer JavaScript numbers. Validate operands and results for additions, subtractions, conversions, posting totals, balances, fee totals, and funding counters. A valid naira integer must also be safely representable after multiplication by 100.
- Use `BigInt` for decimal parsing, percentage multiplication, and intermediate calculations that could overflow. Check the result before converting back to a number. Persist supported integer numbers and decimal audit strings.
- Require numeric integer values in canonical accounting fields. Reject malformed values, nonfinite numbers, implicit string coercion, and invalid debit/credit combinations. Each posting must balance exactly.
- Preserve existing fee rates, free-withdrawal windows, and fee-policy versions. Calculate existing percentage commissions with exact arithmetic while preserving their current whole-naira rounding rule. Reversals use the amounts originally posted.
- Apply the same checked conversion rules to wallet sealing, provisioning, verification, repair, daily close, financial audits, and configuration limits. Keep independently implemented ledger replay arithmetic so verification can detect writer mistakes.

Firestore supports signed 64-bit integers, while JavaScript’s exact number range is smaller. The application must enforce the JavaScript boundary throughout its accounting calculations. [Firestore data types](https://firebase.google.com/docs/firestore/manage-data/data-types) · [ECMAScript safe integer specification](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-number.max_safe_integer)

## Provider normalization and deposit posting

### Provider amounts

- Preserve original decimal digits when decoding provider responses. Use the supported runtime’s JSON numeric-source capability at provider adapters, with startup and CI checks for support.
- Parse monetary values with decimal digit arithmetic. Remove tolerance-based acceptance and floating-point multiplication followed by `Math.round`.
- Apply **half-up rounding once per monetary total**. For positive values, ₦1.004 becomes 100 kobo and ₦1.005 becomes 101 kobo. Sum provider fee components exactly before rounding their total.
- Record a versioned normalization policy, the original decimal amount, normalized kobo, and signed rounding difference in durable verification metadata. Retain monetary evidence without copying full provider payloads.
- Invalid amounts, unsafe results, fees exceeding principal, and positive deposits rounding to zero enter the existing review workflow. Validate the exact principal against the per-transfer funding limit before rounding.
- Deferred provider processing retains the normalized amounts and policy version. Retries must reproduce the accepted monetary result.

### Funding

- Verify principal using the provider’s principal amount. Keep customer charges, provider fees, DigiCamp fees, and settlement amounts distinct.
- Hosted checkout credits the actual verified principal when it meets or exceeds the requested amount and remains within the funding limit. Hosted underpayments enter review. Native funding retains its existing policy for valid verified principal differing from the request.
- Extend one-time funding to use the existing fractional remainder mechanism. Combine the normalized net deposit with the previous remainder, credit completed whole naira, and retain the remaining 0–99 kobo.
- Commit the balanced posting, available balance, remainder and mirror, wallet version and seal, provider claim, ledger row, receipt, and funding status atomically. Read all required documents before scheduling writes.
- Use the existing transaction and ledger identifiers. Duplicate confirmations create no additional credit, remainder movement, posting, or financial version. Conflicting evidence enters review.
- Cover concurrent permanent and one-time funding, integrity holds, account deletion, forfeiture, restoration, payout completion, and provider reversals.

Provider verification continues checking reference, status, currency, identity, and amount before giving value. [Flutterwave verification guidance](https://developer.flutterwave.com/docs/transaction-verification)

## Interfaces, reporting, and rounding differences

- Retain existing whole-naira API fields and wallet storage contracts. Add exact deposit fields for gross principal, DigiCamp fee, net deposit, and remainder before/after, all explicitly named in kobo.
- Define `creditedAmount` as the whole-naira increase in spendable balance, including any completed carried remainder. Derive legacy whole-naira gross displays by integer division from exact principal. Preserve the originally requested amount separately.
- Update Flutter and admin deposit details to show exact received amounts and carried kobo when available. Format from integers. Existing records continue through the established legacy readers.
- Keep canonical debit and credit fields in integer minor units with `NGN` currency. Add normalization metadata without rewriting committed financial history or invalidating existing seals.
- Include rounding differences in incremental close reports. Aggregate those differences using exact decimal arithmetic and retain the cumulative residual with the close checkpoint.
- A discrepancy becomes a rounding adjustment only when independent provider or bank evidence supports it. Add an explicit operator action that posts an idempotent whole-kobo adjustment between clearing and a dedicated rounding gain or loss account, linked to the evidence and reviewed close.
- Carry sub-kobo residuals forward in audit metadata. Unexplained differences remain reconciliation cases. A close must never silently absorb them.

## Verification and release

- Test decimal strings and JSON numeric tokens, half-kobo ties, zero fees, malformed supplied fees, unsafe values, and overflow in intermediate calculations. Include boundary cases immediately below and above funding limits.
- Test exact fee aggregation, preservation of existing pricing, balanced postings, and reversals reproducing original amounts.
- Test hosted overpayments, hosted underpayments, native funding’s existing principal policy, fractional carry across funding rails, duplicate webhooks, concurrent credits, held wallets, and deletion cancellation.
- Test deferred outcomes and repeated requests across normalization-policy changes. Verify immutable evidence and financial results remain consistent.
- Run consecutive closes with cumulative rounding residuals, supported adjustments, unresolved differences, and late evidence. Verify repeat close commits and adjustment submissions are idempotent.
- Run server, Functions, gateway, Firestore rules and emulator checks, Flutter wallet tests, financial audits, and admin build checks.
- Assert the existing QR database operation counts. Certify API receipt and app confirmation p95/p99 against baseline under distributed, concentrated-driver, burst, and mixed traffic, with verification and close running.
- Use the existing coordinated prelaunch release process and fresh staging fixtures. Confirm production still has no funded history before relying on the empty-production assumption. Preserve existing records if that assumption fails and revise cutover before proceeding.
- Require passing live certification, provider reconciliation, and operational alerts before production activation. Record the tested revision, configuration, results, and remaining issues.

The engineering defaults are half-up provider rounding, preservation of existing business fees, additive deposit precision fields, and evidence-backed rounding adjustments. These make the selected rounding behavior auditable while retaining whole-naira spending.
