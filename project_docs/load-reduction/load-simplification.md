Cut first: highest gain, lowest risk
-Remove iterative radius-based dispatch
Stop expanding search radius in steps.
At dispatch open, do one bounded candidate selection:pick top N nearby eligible drivers
create offers once
optionally do one fallback pass later if nobody accepts

No repeated expansion loops, no repeated offer snapshot churn.
--------------------------------------------------------------------------
Stop pushing driver.availability.refreshed through the main worker path
This is the biggest likely queue-noise source.
Driver location updates should mostly just update the driver-location store.
Scheduled dispatch should read from that store directly when it needs candidates.
If you must keep availability refresh events, move them to a separate low-priority queue, not the same queue as ride lifecycle.

Make request creation one transactional operation
One RPC / one transaction should:validate request
join existing open pool or create one
insert passenger row
update seat counts
return the final authoritative snapshot

Avoid write-then-fetch-then-adjust chains.

Emit outbox only for material ride changes
Keep outbox events for:group formed
dispatch opened
driver assigned
pickup reminders
picked up / in progress / completed / cancelled / missed
matching failed

Do not enqueue outbox events for internal bookkeeping that users never see.

Publish realtime only on meaningful snapshot changes
Publish only when these change:status
studentStatusDetail
seat count during matching
assigned driver details
payment status / payable amount
terminal state

Do not broadcast for mere updatedAt changes or internal retry steps.

Collapse internal state transitions
Keep only the minimum durable phases:request created / waiting for match
grouped
dispatching / searching
accepted
picked up / in progress
completed / cancelled / missed

Anything else should be a derived UI/detail label, not a separate heavy backend transition unless it truly matters.

What to change in the scheduled flow
Booking
One write path.
No post-booking reconciliation unless absolutely required.

Grouping
Group once by route + slot + capacity.
Avoid repeated regrouping churn unless a passenger cancels before dispatch.
After dispatch starts, freeze the pooled ride composition unless there is a very explicit replacement rule.

Dispatch
Replace “search process” with:load top candidate drivers
create bounded offers
wait for one atomic accept
optional one fallback batch

No progressive radius steps.

Driver acceptance
Keep first-wins atomic claim.
Acceptance should update the ride once and emit one authoritative snapshot.

Lifecycle reminders
Time-driven worker should only handle:T-20
T-10
grace start
terminal reminders

It should not also do unrelated heavy work.

Worker / queue simplification
Separate critical from non-critical work
Critical:ride lifecycle
driver offer creation
notifications

Non-critical:driver availability refreshes
analytics/debug side effects
low-value sync tasks


Bulk where possible
Bulk insert driver offers
Bulk enqueue reminder events
Bulk read candidate drivers

Deduplicate aggressively
One event per ride per phase
One notification per ride per reminder type
One realtime publish per snapshot version

Client-side simplification
Do not poll aggressively
Realtime + persisted snapshot + manual refresh is enough
Recovery should be explicit and cheap

One authoritative screen
Keep ScheduledRideStatusScreen
UI should react only to the latest snapshot, not infer extra backend states

What must not be simplified away
atomic driver acceptance
passenger-scoped cancellation / terminal snapshots
correct payableAmountNaira
terminal recovery through /ride-status/{rideId}
idempotent notifications and lifecycle transitions
If you want the cleanest simplification target, the actual blueprint is:
one transactional request write
one bounded dispatch pass
one optional fallback dispatch pass
one snapshot publish per meaningful phase
one queue for critical ride work
zero nonessential events in that queue