# Wallet and scan-to-pay architecture

## Trust boundary

Flutter clients authenticate with Firebase and call the wallet API with an ID token. Clients may read only the Firestore views allowed by security rules; they do not write balances or financial records. The API validates identity/role and owns all money movement.

Firestore is authoritative for wallets, immutable transactions, ledgers, accounting entries, receipts, withdrawals, idempotency, and reconciliation state. `wallet_activity` is a server-produced per-user projection used to render a unified transaction feed efficiently.

## Deposit flow

```text
Flutter -> POST /wallet/deposit/initiate
        -> API creates pending deposit and provider checkout
        -> Flutter opens provider checkout
        -> provider redirect or webhook
        -> API verifies provider result
        -> one idempotent wallet credit + ledger/journal/activity result
        -> balance/activity listeners reconcile the UI
```

The redirect is a convenience path; the verified webhook and reconciliation worker provide recovery. Repeated callbacks cannot credit the same deposit twice.

## QR payment flow

```text
Flutter scans driver QR/payment code
        -> API resolves eligible driver profile
        -> client displays identity and local amount + ₦10 charge preview
        -> authenticated student submits intent ID, amount, and verified PIN
        -> Firestore transaction atomically records debit, credit, journal, receipt, and activity
        -> API returns the committed receipt
        -> shared balance/activity listeners reconcile both users
```

The API recalculates and validates the amount and service charge. The payment intent ID is the idempotency identity: an uncertain client response is recovered by reading the already-completed payment and returning its stored receipt without moving money again.

## Driver read path

One app-wide coordinator owns a balance stream and a unified activity stream. Cache data can render quickly, while independent freshness markers indicate whether each source has been confirmed by the server. The Home latest-transaction popup and full history reuse the same activity state; popup acknowledgements remain local and user-scoped.

## Withdrawal flow

The API validates eligibility, PIN, balance, limits, and payout account, then atomically locks funds and creates an idempotent withdrawal/job. The isolated payout gateway durably journals provider dispatch. Webhooks and reconciliation move withdrawals to terminal success/failure states and produce/replace the safe activity projection. Pending client recovery is bounded and single-flight.

## Worker and health

The wallet worker independently schedules deposit, payment, withdrawal, activity-projection, withdrawal-job, and account-deletion reconciliation. Jobs cannot overlap with themselves, use bounded backoff, isolate failures, and publish expiring per-job health plus instance heartbeats to `wallet_worker_runtime`.

`/health` is cheap process liveness. `/health/deep` checks Firestore, fresh wallet-worker state, withdrawal dispatcher readiness, and API write/latency observability while retaining the `apiHealth` response used by operations tooling.

## Account deletion and notifications

Account deletion is an idempotent saga. It first fences wallet mutations and rejects any non-zero/pending balance, active withdrawal, or pending deposit checkout, then disables and anonymizes the QR profile, removes reusable bank details, notification tokens, and the wallet PIN credential, removes Auth, anonymizes the user profile, and retains immutable financial audit records.

FCM tokens are stored server-side under a SHA-256 token hash with timestamps, idempotent registration, token replacement, a per-user device limit, and deletion cleanup. Notifications are optional and never on the payment-critical path.
