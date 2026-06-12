# Implement Scheduled `Change Time` and `Keep Waiting` Flow End to End

## Summary
Complete the missing scheduled-ride recovery flow so the student can:
- use `Change Time` on healthy scheduled rides before dispatch lock
- use `Change Time` and `Request Private Ride` in `matching_failed`
- use `Request Private Ride`, `Cancel Ride`, and a temporary `Keep Waiting 10 More Minutes` action in `driver_assignment_failed`

The implementation must be server-driven. The backend owns action availability, the T-30/T-20 failure windows, alternative slots, and the keep-waiting window. The client renders only the actions explicitly permitted by the ride snapshot.

## Implementation Changes

### 1. Extend the scheduled ride contract
Add durable snapshot fields so the screen never guesses action availability from local clocks alone:
- `canKeepWaiting`
- `keepWaitingUntil`
- `driverAssignmentFailureStartedAt`
- keep using existing `canChangeTime`, `canRequestPrivateRide`, `canCancel`, `suggestedAlternatives`, and `studentStatusDetail`

Define these rules server-side:
- `canChangeTime=true` for healthy scheduled rides only before dispatch begins, and also in `matching_failed` / `driver_assignment_failed`
- `canKeepWaiting=true` only in `driver_assignment_failed` and only from first failure at T-30 until T-20
- `canRequestPrivateRide=true` only in `matching_failed` / `driver_assignment_failed`
- `canCancel=true` until pickup begins, subject to the actual backend mutation path being valid for the ride type/state

Update snapshot builders, realtime payloads, local persistence, and test fixtures so these fields survive:
- `/ride-status/{rideId}`
- realtime ride events
- local cache / `RideRequest`
- cold-start recovery

### 2. Add dedicated scheduled actions
Do not reuse legacy mutations whose state guards do not match the desired flow.

Add:
- `POST /rides/:rideId/change-time`
- `POST /rides/:rideId/keep-waiting`
- keep `POST /rides/:rideId/request-private-scheduled` as the desired scheduled fallback path, not the old `switch-to-private` mutation

Behavior:
- **Change Time**
  - accepts the selected alternative slot identity
  - atomically removes the student from the current scheduled pool and places them into the selected alternative batch
  - returns the authoritative resulting ride snapshot
  - if the reassignment lands in a different pooled ride, return the new `rideId`
- **Keep Waiting**
  - valid only when `studentStatusDetail=driver_assignment_failed` and `now < keepWaitingUntil`
  - records a server-owned extension window rather than changing UI state locally
  - returns the authoritative ride snapshot, which may keep `driver_assignment_failed` active while suppressing stronger recovery pressure until the extra wait expires
- **Request Private Ride**
  - must create a scheduled private ride for the same pickup time
  - must be allowed from both `matching_failed` and `driver_assignment_failed`
  - must not use the legacy `waiting_for_match`-only switch path

### 3. Extend lifecycle worker and scheduler logic
Move all timing/state transitions into backend lifecycle handlers:

- At T-30:
  - if still unmatched, set `studentStatusDetail=matching_failed`
  - populate `suggestedAlternatives`
  - set `canChangeTime=true`, `canRequestPrivateRide=true`, `canCancel=true`
- At T-30 after dispatch has started but still no driver:
  - set `studentStatusDetail=driver_assignment_failed`
  - set `driverAssignmentFailureStartedAt=now`
  - set `keepWaitingUntil = scheduledDepartureAt - 20 minutes`
  - set `canKeepWaiting=true`, `canRequestPrivateRide=true`, `canChangeTime` according to alternatives, `canCancel=true`
- At T-20:
  - if still unaccepted, keep `driver_assignment_failed` active
  - set `canKeepWaiting=false`
  - keep other recovery actions available
- After a successful `keep-waiting` request:
  - keep search running
  - persist the extension state so repeated taps are idempotent and availability remains server-driven
- If a driver accepts at any point:
  - clear failure-window fields and recovery actions
  - transition to `driver_assigned`

Alternative selection logic:
- choose nearest valid scheduled batches for the same route/date window with enough capacity for the student’s seats
- exclude locked/past dispatch windows
- return enough data to render the current alternatives list without extra lookups

### 4. Refactor client screen to consume server-driven actions
Update `ScheduledRideStatusScreen` so action visibility comes entirely from snapshot flags, not hardcoded support constants.

Replace current placeholders:
- remove `supportsScheduledChangeTime = false`
- remove `supportsKeepWaiting = false`

Add UI behavior:
- healthy pre-dispatch states:
  - show `Change Time` when `canChangeTime=true`
- `matching_failed`:
  - show alternatives list
  - show `Change Time` when `canChangeTime=true`
  - show `Request Private Ride` when `canRequestPrivateRide=true`
  - show `Cancel Ride` when `canCancel=true`
- `driver_assignment_failed`:
  - show `Request Private Ride` when `canRequestPrivateRide=true`
  - show `Cancel Ride` when `canCancel=true`
  - show `Change Time` when `canChangeTime=true`
  - show `Keep Waiting 10 More Minutes` only when `canKeepWaiting=true`

Client action handlers:
- `Change Time` opens an alternative picker or bottom sheet bound to `suggestedAlternatives`
- submit to `POST /rides/:rideId/change-time`
- upsert the returned snapshot
- if returned `rideId` differs, replace the current screen with `ScheduledRideStatusScreen(newRideId)`
- `Keep Waiting` submits to `POST /rides/:rideId/keep-waiting`, disables while in flight, then re-renders from returned snapshot
- `Request Private Ride` must call the new scheduled-private endpoint, not the legacy switch mutation
- keep action handlers idempotent, single-flight, and snackbar-safe for retryable failures

### 5. Fix cancellation routing for shared scheduled rides
Since the desired flow keeps `Cancel Ride` available beyond early matching, align the mutation path with actual backend rules:
- add or extend a dedicated scheduled/shared cancel mutation that supports every state where `canCancel=true`
- stop falling back to generic `ride-status-update cancelled` for shared rides
- the screen should trust `canCancel` only if the backend action behind it is valid for that state

## Test Plan
Add focused coverage for both server lifecycle rules and client rendering:

- **Backend contract tests**
  - `change-time` succeeds from healthy pre-dispatch rides and from `matching_failed` / `driver_assignment_failed`
  - `change-time` returns new `rideId` when reassigned into a different pooled ride
  - `keep-waiting` is allowed only in `driver_assignment_failed` before T-20
  - `keep-waiting` becomes unavailable at T-20
  - `request-private-scheduled` works from both failure states
  - shared scheduled cancel works for every state where `canCancel=true`
- **Worker/lifecycle tests**
  - T-30 unmatched -> `matching_failed` + alternatives + recovery flags
  - T-30 unaccepted after dispatch -> `driver_assignment_failed` + keep-waiting window
  - T-20 still unaccepted -> `canKeepWaiting=false`
  - acceptance during failure window clears recovery actions
- **Client/widget tests**
  - `Change Time` visible on healthy pre-dispatch rides when `canChangeTime=true`
  - `matching_failed` shows alternatives + `Change Time` + `Request Private Ride` + `Cancel Ride`
  - `driver_assignment_failed` shows `Keep Waiting 10 More Minutes` only while `canKeepWaiting=true`
  - successful `change-time` with new `rideId` replaces the screen onto the new ride
  - action buttons disable during submission and refresh from returned snapshot
- **Recovery/regression tests**
  - cold start, notification recovery, and realtime recovery preserve the new action fields
  - non-scheduled rides remain on legacy flows unchanged

## Assumptions
- Scope is the missing scheduled recovery/action flow, not a redesign of unrelated rider screens.
- `Keep Waiting 10 More Minutes` is a server-authorized recovery option inside the T-30 to T-20 `driver_assignment_failed` window only.
- `Change Time` is part of healthy pre-dispatch UX and both recovery states, but only when the backend returns valid alternatives and `canChangeTime=true`.
- The final implementation should treat snapshot flags as authoritative; the client must not infer eligibility from local time except for passive countdown display.
