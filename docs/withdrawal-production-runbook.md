# Withdrawal production runbook

## Architecture

Each accepted withdrawal locks the wallet funds and creates the withdrawal, provider attempt, accounting records, idempotency record, and `withdrawal_jobs` document in one Firestore transaction. The API returns `202` after that commit. The worker leases the job, dispatches the exact locked provider payload, and verifies the provider result until it reaches a terminal state.

Temporary network failures, gateway outages, rate limits, and long running provider states remain `processing`. `review_required` is reserved for evidence that cannot be resolved automatically, including a payload fingerprint mismatch, conflicting provider identity, missing linked records, or a broken wallet pending balance invariant.

Flutterwave webhooks are authenticated, stored in `withdrawal_webhook_events`, and used to wake the job. Provider verification runs in the worker. Webhook delivery does not depend on a synchronous Flutterwave read.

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

The current operating decision uses manual dashboard polling and this admin endpoint. No proactive paging integration is configured.

## Incident actions

- Stop new withdrawals with `WITHDRAWALS_ENABLED=false`. Keep the job runner enabled so locked withdrawals continue to resolve.
- Do not delete or recreate jobs to force a retry. Verification and gateway journal lookups use the original provider reference and idempotency key. An expired gateway lease does not authorize another submission.
- Do not return funds while the provider outcome is unknown. Use provider verification first.
- For `PROVIDER_IDENTITY_MISMATCH`, compare the locked attempt, gateway journal entry, and Flutterwave transfer before any manual balance change.
- For `PENDING_BALANCE_INVARIANT_BROKEN`, reconcile the wallet ledger, pending balance, and withdrawal accounting journal before changing the record.
- For `FINALIZED_REVERSAL_ACCOUNTING_INVARIANT_BROKEN`, confirm the provider reversal and reconcile the wallet available balance and total withdrawn amount before returning funds.
- If the Fly volume is unavailable, restore it from a snapshot or reattach the original volume. Keep withdrawals disabled until signed readiness and the admin health endpoint are healthy.

## Rollback

Set `WITHDRAWALS_ENABLED=false` first. Keep the worker and gateway running until all already locked withdrawals are terminal or explicitly resolved. Rolling the API back to synchronous dispatch while queued jobs exist can create two dispatch paths, so leave `WITHDRAWAL_ASYNC_DISPATCH_ENABLED=true` during draining.


## Recover after gateway journal or volume loss

1. Set WITHDRAWALS_ENABLED=false on the API and PAYOUT_SUBMISSIONS_PAUSED=true on the worker and gateway. Leave signed transfer retrieval available. Check that both pause settings took effect before resuming operation or moving the journal.
2. Restore the gateway journal from a protected off-volume backup on a replacement volume. Create backups using node backup-journal.js SOURCE DESTINATION in the gateway directory. The SQLite backup reads the live database consistently, verifies its integrity, and refuses an existing destination. Retain the separate HMAC key in the existing secrets store.
3. While submissions stay paused, inspect all nonterminal attempts that reached dispatch. Compare their original references against Flutterwave. Use the existing admin reverify operation with the provider transfer ID when the original reference is found. The API verifies ID, reference, currency and amount before finalizing. Unresolved attempts remain held and assigned for review.
4. Check signed gateway and dispatcher readiness. Resume worker and gateway submissions and observe queue drainage before accepting new withdrawal requests. Recovery uses the gateway replay endpoint, which returns a saved terminal result or refers the attempt for review. An old backup without the operation cannot send the transfer.
5. For the staging rehearsal, take a backup, submit a transfer, interrupt the worker before its response is saved, and restore that older backup onto a replacement volume. Verify the original provider reference and finalize once. Repeat with provider state unknown and confirm the hold stays intact. Retain provider evidence, dispatcher logs and hold, payout and reversal postings.

Alert on degraded gateway or dispatcher readiness using the existing deep and withdrawal health endpoints. Monitor the age of due jobs and provider-unknown and review-required attempts. Keep QR API and app p95/p99 against their certified envelopes and alert when they exceed baseline or terminal errors rise. Use the daily close report to alert on unmatched evidence and carry unresolved cases to the next review. Configure and prove alert delivery on staging before enabling production wallet traffic.
