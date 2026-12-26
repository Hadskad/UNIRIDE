## Wallet Balance Reconciliation Plan

### Summary

Add a minimal, ledger-first reconciliation pass that treats `wallet_ledger` as the source of truth and `wallets/{userId}` as a cached read model. The first version should be read-only for safety: detect mismatches, classify them, and log them through the existing worker reconciliation flow. Do not auto-repair in v1.

This keeps the architecture simple:
- no app API changes
- no wallet screen changes
- no write-path refactor yet
- one new reconciler, one pure reducer, a few store read helpers, and targeted tests

### Key Changes

#### 1. Define a canonical wallet reducer
Add one internal reducer that converts ordered ledger rows into an expected wallet projection.

Reducer inputs:
- opening state: start from zero for now
- ordered ledger entries for one user
- supported ledger types only

Reducer outputs:
- `availableBalance`
- `pendingWithdrawalBalance`
- `totalDeposited`
- `totalDepositFees`
- `totalSpent`
- `totalWithdrawn`
- `totalReceived`
- `ledgerCount`
- `invalidReason` when the ledger sequence is impossible

Reducer rules:
- `deposit` => `available += creditedAmount`, `totalDeposited += grossAmount`, `totalDepositFees += commissionAmount`
- `qr_payment_sent` => `available -= amount`, `totalSpent += amount`
- `qr_payment_received` => `available += amount`, `totalReceived += amount`
- `withdrawal_lock` => `available -= amount`, `pendingWithdrawalBalance += amount`
- `withdrawal_success` => `pendingWithdrawalBalance -= amount`, `totalWithdrawn += withdrawal.netAmount if present, else amount`
- `withdrawal_reversal` => `available += amount`, `pendingWithdrawalBalance -= amount`

Validation rules:
- reject any unsupported ledger `type`
- reject negative `availableBalance` or `pendingWithdrawalBalance` during replay
- reject missing amount fields required by the mapped type
- treat invalid replay as `ledger_integrity_mismatch`

Implementation location:
- add a new internal service module under `server/services`, separate from `walletStore`, so the logic is pure and easy to test

#### 2. Add wallet store read helpers
Extend `createWalletStore` with read-only helpers needed by reconciliation.

Add:
- `listWalletsForReconciliation({ limit, updatedAfter })`
- `listLedgerEntriesForUser({ userId, afterCreatedAt, limit })`

Rules:
- `listWalletsForReconciliation` returns wallet docs ordered by `updatedAt asc`
- reconciliation batch scans wallet documents, not all ledger rows globally
- `listLedgerEntriesForUser` returns all ledger rows for one user ordered by `createdAt asc`, then `ledgerId asc` as a deterministic tie-break

Keep helpers read-only and internal to the server worker path. Do not add HTTP routes.

#### 3. Add a new worker reconciler
Create `createWalletBalanceReconciler` alongside the existing deposit and withdrawal reconcilers.

Behavior:
- scan a small batch of wallet docs each cycle
- for each wallet, load its ledger rows
- compute expected state from the reducer
- compare expected projection to stored wallet fields from `serializeWallet`
- classify the result as:
  - `ok`
  - `stored_balance_mismatch`
  - `ledger_integrity_mismatch`
  - `missing_wallet_doc` only if later reused for ledger-first scans; not needed in v1 wallet-driven scan
- emit structured logs for mismatches with:
  - `userId`
  - stored values
  - expected values
  - mismatch fields
  - classification
  - ledger count
- return a summary object like the existing reconcilers:
  - `scanned`
  - `healthy`
  - `mismatched`
  - `invalidLedger`
  - `errored`

Do not mutate wallet docs in this reconciler in v1.

#### 4. Wire it into the existing worker reconciliation group
Register the new reconciler in `server/worker.js` using the same pattern as deposit and withdrawal reconciliation.

Defaults:
- reuse existing wallet reconcile interval
- use a conservative batch size, such as 25 wallets per pass
- no concurrency above the current wallet reconciliation concurrency setting
- log event names:
  - per-item failure: `wallet_balance_reconcile_item_failed`
  - per-run completion: `wallet_balance_reconcile_completed`
  - mismatch found: `wallet_balance_mismatch_detected`

No new env vars in v1 unless the existing wallet reconcile config cannot be reused cleanly.

#### 5. Keep write paths unchanged for now
Do not change:
- deposit crediting
- QR payment writes
- withdrawal locking/finalization/reversal
- mobile wallet reads

The reconciler is an observability and safety layer first. Only after mismatch rates are understood should auto-repair be considered.

### Public APIs / Interfaces

No external API changes.

Internal additions:
- new service factory: `createWalletBalanceReconciler(...)`
- new wallet store methods:
  - `listWalletsForReconciliation(...)`
  - `listLedgerEntriesForUser(...)`

No changes to Flutter client contracts or wallet document shape in this phase.

### Test Plan

Add targeted server tests only.

Reducer tests:
- deposit replay produces expected available balance and deposit totals
- QR sent and QR received replay correctly
- withdrawal lock then success replays correctly
- withdrawal lock then reversal replays correctly
- unsupported ledger type fails with `ledger_integrity_mismatch`
- negative intermediate balance fails with `ledger_integrity_mismatch`

Wallet store helper tests:
- wallet scan returns wallets in deterministic order
- ledger listing returns only one user’s ledger rows in deterministic order

Reconciler tests:
- healthy wallet returns no mismatch
- stored wallet mismatch is reported with expected vs stored values
- invalid ledger sequence is classified separately from projection mismatch
- reconciler summary counts are correct
- worker wiring includes the new reconciler without breaking existing wallet reconciler tests

### Assumptions and Defaults

- `wallet_ledger` is the canonical source for balance reconstruction.
- `wallets/{userId}` remains the read model used by the app.
- Opening balance is assumed to be zero in v1 because the current wallet flow appears to begin from zero-created wallets; if historical imported balances exist, that must be added before rollout.
- `totalReceived` is included in reconciliation because driver QR credits already maintain it in the wallet doc.
- Auto-repair is intentionally out of scope for v1 to avoid silent money mutations.
- No backfill job or admin UI is included in this phase; logs and test coverage are sufficient for the first rollout.
