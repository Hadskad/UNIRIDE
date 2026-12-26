# DigiCamp — Phase 1: App-Controlled Funding Experience

**Specification v2.1 — Weak-network, security and recovery hardening; supersedes v2.0**  
**Research verified:** 28 October 2026  
**Owner:** DigiCamp engineering agents  
**Platform:** Flutter Android-first, Firebase wallet/backend, Flutterwave collections (API v3 where specifically cited)  
**Status:** Design decision approved for implementation planning; *not* a declaration that the existing backend or Flutterwave merchant account has passed the prerequisite audit.

> **Product requirement:** Normal bank-transfer and USSD funding should be controlled by native DigiCamp screens without opening Flutterwave's hosted Checkout. The app may still need to transfer control to the user's bank/phone dialer to authorize payment. Card payment is a separate, security-constrained method; don't collect raw card credentials in DigiCamp just to claim a fully native UI.

## 0. Decision record: what changed

The previous Phase 1 specification kept Flutterwave hosted Checkout as the **main** funding path. That was a scope regression against the agreed goal. **This document replaces that decision.**

1. **Primary Phase 1 rail:** One-time NGN bank-transfer funding with Flutterwave's **Direct Charge bank-transfer API** (`POST /v3/charges?type=bank_transfer`). DigiCamp renders *all* amount entry, generated account instructions, pending, recovery, and success states with native Flutter.
2. **Second rail (To be implemented after Primary Phase 1 implementatio):** Direct **USSD** charges (`POST /v3/charges?type=ussd`). DigiCamp renders bank selection, provider-returned code/instructions, and status natively. Dialer/USSD authorization occurs outside DigiCamp's control.
3. **Existing hosted Checkout:** **Optional migration fallback only**, not the main entry point; it can remain accessible for supported card or unsupported-method use while compatibility and security are evaluated. Do not silently launch it for normal bank transfers. It can be disabled if it conflicts with the product's no-browser requirement; do not pretend the Flutterwave Flutter SDK is fully native (it depends on WebView).
4. **Permanent virtual accounts:** Still a later separate rail: a *reusable* fixed account per eligible user. A temporary per-deposit account is sufficient for an app-controlled Phase 1 bank-transfer flow. Provider documentation lists NIN/BVN for static NGN account setup; do not invent onboarding requirements for dynamic accounts.
5. **No external rail guarantees instantaneous credit.** Flutterwave confirmation + backend verification + atomic ledger entry gate spendable balance.
6. **Minimal financial safety is Phase 1 release-critical.** The team cannot postpone verification, uniqueness and server-only credit authority while releasing a new funding rail. Phase 2 deepens reconciliation, operational controls and observability rather than fixing known double-credit vulnerabilities after launch.
7. **Network tradeoff:** A dynamic account improves *UI control* but **does not eliminate the network call needed to create payment instructions each time**. Reusable permanent accounts (Phase 3) will better support no-data account retrieval; provider/bank settlement latency remains external to both.

**Definitions:**
- *App-controlled UI*: Screens, input, error handling, instructions, pending/recovery are drawn by Flutter, not Flutterwave's hosted page.
- *Native payment processing*: Not possible for a bank-to-bank transfer in the sense of eliminating banks, their apps or authorization and the upstream provider; this is deliberately **not** promised.
- *Checkout*: The payment rail and associated user steps, not necessarily Flutterwave Standard's hosted webpage.

## 1. Product scope and release boundaries

| Feature | Phase 1 | Notes |
|---|---|---|
| Native amount selection, form validation, fee clarity | BUILD | No remote content needed to render |
| Native dynamic bank-transfer checkout | BUILD | Flutterwave direct bank-transfer API via trusted backend |
| Native bank selector + USSD instructions | BUILD if account-enabled & tested | Provider-returned code, bank support and expiry; no hardcoded USSD string |
| Bank-app handoff | USER CHOICE | Copy account and transfer through bank app; no claim that DigiCamp can send bank transfer itself |
| Native pending/unknown/credited states | BUILD | Backend is authoritative |
| Recovery on app kill, weak network, duplicate taps | BUILD | Durable server intent and idempotency |
| Optional hosted card/other methods | PRESERVE AS FALLBACK | Only approved provider-managed sensitive authorization; may still open browser |
| Direct native card entry | **DO NOT BUILD** | PCI/card-data handling and 3DS/issuer challenges require separate approval/design |
| Direct bank-account debit | LATER EVALUATION | May require redirect to bank authorization; not equivalent to bank transfer |
| Permanent user funding account, BVN/NIN workflow | PHASE 3 | Different lifecycle, not a prerequisite for dynamic bank transfer |
| Background reconciliation/ops dashboard | PHASE 2 | Minimal lost-webhook recovery required for Phase 1 go-live |
| Auto top-up mandate | LATER | Separate consent, provider and regulatory design |



## 3. Screen design (exact native experience)

### 3.1 Wallet landing

- Show the wallet's **server-confirmed available balance**. Offline cached data must be labelled `Last synced… · Balance may be outdated`.
- Primary CTA: **Add Money**.
- If any unresolved deposits: a compact tappable `Deposit pending · ₦X · View status` row; do **not** add it to available funds.


### 3.2 Add Money — amount and method

- Header: `Add Money`.
- Large numeric NGN input with localized digits/separators; default suggestions e.g. `₦500`, `₦1,000`, `₦2,000`, `₦5,000` **subject to actual provider minima and fees**.
- Methods: `Bank transfer` (recommended, native), `USSD` (if enabled), `Pay with card` (optional hosted fallback, plainly labelled).
- Fees: show exact amounts from your backend/provider contract when known, otherwise state `Any applicable charges will be shown before you pay`; never silently claim zero fee.
- Primary CTA for bank transfer: `Get transfer details`. For USSD: `Get USSD code`. Disable on invalid amount, blocked KYC, or duplicate initiation.
- Parse inputs safely and avoid floating-point ledger arithmetic; choose and document integer-kobo internal representation and provider's NGN-unit conversion.

### 3.3 Bank-transfer payment instructions

**Heading:** `Transfer ₦X to fund your wallet`  
**Bank:** [server-provided bank name]  
**Account number:** [server-provided digits] `[Copy]`  
**Transfer amount:** [provider-returned amount and a clear fee breakdown if applicable]  
**Account valid until:** [actual server-provided expiry in local time]  
**Customer instruction:** `Open your bank app and send the exact amount to the account above.`  
**CTA:** `I've made the transfer` (triggers a status refresh; **never** credits money).  
**Secondary:** `Close for now` (deposit remains tracked; no implied cancellation of an in-flight bank transfer).

- Auto-reopen the *same* active intent when user returns: **never generate another account just because the screen remounts**.
- Never show account details from an expired, canceled or mismatched-user intent as transferable.
- Never invent/account-number substitution, bank name, or timer. Use provider expiry returned by backend; if unknown, don't display speculative countdown.
- `Copy` uses locally displayed verified data; no network required. Optionally copy bank and amount separately.
- After deadline: `These transfer details have expired. Don't transfer to this account.` Transition to status check / resolution; **late money might still be received**, so don't assert transaction failed or discard its reference. A new intent is only created explicitly.

### 3.4 USSD instructions (Await implementation instructions for USSD)

- Select a supported bank by provider-supported code list; do not list all banks indiscriminately.
- Native screen with **provider-returned** `meta.authorization.note` and optional `data.payment_code`.
- Explain `Dial this code from the phone number linked to your bank account.`
- `Copy code` and `Open dialer` only if platform tests prove reliable, especially encoding `*` and `#`; display/copy must always work as fallback.
- `I've completed it` triggers **status check only**.
- No promise that DigiCamp itself can authorize USSD completely offline: backend initiation needs network; handset's USSD authorization may work without mobile data.

### 3.5 Pending / uncertain / success / failure screens

| Status | UI copy | Rule |
|---|---|---|
| Creating charge | `Preparing your payment details…` | Spinner cancellable without creating a second attempt; recovery through idempotency |
| Account ready | `Make your transfer` | Show bank/account/amount/expiry, available even if connection subsequently drops |
| Payment not yet confirmed | `Waiting for payment confirmation` | Do not show success just because user tapped `I've paid` |
| Cannot reach backend | `We can't check your payment right now. Your transfer may still be processing.` | Preserve reference, allow retry later |
| Backend confirmed provider success but wallet not credited | `Payment confirmed · Updating your wallet` | Never claim spendable funds yet; escalate long-lived mismatch |
| Ledger credited | `₦X added to your wallet` | Show exact credited amount, link to ledger receipt |
| Definitively failed | `Payment wasn't completed` | Only from authoritative terminal status; if uncertain use pending |
| Expired transfer instructions | `This account is no longer valid for new transfers` | Do not assert payment was not made |

**Tap-back, app kill, OS restart, phone data loss, browser fallback close** must never erase server intent. Support a persistent `View deposit status` entry.

## 4. End-to-end sequence: direct bank transfer

1. User opens Add Money. Native Flutter renders locally.
2. User enters amount and selects bank transfer. Flutter validates locally.
3. User confirms. Flutter calls authenticated backend with `amountMinor`, `currency: NGN`, `method: bank_transfer` and a **stable `clientRequestId`** for *this user's tap*.
4. Backend validates user permissions, risk/limits, eligible email source, amount; creates/loads server deposit intent keyed by `(uid, clientRequestId)`; assigns unique server-generated `tx_ref`.
5. Backend calls Flutterwave `POST https://api.flutterwave.com/v3/charges?type=bank_transfer`, with secret key available **only server-side**.
6. Backend durably stores returned instruction fields, provider references, actual expiry and state, then returns a normalized **display contract** to Flutter. Provider response status `success` with `Charge initiated` means only **created**, *not paid*.
7. Flutter renders account number, bank, actual payable amount, expiry. User transfers via their bank app.
8. Flutterwave issues event; backend authenticates incoming event, verifies transaction independently, checks expected `tx_ref`, amount, currency and status; idempotently records ledger credit and updates available balance in one trusted transactional boundary.
9. listener/status query displays authoritative new balance and receipt. Closing Flutter is irrelevant to the backend's ability to process payment.
10. If webhook is delayed or missed: pending-deposit verification/requery safety net must exist before release.

**Critical amount invariant:** Provider can return `transfer_amount` different from requested wallet amount because of fees. **UI must show exactly the provider-requested payable amount**, explain how much becomes wallet credit, and server-side verify the expected principal/fee policy. Do not just copy `requestedAmount` into displayed transfer instruction.

## 5. Reference architecture

```text
Flutter native screens
    |
    | authenticated initiateFunding(uid inferred server-side, amount, method, clientRequestId)
    v
Backend trusted endpoint / Funding Service
    |-- Auth + eligibility + limits + request idempotency
    |-- Create or restore deposit intent / tx_ref
    |-- Flutterwave adapter (secret key server-side)
    |-- Persist provider-returned instructions
    v
Flutterwave Direct Charge
    |-- Bank transfer => temporary account details (native display)
    |-- USSD => code + bank authorization instructions (native display)
    |-- Hosted fallback for cards (optional, labelled)
    |
    | webhook / verify by provider transaction ID
    v
Firebase verification worker
    |-- Validate provider notification authenticity
    |-- Re-fetch provider status (and tx_ref, amount, currency)
    |-- Atomic idempotent ledger credit + available balance
    v
DigiCamp ledger and wallet read model
    |
    v
Native deposit history / status screen
```

- Use consistent abstraction `FundingMethod` / `FundingIntent` / `FundingStatus`, **not** a Flutterwave-specific implementation throughout the widget tree.
- UI never calls Flutterwave with secret keys, changes `walletBalance`, changes ledger entries, or treats a local payment callback as final.
- Firebase App Check can add abuse resistance, but must be tested in release builds and development; never rely on App Check in place of Firebase Auth, authorization, fraud controls and provider verification.
- No network call during input keystrokes or screen painting. A funding charge is created **once** per confirmed action.

## 6. Proposed contracts (adapt to current repository; not assertions of existing endpoints)

### `initiateFunding` request (authenticated)

```json
{
  "amountMinor": 500000,
  "currency": "NGN",
  "method": "bank_transfer",
  "clientRequestId": "stable-unique-id-per-confirmed-attempt"
}
```

User UID must come from verified Firebase Auth context, **never** from a caller-controlled `uid`. Server decides min/max and uses integer money units. If a request is retried due to a timeout, the client reuses the **same** `clientRequestId`, never generating a fresh one until there is positive confirmation that a new funding attempt is desired.

### Normalized intent response (sample shape; values illustrative, not actual account info)

```json
{
  "depositId": "dep_example",
  "method": "bank_transfer",
  "status": "AWAITING_PAYMENT",
  "requestedAmountMinor": 500000,
  "walletCreditMinor": 500000,
  "payableAmountMinor": 500000,
  "currency": "NGN",
  "paymentInstructions": {
    "bankName": "PROVIDER_BANK_NAME",
    "accountNumber": "PROVIDER_ACCOUNT_NUMBER",
    "expiresAt": "PROVIDER_RETURNED_TIMESTAMP"
  },
  "canReuseAccountForAnotherDeposit": false
}
```

No actual account numbers, bank/fees or expiries may be hardcoded into the UI. **The backend must explain discrepancies between amount payable and amount credited**; values above are purely a schema illustration.

### `getFundingStatus(depositId)` (authenticated)

Return the caller's own sanitized intent and ledger status. Use a provider-neutral state model:

- `INITIATING` — server intent created; Flutterwave call may still be in-flight.
- `AWAITING_PAYMENT` — bank/USSD instructions created; not paid yet.
- `VERIFYING` — provider reports possible payment; verification/ledger commit outstanding.
- `CREDITED` — authoritative credit posted to the spendable ledger exactly once.
- `FAILED` — authoritative terminal failed payment (not a client timeout).
- `EXPIRED_INSTRUCTIONS` — no new transfer should be made; older matching deposits may still need reconciliation.
- `REVIEW_REQUIRED` — discrepancy or verification uncertainty needs back-office resolution.

**No generic `SUCCESS` state without a clear distinction between provider success and wallet credit.**

## 7. Idempotency, races and network-failure semantics

- On timeout while initiating, assume **unknown outcome**. Re-query same `clientRequestId` / `depositId`; do not issue another provider call until the backend reconciles whether one was already created.
- Persist intent before remote call and use a creation lease/single-flight mechanism. If provider call succeeded but response was lost, operators must have a way to search/reconcile by `tx_ref` without double charging or abandoning the account.
- Do not perform external Flutterwave network calls inside Firestore transaction callbacks (callbacks may rerun). Reserve/finish intent in separate operations with safe concurrency control.
- Enforce uniqueness of the funding attempt identity and provider transaction credit; duplicate webhooks and concurrent verifiers cannot double credit.
- Verify that provider transaction belongs to the recorded intent and correct wallet owner; check real confirmed amount, status, currency and reference before credit. Mis-matches go to review, not auto-credit.
- Keep an append-only auditable ledger record; wallet balance updates only in atomic trusted transaction with ledger insert. Do not allow Flutter client to write wallet balance.
- Persist server intent regardless of whether the user can receive/see the next screen. App rendering offline and server-confirmed funds are different guarantees.
- Use bounded, jittered status refresh on app resume and while the user is watching the status screen; do not create constant high-frequency polling from every client.
- Once transfer instructions are generated, cache **only the currently valid user-owned display fields** for offline continuity; mark stale/expired instructions accurately; wipe sensitive cache on logout/account switch. Offline data must never override server authority.
- Persist the locally generated `clientRequestId` **before** dispatching initiation. On cold start/reinstall: recover server-owned outstanding intents by authenticated UID, not only local storage. App resume never creates a fresh provider charge without a new explicit user action.
- **Never automatically queue or replay a new financial initiation offline** just because the user pressed a button. A timeout after sending might mean the server created the charge. Restore/query by stable request ID; if the server cannot safely establish whether the provider call was created, put the intent in `REVIEW_REQUIRED`/recoverable initiation state and block duplicate initiation for that request.
- Bound `I’ve paid` status checks on the server, with per-user throttling and backoff. A client polling spike must never multiply Flutterwave verification requests without limits.

## 8. Security/privacy constraints

- Flutterwave secret keys only in server secret storage; no `FLWSECK` in Flutter binaries, bundled JSON, logs or crash reports.
- Authenticate customer on server; authorize wallet ownership and limit abuse via caps and rate limits. Verify provider signatures per current provider webhook docs; do not use IP whitelisting alone.
- Limit logs to non-sensitive trace identifiers; redact NIN/BVN, card details, full tokens, account owner sensitive identity. Do not collect PIN/CVV/OTP in self-built forms.
- Observe Firebase Firestore security rules: clients cannot create posted ledger entries or set balance. Firestore offline writes are not financial settlement.
- Webhook acknowledgement is **not** successful processing. Authenticate webhook, durably store its ID/event or enqueue a durable task, **then** return HTTP 200. Never send 200 and rely solely on an unawaited, in-memory background job. Retryable failures must be retryable; duplicate deliveries must be harmless. Firebase/Cloud Tasks can provide durable queues, but operationally guarantee receipt before acknowledgement.
- Implement ownership-scoped storage for cached account instructions; account numbers are not authentication secrets but still must never leak across user sessions, debug logs, notifications or screenshots of another customer's account. Consider obscuring them in recents/app switcher when locally appropriate.
- Firebase App Check rollout: test on physical release builds plus `flutter run`/emulator using the documented debug provider; monitor enforcement metrics before enabling for all users, and do not ship debug tokens.
- Optional hosted card route must be visually honest: `Continue securely with Flutterwave`, not `Complete completely inside DigiCamp`.
- No 'instant' claim, no fake countdown or 'cash is available' pending copy.

## 9. Performance targets and instrumentation

**Targets below are DigiCamp design budgets, not provider guarantees.** Track real device/network distributions and tune after real pilot evidence.

- Native Add Money UI should render without a network dependency; instrument p50/p95 from tap to usable amount controls.
- One user-triggered initiation request if all eligibility data is already available. Avoid fetching remote config, account profile, bank list and balance serially on the critical path when possible.
- After a bank-transfer API response, display the provider instructions without another network fetch.
- Track: app-to-instructions latency (p50/p95/p99), provider transfer to verified receipt, verified receipt to ledger credit, % deposits pending >2 / >5 / >15 minutes, double-credit incidents (must be zero), webhook losses recovered, unresolvable amounts, login/eligibility failures, user abandonment by method, fee complaints.
- Compare live actual funding latency across bank-transfer direct, USSD, and hosted Checkout fallback before claiming which is fastest.
- Test separate *frontend latency* (app open to actionable instructions) and *settlement latency* (bank transfer to wallet `CREDITED`). No plausible frontend improvement may be described as shortening settlement without evidence.
- Set a baseline and explicit p95/p99 launch budgets after measuring on representative low-memory Android devices and induced weak networks (packet loss, 2G/EDGE-grade throughput, high RTT, brief disconnects). Report provider latency separately; do not pretend that Flutterwave has an SLA when none was confirmed.
- Prefer a single native status listener scoped to the active deposit, plus bounded app-resume refresh. Poll only while the status screen is visible and necessary. Use cached snapshot metadata to mark stale values, not to grant financial authority.

## 10. Acceptance tests / release gates

### UI and network

- [ ] Native amount + method screen renders offline and on low-end Android; no browser/WebView launched for bank-transfer or USSD rails.
- [ ] Bank-transfer instructions show exactly provider-returned account/bank/payable amount/expiry; copy works offline.
- [ ] No connection before initiation: native form still works; explicit message says a new bank-transfer account cannot be generated until connection returns. No automatic offline charge creation/replay.
- [ ] Network drop **after** initiation starts: UI reports `Checking request`, reuses its persisted `clientRequestId`, and never creates a second charge through automatic retry.
- [ ] Stale, cached account detail shows the original expiry, indicates when validation is unavailable, and is NEVER presented as newly usable after expiry.
- [ ] Low/no signal before initiation gives clear error and does not lie about charge creation.
- [ ] App kill and restart restores the *same* pending intent; repeated tap does not create multiple accounts.
- [ ] Expired instruction is never offered as a valid new payment destination; late-received transfer remains investigable.
- [ ] USSD code returned by API is shown exactly; device dialer behavior tested with code containing `*` and `#` and copying as fallback.
- [ ] Hosted checkout is **not** triggered for normal bank transfer, except explicit emergency feature-flag rollback.

### Payment correctness

- [ ] User tapping `I've paid` does not update balance.
- [ ] Redirect/SDK callback/client status cannot update ledger.
- [ ] Webhook authenticity and independent status, reference, currency and amount verification are enforced.
- [ ] Duplicate webhook / concurrent workers = one and only one credit.
- [ ] Unknown initiation timeout can be recovered without creating a second charge.
- [ ] Provider-confirmed event plus missing ledger credit surfaces `VERIFYING`/`REVIEW_REQUIRED`, never false success.
- [ ] Webhook stored durably (or task durably enqueued) **before 200 response**; crash immediately after acknowledgement still produces eventual processing.
- [ ] Simulated missed webhook is eventually identified by a minimum reconciliation mechanism, even if the user never reopens DigiCamp.
- [ ] Provider-initiation success with lost HTTP response cannot create another charge from the same `clientRequestId`. Unrecoverable provider ambiguity is escalated for review.
- [ ] Underpayment/overpayment, fee differences, expiry, late transfer and duplicate provider transaction IDs follow deterministic approved policies and do not incorrectly credit requested funds.
- [ ] Provider charge fee mismatch is correctly conveyed to user and settled according to explicit approved policy.

### Merchant and customer compliance

- [ ] Flutterwave direct charge is enabled for the actual merchant account and live-tested end-to-end.
- [ ] Email requirement has a legitimate, provider-accepted resolution for phone-first users; no fabricated emails.
- [ ] Wallet custody, applicable KYC and fees are approved for this provider account before general release.
- [ ] No sensitive card information passes through DigiCamp-native forms; no secret keys in client app.

## 11. Agent execution plan

**Deliverable 0 — Audit (required first).** Produce `FUNDING_AUDIT.md` documenting existing functions, rules, ledger behavior, email source, enabled payment methods, and any production blockers. Do not claim functionality based on speculation.

**Deliverable 1 — Design system screens.** Implement native amount, method chooser, dynamic transfer details, USSD instructions, deposit status/receipt, and pending history; include accessibility and weak-network states. Use existing Flutter architecture.

**Deliverable 2 — Funding API adapter.** Implement `initiateFunding` and `getFundingStatus` with stable request idempotency and normalized intent records; use backend `POST /v3/charges?type=bank_transfer`, plus USSD if merchant-enabled. No direct Flutter-to-Flutterwave secret calls.

**Deliverable 3 — Security minimum.** Demonstrate verified provider events and exactly-once trusted ledger credit for every new rail; add minimum missed-webhook recovery. This is a *Phase 1 release gate* and does not eliminate the broader Phase 2 hardening plan.

**Deliverable 4 — Rollout evidence.** Sandbox tests, controlled live low-value deposits across different banks/network conditions, latency/reconciliation logs, feature flags and rollback plan. Do not switch off existing working checkout until the native rail has passed live pilot tests. **Flutterwave documentation says test-mode bank transfer and USSD can complete automatically after a few seconds; sandbox timing is not representative of live bank settlement.**

## 12. Phase 1 operational quality gates (explicit performance/safety contract)

### 12.1 Offline and weak-network capability matrix

| Situation | Native UI | New direct bank-transfer intent | Previously generated, unexpired transfer details | Wallet credit/status |
|---|---|---|---|---|
| Healthy data | Immediate local render | Allowed, one authenticated backend request | View/copy | Backend-authoritative update |
| Weak/intermittent data | Immediate local render | May take time or be uncertain; stable request ID and recoverable state | View/copy from verified cache with expiry/staleness label | May remain pending; resume/reconcile |
| Completely offline | Amount form can render | **Not available**; do not queue new charge | Only previously cached details, and only while expiry is still valid | Read-only *stale* last-known status; no new credit confirmation |
| App killed while transfer is processing | N/A | Never assume canceled | Restore via server and local cache | Backend continues independent processing |

A dynamic virtual-account flow is *not fully offline*. These safeguards primarily prevent the user from losing track of money while connectivity changes. Cash-in itself still depends on external bank/provider processing.

### 12.2 Webhook durability and settlement recovery

1. On receiving a Flutterwave webhook, authenticate per Flutterwave's **current** documented signing/header scheme for the connected product/API version. Reject untrusted requests.
2. Persist a unique event receipt (or enqueue a **durable** task) before responding `200`. A worker must be able to resume after a process crash.
3. Worker independently verifies provider transaction; checks `tx_ref`, customer-owned intent, amount, currency, status, provider transaction ID and fee allocation. Mark for review if any invariant cannot be confirmed.
4. Firestore server transaction creates a deterministic, one-per-provider-transaction ledger entry and updates wallet available balance atomically. No external Flutterwave call inside the Firestore transaction callback.
5. A **server-side scheduled reconciliation** scans overdue initiated/pending intents. Verify via supported provider lookup/reference mechanisms actually proven for this merchant's API version. If provider lookup is unavailable for an indeterminate charge, flag a support case instead of fabricating failure or retrying as new.
6. Record traceable timestamps: user initiation, provider instructions produced, provider success observed, ledger credited. The app's `I've paid` button must not be necessary for settlement.

### 12.3 Performance rules

- No remote resources to *render* the Add Money form. Lazy-load optional bank options outside the critical bank-transfer path where practical.
- Make at most one logical initiation per confirmed user intent. Persist `clientRequestId` before transmission; retry by **same request ID** with server state recovery.
- Don't introduce repeated Firebase Auth refresh, multiple blocking Firestore reads, or remote configuration fetches on the critical path without measured necessity.
- Use a single status subscription for the active deposit. On resumed connectivity, query the backend once, then back off; do not make aggressive high-frequency verification calls to Flutterwave.
- Use native retry/error copy that states what is **known** vs **unknown**. Never turn a timeout into `FAILED`, or a provider `Charge initiated` response into wallet `CREDITED`.
- Keep native screen responsive and measurable on representative low-end devices. Accept a funding rail only after live multi-bank testing provides p50/p95/p99 metrics; optimize against a measured baseline, not hypothetical speeds.

### 12.4 Explicit launch blockers

- If a real customer email is unavailable and Flutterwave cannot approve a compliant phone-first alternative, **do not ship Direct Charge** merely by using synthetic addresses.
- If direct transfer and USSD are not enabled for the live merchant account, keep them hidden, with a clear fallback.
- If there is no minimum server-side missed-webhook recovery, no safe provider-reference recovery, or no atomic idempotent credit, **do not launch the new funding rail**.
- Do not describe a native screen as providing offline funding, instant bank settlement or instant credit.
- Provider `account_expiration` may be supplied without explicit timezone in example payloads. Verify actual timezone/format with the provider account and normalize on the server; until clarified, **do not invent a countdown**.

---

## 13. Official documentation references (verified 28 October 2026)

- Flutterwave Direct Charge: https://developer.flutterwave.com/docs/paymentsintroduction
- Flutterwave NGN bank transfer direct flow: https://developer.flutterwave.com/docs/ngn-bank-transfer
- Flutterwave bank-transfer charge endpoint: https://developer.flutterwave.com/reference/charge-via-bank-transfer
- Flutterwave USSD: https://developer.flutterwave.com/docs/ussd
- Flutterwave dynamic vs permanent virtual accounts: https://developer.flutterwave.com/docs/virtual-account
- Flutterwave static account NIN/BVN: https://developer.flutterwave.com/docs/ngn-virtual-accounts
- Flutterwave Nigeria account debit redirect requirements: https://developer.flutterwave.com/docs/nigeria
- Flutterwave Standard hosted checkout (fallback): https://developer.flutterwave.com/reference/checkout
- Flutterwave webhook signature/idempotency/recovery: https://developer.flutterwave.com/docs/webhooks
- Flutterwave transaction verification: https://developer.flutterwave.com/docs/transaction-verification
- Flutterwave secret key handling: https://developer.flutterwave.com/docs/authentication
- Flutterwave Flutter package (WebView dependency): https://pub.dev/packages/flutterwave_standard
- Firebase callable functions: https://firebase.google.com/docs/functions/callable
- Firebase Firestore transactions: https://firebase.google.com/docs/firestore/manage-data/transactions
- Firebase App Check for Cloud Functions: https://firebase.google.com/docs/app-check/cloud-functions
- Firebase App Check Flutter debug provider: https://firebase.google.com/docs/app-check/flutter/debug-provider
- Firebase App Check Flutter enforcement monitoring: https://firebase.google.com/docs/app-check/flutter/default-providers
- Firebase Firestore offline snapshots, `fromCache`: https://firebase.google.com/docs/firestore/manage-data/enable-offline
- Firebase scheduled functions: https://firebase.google.com/docs/functions/schedule-functions
- Firebase durable task queues (Cloud Tasks): https://firebase.google.com/docs/functions/task-functions

**Unverified until agent audit:** actual DigiCamp codebase, Flutterwave merchant enablement, live fees, account expiry rules in the deployed API/version, internal currency units, approved customer email policy, wallet custody permissions and production-grade backend safety. Do not fill these gaps with guesses.

---

### One-paragraph assignment to implementation agents

> Implement DigiCamp Phase 1 according to this *v2* specification, **not the superseded v1 hosted-checkout-first plan**. Begin with a current-state audit; then build fully native Flutter screens for NGN Direct Charge bank-transfer and, where enabled, USSD payments. Server-side Flutterwave charge creation must return provider-issued instructions which DigiCamp renders without the Flutterwave checkout browser. Keep optional hosted checkout only for secure card/unsupported methods and rollback. Enforce server verification, idempotent credit, ledger authority, pending recovery, legitimate customer email handling and realistic status copy before live rollout. Report any code/provider mismatch rather than silently guessing.
