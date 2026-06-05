## Group-Based Shared Scheduled Batch Fullness

### Summary
Replace the current seat-sum batch fullness rule with a fleet-shaped group rule for shared scheduled rides.

Chosen decisions:
- The `10 tricycles` limit applies **per scheduled batch**: `pickupId + destinationId + scheduledDepartureAt`.
- Keep existing envs:
  - `SHARED_RIDE_SEAT_CAPACITY` = tricycle capacity
  - `SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH` = max tricycles per batch
- Batch fullness uses **all non-cancelled groups**, not only full groups.
- A single request must fit into **one group**; do not split one request across multiple groups.

New acceptance rule:
- Try to join the oldest compatible open group first.
- If no open group can fit the request, create a new group only if the batch still has fewer than `maxDriversPerBatch` groups.
- Return `SCHEDULED_BATCH_FULL` only when:
  - no existing open group can fit the request, and
  - active group count for the batch is already `>= maxDriversPerBatch`.

This prioritizes:
1. Robustness: never over-promise more tricycles than the batch can serve.
2. Simplicity: one group equals one tricycle.
3. Production readiness: backward-compatible envs, deterministic behavior, and clear tests.

### Implementation Changes
- **Backend create logic**
  - Replace seat-sum fullness checks in SQLite workflow and Supabase RPC with:
    - `activeGroupCount(batch)` over non-cancelled scheduled shared groups
    - `findJoinableOpenGroup(batch, requestedSeats)` over `waiting_for_match` groups with enough remaining seats
  - Preserve current oldest-group-first join behavior.
  - Keep group capacity enforcement at `seatCapacity` per group.
  - Keep `scheduled_confirmed` transition when a group reaches exact capacity.
  - Keep `scheduled_dispatching` / later dispatch flow unchanged.

- **Fullness semantics**
  - Count every non-cancelled scheduled shared group in the batch toward tricycle usage, including partial groups.
  - Do not count cancelled groups.
  - Do not create an 11th group, even if total booked seats are below `seatCapacity * maxDriversPerBatch`.
  - If 10 groups exist and one still has room, accept into that group.
  - If 10 groups exist and none has room for the request, reject with `SCHEDULED_BATCH_FULL`.

- **Alternatives**
  - Keep alternative-time suggestions.
  - A suggested alternative is eligible only if:
    - its dispatch window is still open,
    - the batch has a joinable group, or
    - the batch has fewer than `maxDriversPerBatch` groups and can open a new one.
  - Stop using seat-sum available capacity as the deciding factor for eligibility.
  - Keep the current payload shape for alternatives so mobile does not need a contract redesign.
  - Compute `availableSeats` as best-effort UI data:
    - if there is a joinable open group, return its remaining seats;
    - if a new group can still be opened, return `seatCapacity`;
    - if neither is true, do not suggest the alternative.

- **Config and compatibility**
  - Keep `getRideConfig()` response shape unchanged:
    - `sharedRide.seatCapacity`
    - `sharedScheduledRide.maxDriversPerBatch`
    - `sharedScheduledRide.batchCapacity`
  - `batchCapacity` remains derived for UI/backward compatibility, but backend fullness no longer depends on total seat sums.
  - Keep existing env names and document their fleet meaning in code comments and deployment docs.

- **Mobile behavior**
  - No UX redesign required.
  - Existing full-batch dialog continues to work.
  - Update explanatory copy only where needed so internal meaning is accurate:
    - a batch is full when all tricycle slots for that time are already occupied and no open group can fit the rider.
  - Preserve explicit user selection before switching to an alternative time.

- **Database test coverage**
  - Update or add pgTAP coverage for Supabase `api.create_ride_request(...)` to prove:
    - partial groups count toward group limit,
    - new groups are created only until `maxDriversPerBatch`,
    - `SCHEDULED_BATCH_FULL` occurs only when group limit is reached and no open group fits,
    - alternatives include next valid route-time batches under the new rule.

### Test Plan
- **SQLite / backend unit-integration**
  - Request joins existing open scheduled group when enough seats remain.
  - Request creates a second, third, ... tenth scheduled group when no open group fits.
  - Request is rejected on the 11th required group with `SCHEDULED_BATCH_FULL`.
  - Request is still accepted when 10 groups exist but one open group has enough remaining seats.
  - Multi-seat request is rejected when 10 groups exist and no single open group can fit that seat count.
  - Cancelled scheduled groups no longer count toward group limit.
  - Existing scheduled cancel flow still reopens confirmed groups correctly and reduces effective group usage if a group becomes cancelled.

- **Supabase SQL / pgTAP**
  - Same acceptance and rejection scenarios as SQLite parity.
  - `scheduled_batch_full` alternatives remain route-matched, dispatch-window-valid, and derived from group availability rather than seat sums.
  - Dispatch-cutoff rejection still works with the new group fullness logic.

- **Controller/API**
  - `SCHEDULED_BATCH_FULL` response shape remains stable.
  - `INVALID_SCHEDULED_RIDE` still covers closed dispatch windows.
  - `getRideConfig()` continues exposing existing env-derived values.

- **Mobile**
  - No regression in parsing `SCHEDULED_BATCH_FULL`.
  - Alternative selection still updates the selected day/time and requires explicit resubmission.
  - Existing schedule option filtering and waiting-state UX remain unchanged.

### Assumptions
- `SHARED_RIDE_SEAT_CAPACITY` will be set to `6` for tricycles.
- `SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH` will be set to `10`.
- The tricycle limit is **per route-time batch**, not a globally shared fleet pool across concurrent batches.
- One student request must stay together inside one group; no cross-group splitting.
- Existing status model remains:
  - partial scheduled group: `waiting_for_match`
  - full scheduled group: `scheduled_confirmed`
  - later dispatch flow unchanged
- `batchCapacity` stays in config/response for compatibility, even though fullness is now group-based.
