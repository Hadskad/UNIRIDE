# Withdrawal production runbook

## Architecture

Each accepted withdrawal locks the wallet funds and creates the withdrawal, provider attempt, accounting records, idempotency record, and `withdrawal_jobs` document in one Firestore transaction. The API returns `202` after that commit. The worker leases the job, dispatches the exact locked provider payload, and verifies the provider result until it reaches a terminal state.

Temporary network failures, gateway outages, rate limits, and long running provider states remain `processing`. When ambiguous recovery is enabled, the worker acquires a Firestore recovery lease and the gateway acquires a separate SQLite lease before repeating the exact provider POST with the original idempotency key and body. `review_required` is reserved for contradictory evidence, including a payload fingerprint mismatch, conflicting provider identity, missing linked records, or a broken wallet pending balance invariant.

The dispatcher does not lease new jobs while signed gateway readiness is failing. A retryable failure that is provably pre-provider (`dispatchOutcome=not_sent`) returns the same locked attempt from `dispatch_started` to `pending`; it is never converted into ambiguous recovery, refunded, or assigned a new attempt identity. Transfer retrieval is read-only and sends only the provider trace header—the payout idempotency key remains exclusive to the original/recovery POST.

Flutterwave webhooks are authenticated, stored in `withdrawal_webhook_events`, and used to wake the job. For an unresolved dispatch, a matching webhook transfer ID is candidate evidence only. The worker retrieves that transfer and verifies its ID, reference, amount and currency before persisting it as authoritative identity. Webhook delivery does not depend on a synchronous Flutterwave read.

The Fly gateway stores request nonces and payout operation results in a SQLite WAL database on the `payout_gateway_data` volume. It stores an HMAC payload digest and safe transfer metadata; it does not store bank account numbers.

## Required infrastructure

1. Deploy `firestore.indexes.json` and `firestore.rules`.
2. Confirm the TTL policy declared in `firestore.indexes.json` for `withdrawal_webhook_events.expireAt` reaches `READY`.
3. Create one Fly volume in `fra`:

   ```powershell
   fly volumes create payout_gateway_data --region fra --size 1 --app digicamp-payout-service
   ```

4. Generate a separate 32 byte base64 secret for `PAYOUT_JOURNAL_HMAC_SECRET`. Do not reuse the request signing secret.
   Keep this value stable and backed up with the volume. To rotate it, disable new withdrawals and drain all active jobs before changing the secret.
5. Configure all secrets listed in `payout-gateway/README.md`.
   Configure the same stable `WALLET_BANK_ACCOUNT_ENCRYPTION_KEY` on the API and withdrawal worker; the worker needs it to decrypt the bank account captured by the API.
6. Keep the gateway and withdrawal worker at one instance. The Firestore lease model is safe if a second worker starts accidentally, but the approved operating model uses one worker and one volume attached Fly Machine.

## Deployment order

1. Deploy the Firestore indexes and rules. Wait until all indexes report ready.
2. Create the Fly volume and set `PAYOUT_JOURNAL_HMAC_SECRET`.
3. Deploy the Fly gateway. Confirm `GET /healthz` returns `200`; the check verifies the journal is writable at startup and at least every 10 seconds thereafter.
4. Deploy the Render worker with `WITHDRAWAL_JOB_RUNNER_ENABLED=true`.
5. Confirm the dispatcher heartbeat is current and `gatewayReady` is true through `GET /admin/withdrawals/health`.
6. Preview legacy processing records:

   ```powershell
   cd server
   npm run backfill:withdrawal-jobs
   ```

7. Review the counts, then create only missing jobs:

   ```powershell
   npm run backfill:withdrawal-jobs -- --apply
   ```

   The command only selects active `processing` attempts. It does not change existing `review_required` records.

8. Deploy the API with `WITHDRAWAL_ASYNC_DISPATCH_ENABLED=true`. The API fails closed before locking funds when the dispatcher heartbeat or gateway readiness is unavailable.
9. Run one controlled minimum value withdrawal. Verify the API returns `202`, the job moves from `dispatch` to `verify`, the provider transfer uses the same reference and idempotency key, and final wallet and accounting balances reconcile.

## Health interpretation

`GET /admin/withdrawals/health` requires Firebase admin authentication and returns exact aggregate counts plus bounded record samples.

- `ok`: dispatcher and gateway are healthy and the queue is moving.
- `warning`: the oldest ready job is over 10 seconds old or a processing withdrawal is over 10 minutes old.
- `critical`: the dispatcher heartbeat is missing or over 2 minutes old, a ready job is over 1 minute old, a processing withdrawal is over 1 hour old, or any withdrawal requires review.

The worker emits a deduplicated `wallet_withdrawal_recovery_alert` warning at 10 minutes and error/critical event at 60 minutes. Production log routing must page the wallet operator on the critical event and retain the warning in the incident channel. `GET /admin/withdrawals/health` also reports exact ambiguous counts, oldest age, stalled count and a bounded sample. Alert delivery must be proven in staging before activation.

## Incident actions

- Stop new withdrawals with `WITHDRAWALS_ENABLED=false`. Keep the job runner enabled so locked withdrawals continue to resolve.
- `PAYOUT_SUBMISSIONS_PAUSED=true` stops first provider submissions but deliberately does not stop recovery of an already-admitted ambiguous operation. Disable `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED` on the worker and gateway if recovery itself must stop.
- Do not delete or recreate jobs to force a retry. Verification and gateway journal lookups use the original provider reference and idempotency key. An expired gateway lease does not authorize another submission.
- Do not return funds while the provider outcome is unknown. Use provider verification first.
- For `PROVIDER_IDENTITY_MISMATCH`, compare the locked attempt, gateway journal entry, and Flutterwave transfer before any manual balance change.
- For `PENDING_BALANCE_INVARIANT_BROKEN`, reconcile the wallet ledger, pending balance, and withdrawal accounting journal before changing the record.
- For `FINALIZED_REVERSAL_ACCOUNTING_INVARIANT_BROKEN`, confirm the provider reversal and reconcile the wallet available balance and total withdrawn amount before returning funds.
- If the Fly volume is unavailable, restore it from a snapshot or reattach the original volume. Keep withdrawals disabled until signed readiness and the admin health endpoint are healthy.

## Rollback

Set `WITHDRAWALS_ENABLED=false` first. Keep the worker and gateway running until all already locked withdrawals are terminal or explicitly resolved. Rolling the API back to synchronous dispatch while queued jobs exist can create two dispatch paths, so leave `WITHDRAWAL_ASYNC_DISPATCH_ENABLED=true` during draining.

## Activate self-healing ambiguous recovery

1. Obtain written Flutterwave confirmation for the live v4 `/direct-transfers` endpoint covering: identical-body same-key replay returning the original operation, the idempotency retention period, `X-Idempotency-Cache-Hit` behavior, behavior after retention expiry, and any merchant-reference lookup. Record the confirmed TTL in the release evidence. The public [idempotency documentation](https://developer.flutterwave.com/v4.0/docs/idempotency) defines same-key retry behavior but does not publish the retention duration.
2. Deploy `firestore.indexes.json` and wait for the `withdrawal_attempts(status, dispatchStatus)` index to become ready.
3. Deploy the gateway first with recovery still disabled. Confirm its additive journal migration completes, `/healthz` is healthy, backups work, and no secret or beneficiary details appear in logs or SQLite.
4. Deploy API and worker support with `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=false`. Confirm ordinary withdrawals, read-only replay and verification have no regression.
5. In isolated staging, set the confirmed TTL on the gateway as `PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS`, enable recovery on gateway and worker/API, and verify signed readiness includes `ambiguous_recovery_v1`.
6. Run the complete fault matrix in the implementation plan: lost response after acceptance, crash before journal completion, lease-holder crash, concurrent recovery, altered payload, transient failures, unproven `4xx`, cache-proven rejection, candidate webhook, restart/WAL recovery and the 90%-TTL cutoff. Unknown outcomes must remain held and no test may create two provider transfers.
7. Configure and prove the log alerts: warning event at 10 minutes and operator page at 60 minutes. Confirm the admin health endpoint exposes the same case without beneficiary data.
8. For production, first set `WITHDRAWALS_ENABLED=false`, `PAYOUT_SUBMISSIONS_PAUSED=true`, and manually set `WITHDRAWAL_CANARY_DRIVER_IDS_JSON=["<approved-driver-uid>"]` on the existing Render API service. Render ignores newly added `sync: false` variables when updating an existing Blueprint, so verify the deployed value in the dashboard rather than assuming Blueprint sync applied it. Deploy the gateway, then worker, then API. Enable recovery on all three only after readiness advertises the capability.
9. Keep ordinary submissions paused while validating recovery/readiness. Then unpause submissions and enable withdrawals for one minimum-value canary. Deliberately drop the first provider response using the certified fault mechanism; do not simulate this by changing the idempotency key or payload. Verify exactly one Flutterwave transfer, automatic identity recovery, provider retrieval, final wallet/accounting settlement and no review case.
10. Remove the canary allowlist only after the canary evidence and daily close reconcile. If any identity, amount, ledger, alert or provider-contract check fails, disable withdrawal admission and ambiguous recovery; do not refund an unknown result.

Automatic POST recovery stops at 90% of the configured provider TTL. The attempt then remains `dispatch_recovery_stalled`, driver-visible as `processing`, and is checked read-only every 30 minutes or immediately when webhook evidence arrives.


## Recover after gateway journal or volume loss

1. Set WITHDRAWALS_ENABLED=false on the API and PAYOUT_SUBMISSIONS_PAUSED=true on the worker and gateway. Leave signed transfer retrieval available. Check that both pause settings took effect before resuming operation or moving the journal.
2. Restore the gateway journal from a protected off-volume backup on a replacement volume. Create backups using node backup-journal.js SOURCE DESTINATION in the gateway directory. The SQLite backup reads the live database consistently, verifies its integrity, and refuses an existing destination. Retain the separate HMAC key in the existing secrets store.
3. While submissions stay paused, inspect all nonterminal attempts that reached dispatch. Compare their original references against Flutterwave. Use the existing admin reverify operation with the provider transfer ID when the original reference is found. The API verifies ID, reference, currency and amount before finalizing. Unresolved attempts remain held and assigned for review.
4. Check signed gateway and dispatcher readiness. Resume worker and gateway submissions and observe queue drainage before accepting new withdrawal requests. Read-only replay returns a saved terminal result. Automatic POST recovery is permitted only when the restored journal contains the exact matching operation, the feature is enabled, and the confirmed provider replay window remains open. An old backup without the operation cannot send the transfer.
5. For the staging rehearsal, take a backup, submit a transfer, interrupt the worker before its response is saved, and restore that older backup onto a replacement volume. Verify the original provider reference and finalize once. Repeat with provider state unknown and confirm the hold stays intact. Retain provider evidence, dispatcher logs and hold, payout and reversal postings.

Alert on degraded gateway or dispatcher readiness using the existing deep and withdrawal health endpoints. Monitor the age of due jobs and provider-unknown and review-required attempts. Keep QR API and app p95/p99 against their certified envelopes and alert when they exceed baseline or terminal errors rise. Use the daily close report to alert on unmatched evidence and carry unresolved cases to the next review. Configure and prove alert delivery on staging before enabling production wallet traffic.
