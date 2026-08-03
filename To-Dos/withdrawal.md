Add alerts for stuck or uncertain money movement. Alert on stale processing withdrawals, provider-status mismatches, repeated dispatch failures, webhook verification failures, reconciliation failures, and growing manual-review queues.

Provide a minimal admin recovery workflow. Authorized operators must be able to inspect evidence, retry safe pre-dispatch failures, mark for review, or return funds. Every action must be auditable and idempotent.

Create an append-only audit trail. Record the actor, timestamp, request ID, withdrawal ID, provider reference, state transition, reason, and before/after monetary values for every automated and administrative action.

implement 10 naira withdrawal charge. basically, the backend receives transfer request of amount-10