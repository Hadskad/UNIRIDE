## Current Batch Fullness Logic

### Summary
This file describes what the code does today.

In plain terms:
- The app first looks for a partially filled shared scheduled group for the **same pickup, same destination, and same departure time**.
- If it finds one with enough empty seats, the student joins that group.
- If it does not find one, the system tries to create a new group.
- Before creating that new group, the system checks how many non-cancelled scheduled shared groups already exist for that **departure time**.
- If that time slot has already reached the configured group limit, the request is rejected as full and nearby times are suggested.

Important: the hard limit is currently checked **by departure time only**, not by `pickup + destination + departure time`.

Current config meaning:
- `SHARED_RIDE_SEAT_CAPACITY` = seats inside one tricycle-sized group
- `SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH` = maximum number of groups allowed for one departure time

Current acceptance rule:
1. Find the route-time bucket: `pickupId + destinationId + scheduledDepartureAt`.
2. Try to join the oldest `waiting_for_match` group in that bucket that has enough free seats.
3. If one exists, add the student there.
4. If none exists, check the total number of non-cancelled scheduled shared groups already using that departure time.
5. If that total is still below the configured limit, create a new group.
6. If that total is already at the limit, return `SCHEDULED_BATCH_FULL` and suggest nearby valid times.

### Implementation Changes
- **Backend create logic**
  - For new scheduled bookings, joinability is checked by:
    - same `pickupId`
    - same `destinationId`
    - same `scheduledDepartureAt`
    - `waiting_for_match`
    - enough remaining seats for the whole request
  - If no such group exists, the code checks whether a new group can be created by counting all non-cancelled scheduled shared groups with the same `scheduledDepartureAt`.
  - The oldest matching open group is chosen first.
  - One request must fit into one group. The request is not split across groups.
  - A group becomes `scheduled_confirmed` when it reaches exact seat capacity.
  - Later dispatch logic stays the same.

- **Fullness semantics**
  - Count every non-cancelled scheduled shared group for the same departure time toward the limit, including partial groups.
  - Do not count cancelled groups.
  - Do not create an 11th group for that departure time, even if total booked seats are below `seatCapacity * maxDriversPerBatch`.
  - If the departure time already has the maximum number of groups, but the same route-time still has an older `waiting_for_match` group with room, the request is accepted into that group.
  - If the departure time already has the maximum number of groups, and the same route-time has no joinable `waiting_for_match` group, reject with `SCHEDULED_BATCH_FULL`.

- **Alternatives**
  - Keep alternative-time suggestions.
  - A suggested alternative is eligible only if:
    - its dispatch window is still open,
    - the same route-time has a joinable group, or
    - that alternative departure time still has room to open another group under the departure-wide cap.
  - Keep the current payload shape for alternatives so mobile does not need a contract redesign.
  - Compute `availableSeats` as best-effort UI data:
    - if there is a joinable group for that same route-time, return its remaining seats;
    - if no joinable group exists but a new group can still be opened for that departure time, return `seatCapacity`;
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
    - a time is full when that departure slot has already used all allowed groups and the rider cannot fit into an existing open group for the same route and time.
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
  - Request is rejected on the 11th required group for the same departure time with `SCHEDULED_BATCH_FULL`.
  - Request is still accepted when the departure time already has 10 groups but the same route-time has one open `waiting_for_match` group with enough remaining seats.
  - Multi-seat request is rejected when the departure time already has 10 groups and no single open `waiting_for_match` group for the same route-time can fit that seat count.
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
- The current hard cap is **per departure time**, not per `pickup + destination + departure time`.
- One student request must stay together inside one group; no cross-group splitting.
- Existing status model remains:
  - partial scheduled group: `waiting_for_match`
  - full scheduled group: `scheduled_confirmed`
  - later dispatch flow unchanged
- `batchCapacity` stays in config/response for compatibility, even though fullness is now group-based.
