# Phase 1 native funding implementation audit

The proposed split architecture is sound for the end goal after adding three production controls: a server-only funding-intent state machine, a durable webhook inbox processed by the existing worker, and a global provider-transaction claim written in the same transaction as wallet credit.

Implemented boundaries:

- Flutter owns amount entry, cached instructions, recovery, and status presentation only.
- The API owns validation, feature gating, idempotent intent reservation, and Direct Charge initiation.
- The worker owns provider verification, retries, expiry, and the 48-hour recovery window.
- Firestore transactions own single-credit wallet accounting and immutable ledger creation.
- The admin console owns visibility and safe re-verification; it does not bypass provider verification.

Security and reliability conclusions:

- A signed webhook is a wake-up signal, not proof of payment.
- `data.amount` is the verified principal; `charged_amount` must not inflate wallet credit.
- The requested, payable, and settled amounts remain distinct audit fields.
- Unknown initiation and provider ambiguity never create a client-visible duplicate request.
- Review states continue to fence account deletion because a late payment may still settle.
- Client Firestore access to funding intents, webhook inbox rows, and provider claims is denied.
- The server feature flag defaults off, permitting a controlled rollout and immediate initiation kill switch while reconciliation stays active.

Release-gate verification added emulator-backed coverage for retry-safe intent reservation, instruction persistence, principal-only wallet credit, idempotent settlement replay, global provider-transaction uniqueness, webhook deduplication, stale creation-lease recovery, and server-only collection rules. Mobile coverage also exercises draft recovery after ambiguous failures, draft release after deterministic failures, cached instructions, and live reconnect refresh.

Hardening found during verification:

- A complete initiation rejection now releases the matching device draft, while an ambiguous network result preserves it for recovery.
- Creation leases that expire before provider instructions are persisted transition to review instead of remaining indefinitely in `INITIATING`; the system never guesses by issuing another charge.
- Provider instruction expiry is rejected before the app can display unusable bank details.
- Settlement replay preserves an already-recorded provider transaction ID.
- The shared Flutterwave webhook route ignores signed references outside DigiCamp's known reference namespaces and uses provider event identity plus status for legacy webhook deduplication.

## Release-gate result (2026-10-30)

- Backend: 327 tests passed and 5 emulator-only tests were skipped by the normal runner; the isolated Firestore run then passed all 5 rules and transaction tests.
- Flutter: static analysis reported no issues and all 169 tests passed.
- Firebase Functions: all 36 tests passed after correcting a pre-existing feature-flag test setup error.
- Admin console: TypeScript, ESLint, and the Next.js 16.4.3 production build passed. ESLint retains one non-failing React Compiler advisory for TanStack Table.
- Dependency safety: complete server and Firebase Functions audits report zero advisories; the admin production dependency audit reports zero advisories after upgrading Next.js, Firebase, and patched transitive packages. The unfiltered admin audit still reports development-tool-only advisories originating in the current `shadcn`/lint toolchain; these packages are not shipped in the production dependency install and should be upgraded when upstream publishes compatible fixes.
- Formatting and patch integrity: Dart formatting and `git diff --check` passed.

This is a code and isolated-emulator release gate, not evidence of a live Flutterwave transfer. Staging must still execute the runbook acceptance matrix with Flutterwave test credentials, a configured webhook URL/secret, deployed indexes and rules, and healthy API/worker services before the production kill switch is enabled.

Deferred by the Phase 1 product boundary: USSD, permanent virtual accounts, native card entry, Rider funding, and custom backend App Check enforcement.

