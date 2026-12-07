# Self-Healing Ambiguous Withdrawal Recovery

## Implementation status

Implemented behind `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=false`. The code is deployable while disabled and fails closed if the API/worker expects recovery but the gateway does not advertise `ambiguous_recovery_v1`. Production activation remains intentionally blocked until Flutterwave confirms the retention period and replay evidence for the exact live `/direct-transfers` contract; the public documentation does not state the TTL.

Official contract sources consulted:

- [Flutterwave v4 idempotency](https://developer.flutterwave.com/v4.0/docs/idempotency): retry network and `5xx` failures with the same idempotency key; repeated POSTs return the original result; cache hits can be identified by `X-Idempotency-Cache-Hit`.
- [Flutterwave v4 direct transfer endpoint](https://developer.flutterwave.com/v4.0.0/reference/direct_transfers_post): the exact provider endpoint used by the gateway.
- [Flutterwave webhook guidance](https://developer.flutterwave.com/docs/webhooks): authenticate webhook payloads and re-query the API before acting on financial state.

The operational activation procedure is in [withdrawal-production-runbook.md](../docs/withdrawal-production-runbook.md#activate-self-healing-ambiguous-recovery).

## Summary

Add a journal-fenced recovery operation that repeats the exact Flutterwave request with the original body, idempotency key, reference and trace ID. It must never create a second payout identity or automatically refund an unproven outcome.

Recovery remains active when ordinary payout submissions are paused. Signed webhooks may provide only a candidate transfer ID, which must be independently retrieved and verified. Production activation requires Flutterwave confirmation for `/direct-transfers`, staging fault tests and a paused minimum-amount live canary.

## Implementation Changes

### Gateway journal and recovery API

- Add recovery metadata to the SQLite journal: recovery count, lease token/expiry, last recovery time/error/status and next recovery time. Migrate additively without rewriting existing rows.
- Implement an atomic, lease-fenced recovery claim in [journal.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/payout-gateway/journal.js:83). Require matching payload digest, withdrawal ID, attempt ID and provider reference.
- Add `POST /internal/v1/transfers:recover` in [server.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/payout-gateway/server.js:415). Keep `/transfers:replay` read-only.
- Recovery must reissue the exact original provider POST. A payload mismatch, active recovery lease or journal identity conflict must prevent provider contact.
- Return stored `completed` or `rejected` results immediately. Fence completion/failure writes with the recovery lease token.
- Expose `ambiguous_recovery_v1` in gateway readiness capabilities so mixed-version deployments fail closed.
- Do not store decrypted bank-account details in the journal.

### Provider classification and retry policy

- Preserve Flutterwave response headers so recovery can detect `X-Idempotency-Cache-Hit` or an equivalent confirmed signal.
- Classify valid `2xx` responses as recovered only after transfer ID, reference, amount and currency match.
- Automatically reverse funds only for:
  - A rejection durably journaled during the original request; or
  - A recovery rejection proven to represent the original idempotent operation through cache-hit/equivalent evidence.
- Treat timeouts, socket failures, `408`, `425`, `429`, `5xx`, authentication failures and unproven recovery-time `4xx` responses as unknown. Keep funds held.
- Treat payload, idempotency or provider-identity conflicts as contradictions requiring review.
- Retry using full-jitter caps of 5s, 15s, 30s, 1m, 2m and 5m thereafter, honoring a valid provider `Retry-After`.
- Require `PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS` when recovery is enabled. Permit money-moving POST recovery only until 90% of the confirmed TTL.
- After that boundary, set the internal dispatch status to `dispatch_recovery_stalled`, keep the withdrawal driver-visible as `processing`, perform read-only checks every 30 minutes and wake immediately on webhook evidence. Never auto-refund because time elapsed.

### Worker and webhook integration

- Add `recoverDirectBankTransfer(input)` to the gateway client and use it from [walletWithdrawalJobRunner.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/services/walletWithdrawalJobRunner.js:319) after the existing Firestore recovery claim.
- Preserve the original attempt, payload fingerprint, provider key, reference and trace ID. Never create a replacement attempt for recovery.
- On recovered identity, transactionally persist the provider transfer ID and advance the existing job to normal provider verification.
- Add `candidateProviderTransferId` and candidate evidence fields to an unresolved attempt.
- A signed webhook may set a candidate only when its reference matches the active unresolved attempt. Conflicting candidates become contradictions.
- Before POST recovery, prefer the read-only candidate path: retrieve the candidate transfer through the gateway and verify ID, reference, amount and currency. Promote it only after successful verification.
- `PAYOUT_SUBMISSIONS_PAUSED` blocks first submissions but does not block ambiguous recovery. No separate recovery-pause switch will be introduced.
- Gate the feature with `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED=false` by default for deployment and rollback.

### Operations and rollout

- Warn on an unresolved ambiguous withdrawal at 10 minutes and send a critical page at 60 minutes. Include withdrawal ID, attempt ID, ambiguity age and recovery count, but no bank details.
- Keep the driver-facing status and wording as `processing`; recovery detail is operator-only.
- Obtain Flutterwave confirmation covering exact `/direct-transfers` replay semantics, idempotency retention, cache-hit evidence, behavior after expiry and reference lookup availability.
- Deploy gateway schema/API first with recovery disabled, then worker support. Enable only when gateway readiness advertises `ambiguous_recovery_v1`.
- Add a temporary production canary-driver allowlist so public withdrawal admission remains closed during the live canary.
- Pass sandbox/staging fault injection, then run one minimum-amount live withdrawal whose first provider response is deliberately lost. Confirm one provider transfer, automatic recovery, verification and accounting settlement before removing the allowlist.
- Roll back by disabling `PAYOUT_AMBIGUOUS_RECOVERY_ENABLED`; existing unknown withdrawals remain safely held and recoverable through the existing operator process.

## Test Plan

- Drop the provider response after acceptance; exact-key recovery returns the original transfer.
- Crash after the provider responds but before journal completion; restart and recover once.
- Crash after acquiring the recovery lease; recover after lease expiry.
- Race two workers and two gateway requests; only one active recovery claim reaches Flutterwave.
- Reject same-key requests with altered payload, metadata, reference or fingerprint before provider contact.
- Exercise repeated `5xx`, timeout, rate-limit and network failures followed by successful recovery.
- Prove unverified `401`, `403` and `4xx` recovery responses never release funds.
- Prove journaled or cache-proven rejection reverses the hold exactly once.
- Verify signed webhook candidate promotion through provider retrieval; reject forged, mismatching and conflicting candidates.
- Verify the 90%-TTL boundary blocks further POST recovery while read-only recovery and webhook wake-up continue.
- Verify normal submission pause does not stop recovery.
- Verify the driver continues to see `processing`, while 10-minute warning and 60-minute critical alerts reach and are acknowledged by an operator.
- Rerun gateway, server, Firestore-emulator and Flutter withdrawal suites with no regressions.

## Locked Assumptions

- Flutterwave confirmation is a hard production activation gate.
- Automatic POST recovery uses 90% of the confirmed provider idempotency TTL.
- Recovery continues while ordinary payout submissions are paused.
- Webhooks provide candidate evidence only and are never authoritative.
- Only cache-proven or previously journaled rejection can automatically return funds.
- Unknown or stalled outcomes remain held indefinitely until verified.
- Driver UX remains unchanged as `processing`.
- Operational alert thresholds are 10 minutes warning and 60 minutes critical.

## Delivered safeguards

- Additive SQLite migration, atomic recovery lease claim, token-fenced terminal writes, and late-writer protection.
- Exact request replay using the existing attempt, provider idempotency key, reference, trace ID, callback, amount, currency, narration, beneficiary and metadata.
- Read-only webhook candidate verification before provider identity promotion.
- Full-jitter recovery scheduling, `Retry-After` support, durable stalled state at the 90%-TTL boundary, and deduplicated structured warning/critical events.
- Gateway capability negotiation, default-off API/worker/gateway flags, canary-driver admission, operational health sampling and rollback without refunding unknown outcomes.
- Failure-injection coverage for lost responses, unknown `4xx`, lease fencing, stale writes, TTL expiry, webhook conflicts, candidate verification and pause behavior.
- Production-readiness audit hardening: failed signed readiness now fences job leasing; provably unsent retryable dispatches return the same attempt to `pending`; stale identical persistence is idempotent while conflicting identities still require review; provider retrieval no longer reuses the POST idempotency key.
