5. Peak-load testing and staged rollout
Daily averages are insufficient because payment traffic arrives in bursts.
First define the launch capacity target:
- Expected peak payments per second.
- Maximum concurrent payments to one driver.
- Expected simultaneously connected drivers.
- Required P95 and P99 payment-confirmation latency.
- Acceptable payment and listener error rate.
Recommended test profile:
- Sustained test: intended peak traffic for several hours.
- Capacity test: twice the intended peak for at least 30 minutes.
- Spike test: five times peak for several minutes.
- Hot-driver test: many students paying the same driver concurrently.
- Reconnect test: thousands of clients reconnecting their two listeners together.
- Weak-network test: high latency, packet loss and connection interruption.
Measure:
- Payment HTTP P50/P95/P99 latency.
- Firestore transaction retries and contention failures.
- Balance and activity server-confirmation latency.
- Reads and writes per payment.
- Listener errors and reconnect rates.
- Withdrawal projection repair lag.
- Worker reconciliation duration.
- Duplicate money movement—this must remain zero.
- Balance/journal inconsistencies—this must remain zero.
Then ramp the Remote Config flag:
1. Internal/test drivers.
2. 1% of production drivers.
3. 5%.
4. 25%.
5. 50%.
6. 100%.
At every stage, wait for enough transactions and peak periods to evaluate the metrics. Stop the ramp if parity mismatches, listener errors, latency regressions or projection lag appear.
Rollback is setting unified_driver_wallet_activity_enabled to false. With the current implementation, the newly activated value is normally used on the next app launch, so rollback is safe but not necessarily instantaneous for already-running sessions.

1. How we’ll conduct the load test
First, define four capacity numbers:
- Expected payments per day.
- Expected busiest-second payment rate, or peak TPS.
- Maximum simultaneous payments to one driver.
- Number of drivers expected to have the app/listeners open simultaneously.
Daily average is only a starting point:
Average TPS = daily payments ÷ 86,400
If you expect 10 million payments daily, the average is about 116 TPS—but the lunchtime peak might be several times higher.
We should test at:
- 1× expected peak: required launch capacity.
- 2× peak: safety headroom.
- 5× peak: short spike-resilience test.
- Concentrated payments to one driver: contention test.
Flag usage
unified_driver_wallet_activity_enabled does not change how money moves. It selects the driver’s new balance/activity reading architecture.
Therefore:
- API payment-only testing: the flag does not matter.
- Driver confirmation, popup and activity-listener testing: the flag must be enabled.
- Enable it for staging test clients only.
- Keep it off for ordinary production drivers until testing passes.
- Restart test apps after activating the Remote Config value because the app normally uses the newly fetched value on the next launch.
We should also run a smaller comparison with the flag off, giving us a direct old-versus-new result.
Test sequence
Phase A: prepare staging
- Use staging Firebase and staging API/worker deployments.
- Use artificial students and drivers.
- Give test students synthetic wallet balances.
- Ensure notifications or provider integrations cannot reach real users.
- Deploy the production-equivalent rules and indexes.
- Enable the unified flag for the test devices.
- Verify one payment manually end-to-end.
Phase B: add timing measurements
Record these events using one correlation ID:
Student taps Pay
        ↓
API receives request
        ↓
Firestore commits payment
        ↓
Student receives receipt
        ↓
Driver listener receives transaction
        ↓
Driver screen/popup renders it
This lets us determine whether a delay came from:
- The student’s network.
- The API.
- Firestore.
- The HTTP response.
- The driver’s Firestore listener.
- The driver’s network or UI.
Phase C: correctness test
Before generating significant traffic, verify:
- Exactly one debit per payment request.
- Exactly one driver credit.
- Exactly one payment document.
- Correct service charge.
- Correct student and driver balances.
- Correct journal entries.
- Duplicate retries return the original receipt.
- Driver activity shows the transaction.
- No payment is lost if the client disconnects after money commits.
Any financial mismatch immediately stops testing.
Phase D: gradual load ramp
Do not jump directly from zero to maximum traffic.
A representative ramp might be:
10% → 25% → 50% → 75% → 100% of launch peak
Hold each level long enough to observe stable P95/P99 values.
For a new or relatively empty Firestore workload, Google recommends gradually increasing traffic rather than suddenly generating large write bursts—the documented starting pattern is 500 operations/second followed by increases of up to 50% every five minutes. Firestore scaling guidance
Phase E: test important failure patterns
Run separate scenarios:
- Payments spread across many drivers.
- Many simultaneous payments to one driver.
- Duplicate submissions using the same request ID.
- Different request IDs submitted accidentally by the same student.
- Client disconnect immediately before or after the commit.
- API restart during traffic.
- Worker restart during withdrawal reconciliation.
- Thousands of drivers opening the app simultaneously.
- Listener disconnection and reconnection storm.
- Weak student network.
- Weak driver network.
- Driver cold app open immediately after receiving payment.
Firestore specifically warns that sustained concurrent writes to one document can cause contention, so the “many students paying one driver” test must be measured separately. Firestore contention guidance
Phase F: soak and spike tests
- Run 1× peak continuously for several hours.
- Run 2× peak for at least 30 minutes.
- Run 5× peak briefly to see how the system degrades.
- Return to normal traffic and verify recovery.
- Confirm projection repair backlog returns to zero.
Firestore recommends testing real-time listeners at the expected application scale; write pressure can also delay listener updates. Firestore real-time scaling guidance
Passing the load test
At 1× expected peak:
- Required P95/P99 latency passes.
- No double debits or credits.
- No incorrect balances.
- No missing journal entries.
- No sustained Firestore contention errors.
- Payment failure rate stays within the agreed limit.
- Activity-listener delay stays within its target.
- Recovery successfully resolves every ambiguous response.
At 2× peak:
- Financial correctness must still be perfect.
- Latency may be somewhat higher, but the system must remain stable.
At 5×:
- Controlled slowdown or temporary rejection is acceptable.
- Incorrect money movement is never acceptable.
2. Setting meaningful P95 and P99 latency
P95 and P99 describe the slow end of real usage:
- P95 of two seconds means 95 out of 100 payments finish within two seconds.
- P99 of four seconds means 99 out of 100 finish within four seconds.
At one million payments daily, 1% represents 10,000 payments. That makes P99 particularly important.
Don’t use one combined measurement
Use separate targets:
Measurement	What it reveals
API receive → Firestore commit	Backend and database performance
Pay tap → student receipt	Student’s actual payment experience
Commit → driver listener render	Driver notification speed
Driver cold open → server-confirmed balance/activity	Cold-open confirmation speed
Recovery start → stored receipt returned	Ambiguous-response recovery speed


If everything is combined into one number, a poor mobile connection can make a healthy backend look slow—or a fast backend metric can hide an awful user experience.
Recommended initial launch targets
These are sensible starting objectives, subject to your approval:
Path	P95	P99
API arrival → committed payment	≤1 second	≤2 seconds
Student tap → receipt on healthy network	≤2 seconds	≤4 seconds
Commit → already-open driver app renders payment	≤1 second	≤2 seconds
Driver cold open → confirmed balance and activity	≤2.5 seconds	≤5 seconds
Student tap → receipt on deliberately weak network	≤5 seconds	≤10 seconds
Idempotent completed-payment recovery	≤1.5 seconds	≤3 seconds


A weak-network profile should be defined consistently—for example:
- 250–400 ms round-trip latency.
- 1–2 Mbps throughput.
- 1–2% packet loss.
- Occasional brief disconnection.
The exact profile matters more than calling it “poor network.”
How to choose the final numbers
1. Decide how long a student will reasonably tolerate staring at “Processing.”
2. Decide how quickly a driver must reliably see payment before allowing the student to leave.
3. Set those as business targets before testing.
4. Run a low-load baseline to learn unavoidable network and regional latency.
5. If the baseline misses the target, investigate deployment region, network route or architecture.
6. Do not redefine the target merely to match slow results.
7. Apply the same targets at expected peak load.
Latency must also be paired with correctness/error targets. A fast response is meaningless if it says “unknown” or fails:
- Double debit/credit: exactly zero.
- Balance or journal inconsistency: exactly zero.
- Unrecovered ambiguous payment: exactly zero.
- Proposed API error rate at launch peak: below 0.1%.
- Every retry with the same payment request ID must return the same payment result.
Before constructing the load test, the remaining business decision is the expected launch peak TPS and maximum concurrent payments to one driver. The proposed latency targets above can then become the formal pass/fail criteria.