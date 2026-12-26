WALLET ARCHITECTURE HARDENING

Make the books reconcilable. Use one posting model across every funding, payment, payout, fee, and reversal path. Use integer kobo for new accounting records. Rebuild balances from financial history and reconcile liabilities to provider and bank statements. 

Measure a campus rush on the current release. Run payments spread across drivers and payments concentrated on one driver, including a withdrawal from that driver during the burst. Measure p95/p99 confirmation, Firestore retries and aborts, write cost, and correctness after retries. Rerun native funding with provider response time and queue age measured separately, and audit every run intent.

Prove payout recovery before adding replicas. Interrupt the gateway after provider submission, recover against the original reference, and verify that the system sends no second transfer and releases no funds prematurely. Use that exercise to set the recovery target and decide when the gateway needs replicated storage.