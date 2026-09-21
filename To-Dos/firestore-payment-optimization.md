Recommended low-amplification Firestore design
A safe near-term target is approximately 4–5 reads and 4–6 writes for a new successful payment, with one transaction and no synchronous post-processing.
1. Replace three attempt-state writes with one immutable payment
The current received → authorized → successful progression is unnecessary for an entirely internal wallet transfer.
Use one payments/{paymentIntentId} document as all of:
- Payment identity
- Idempotency record
- Journal header
- Final status
- Pricing snapshot
- Balanced debit and credit lines
Only final success should be written on the happy path. Failed PIN attempts can have a separate security/audit path.
This removes:
- Start-attempt transaction
- Authorized-attempt transaction
- Successful-attempt rewrite
- Separate idempotency document
- Much of the attempt index fanout
2. Make idempotent recovery a true fast path
When the client identifies a request as recovery:
1. Read payments/{paymentIntentId}.
2. Confirm it belongs to the authenticated student.
3. If completed, return the stored receipt.
Target: 1 read, 0 writes, without repeating PIN verification or changing attempt state. Returning an already-completed payment does not move money again.
3. Stop writing PIN state on every successful payment
A correct PIN should not rewrite wallet_security when:
- failedAttempts == 0
- There is no active lock
- No security state changed
If failed counters must be cleared, fold that conditional update into the principal payment transaction. Password hashing must remain outside retryable transaction callbacks so that Firestore retries do not repeat expensive cryptographic work.
For stronger authorization, issue a short-lived, signed payment authorization bound to:
- Student
- Driver
- Amount and fee
- Payment-intent ID
- Security/PIN version
- Expiration and nonce
The money transaction can validate the signature locally and atomically consume the intent.
4. Remove profile documents from the money transaction
The student profile is read only to copy a display name. That is not a financial invariant and should not hold wallet locks open.
Driver presentation information should come from the payment intent or be added to a receipt projection asynchronously. The financial transaction should operate on stable account IDs, not names.
Driver eligibility can be validated when issuing a short-lived payment intent. If immediate suspension is required, maintain a minimal eligibility/version record rather than reading the complete driver profile.
5. Avoid reading the driver wallet for ordinary credits
The driver side only needs an atomic credit. Firestore can update monetary counters using an atomic increment without first reading the driver balance.
The transaction would:
- Read and validate the student balance
- Atomically decrement the student balance
- Atomically increment the driver balance
- Write the immutable balanced journal/payment
- Write an outbox event if required
This removes the driver-wallet read and substantially shortens the high-contention transaction. It does not eliminate the physical single-document write limit, but it prevents every incoming payment from locking and version-checking the driver wallet first.
Withdrawals still need a strongly consistent balance check.
6. Eliminate heuristic duplicate detection
The query in [walletStore.js (line 5206)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:5206) treats two nearby payments with the same driver and amount as suspicious only after both payments have succeeded.
Replace it with a server-issued, unique payment-intent ID:
- All retries and devices for the same intended payment use the same ID.
- A database uniqueness guarantee prevents the second debit.
- Two genuinely separate purchases for the same amount remain valid.
Heuristic analysis can remain as asynchronous fraud analytics, but it should not delay the payment response.
7. Make transaction history a derived read model
The app currently merges multiple live Firestore queries for deposits, sent payments, received payments, and withdrawals.
Instead:
- Keep the immutable financial journal authoritative.
- Build one per-user wallet_activity feed asynchronously.
- Subscribe only while the wallet/history screen is visible.
- Maintain one shared app-wide balance stream, rather than opening another listener on the payment screen.
- Use the committed HTTP response to update the UI immediately, then reconcile with the shared balance stream.
8. Reduce index fanout
The current indexes include numerous combinations for mutable payment-attempt fields, and there are no broad single-field exemptions.
The optimized design should:
- Avoid indexing status fields that are never queried
- Exempt display names, metadata, failure messages, tokens, and large payloads
- Retain only indexes required by concrete production queries
- Avoid repeatedly changing indexed status fields
- Use scattered IDs rather than sequential payment document IDs
Firestore identifies index fanout as a principal contributor to write latency, and recommends keeping transactions small and avoiding high write rates to a single document: Firestore best practices.
Proposed target transaction
A compact but auditable Firestore payment could be:
Reads
1. Payment intent/idempotency document
2. Student wallet
3. Minimal security/version state, if it was not represented by a signed authorization
4. Optional receiver-eligibility version
Writes
1. Student wallet debit
2. Driver wallet atomic increment
3. Immutable payment/journal document containing balanced debit and credit lines
4. Outbox event for notifications and read-model projection
5. Conditional security reset, only when necessary
That is roughly 4 reads and 4–5 writes, compared with the present normal 12 reads and 10 writes, while retaining atomic debit/credit, idempotency, an auditable journal, and asynchronous delivery.
Commercial-scale recommendation
Even after these improvements, Firestore retains a structural problem: every payment to a busy driver updates the same wallet document. Reducing the transaction duration helps considerably, but a single driver remains a hot write key.
For a commercial system targeting millions of daily payments, my recommended final boundary is:
- An ACID relational ledger, such as managed PostgreSQL, for balances, payment intents, idempotency, journal entries, reversals, and withdrawals
- One stored procedure or database transaction per payment
- A transactional outbox for downstream processing
- Firestore retained only as an asynchronous mobile-facing projection for balance and activity updates
The core money movement would then require one database round trip, while notifications, receipts, analytics, fraud heuristics, and Firebase projections happen after commit. Core debit and credit must never be split into asynchronous operations merely to reduce latency.