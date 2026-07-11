# Evolving Scheduled Shared Ride Status Surface

## Summary
Replace the current static scheduled confirmation scaffold and split scheduled student flow with one state-driven `ScheduledRideStatusScreen` that stays mounted from successful booking through assignment, pickup, grace, active ride, issues, and completion.

The implementation should be backend-authoritative for lifecycle phases and time thresholds. The client should render from a typed scheduled-status model, not from scattered raw `status` string checks or device-time inference.

Chosen defaults for this plan:
- Real dispatch/search start: **60 minutes before pickup**
- User-facing expectation/copy: **driver details should appear by 30 minutes before pickup**
- Visible `Assigning your driver` phase starts at the **actual 60-minute dispatch start**
- Scheduled cancel/change lock time: **dispatch start**

## Key Changes

### 1. Introduce a backend-driven scheduled student phase contract
Extend ride snapshots, realtime payloads, current-ride responses, local cache, and recovery models with a nested scheduled student state object, for example:

- `phase`: `seat_reserved | driver_assignment_pending | assigning_driver | driver_assigned | pickup_approaching | grace_window | ride_active | ride_completed | pool_fill_failed | driver_assignment_failed | missed_ride`
- `phaseStartedAt`
- `nextPhaseAt` or `countdownEndsAt`
- `pickupReminderStage`: `t_minus_20 | t_minus_10 | null`
- `issueCode` and `issueMessageKey`
- `alternatives`
- `actions`: `canCancel`, `canChangeTime`, `canRequestPrivate`, `canCallDriver`, `canPay`

Keep `rides.status` as the transport/workflow state. Do not overload it with UI-only phases.

### 2. Make schedule timing server-authoritative
Stop treating client-computed `dispatchAt`, `latestArrivalAt`, and related deadlines as authoritative.

- The request payload should carry the selected schedule identity (`scheduledDate`, `scheduledTimeLabel`, and optionally `scheduledDepartureAt` for compatibility).
- The backend should derive and persist:
  - `scheduledDepartureAt`
  - `dispatchAt = departure - 60m`
  - lock time
  - reminder thresholds
  - failure thresholds
- `scheduleGroupKey` should remain server-derived.

This removes client/server drift and makes the 60-minute dispatch policy deployable without app-side hardcoding.

### 3. Add scheduled lifecycle orchestration on the backend
Add a dedicated scheduled lifecycle reconciler plus a small persisted runtime record for scheduled-only operational metadata: reminder dedupe, grace timestamps, issue/failure codes, and phase markers.

The reconciler should be idempotent and responsible for:
- Emitting `driver_assignment_pending` once the pool becomes `scheduled_confirmed`
- Opening dispatch/search at `T-60`
- Emitting reminder phases at `T-20` and `T-10` after assignment
- Raising `pool_fill_failed` at `T-30` if the ride is still not grouped/confirmed
- Raising `driver_assignment_failed` at `T-30` if dispatch started but no driver is assigned
- Keeping search alive in the background for the configured extra window after failure visibility, so the screen can recover automatically if a late driver accepts
- Starting and ending the pickup grace window after driver no-show reporting

Add a dedicated outbox event for time-driven phase changes, e.g. `ride.scheduled_phase_changed`, so realtime and notifications can update the student screen even when `rides.status` does not change.

### 4. Add the missing driver-side grace/no-show action
Introduce a scheduled-only driver action for accepted rides at or after scheduled departure:

- `startGraceWindow(rideId)` records `graceStartedAt` and `graceEndsAt`
- The student phase becomes `grace_window`
- The student receives the grace notification and countdown
- After expiry, the backend can mark the scheduled ride as `missed_ride` and emit the terminal issue state

Do not couple this status rollout to automatic penalty charging unless billing rules already exist elsewhere; keep penalty text as messaging only for this plan.

### 5. Consolidate the student scheduled UI into one surface
Create a dedicated `ScheduledRideStatusScreen` for student scheduled shared rides and route all scheduled student states to it.

Implementation approach:
- Extract reusable pieces from the current confirmation scaffold and matched screen: ride summary, driver card, fare/payment card, CTA row, and issue card
- Introduce a presenter/view-model layer that maps `RideRequest + scheduledStudentState` into renderable UI sections
- Keep all user-facing copy in the client presenter, keyed from backend phase/action data
- Use a lightweight local ticker only for countdown text; phase selection stays backend-driven

Phase rendering:
- `seat_reserved`: current reassuring confirmation
- `driver_assignment_pending`: same surface plus timeline/status update
- `assigning_driver`: active assignment state from actual `T-60`
- `driver_assigned`: show driver card, call CTA, fare summary
- `pickup_approaching`: stronger pickup prompt at `T-20`/`T-10`
- `grace_window`: countdown and call CTA
- `ride_active`: active-trip summary on the same screen
- `ride_completed`: completion summary with Pay CTA into existing payment flow
- issue phases: issue panel with alternatives/private/cancel actions

### 6. Replace scheduled student navigation splits
Scheduled rides should no longer bounce between waiting and matched screens.

- From booking, recovery, and notification taps, route scheduled shared student rides to `ScheduledRideStatusScreen`
- Do not push `RideMatchedScreen` for scheduled rides
- Keep the current `WaitingForDriverScreen` / `RideMatchedScreen` flow for non-scheduled rides
- Update session and recovery logic so scheduled rides use one student phase host end to end

### 7. Add scheduled-specific actions
Back the screen CTAs with explicit backend action availability.

- `Cancel` and `Change Time` allowed only before lock time
- `Change Time` should atomically rebook into a selected alternative batch
- `Request Private Ride` should be available in issue phases and reuse the existing switch/rebook path, expanded beyond the current `waiting_for_match`-only UI restriction
- `Pay` should launch the existing student payment flow from the completed scheduled screen

## Test Plan
- Snapshot/realtime serialization for the new scheduled state object across API, local sync, realtime, and recovery
- Presenter tests for every visible phase and CTA combination
- Navigation/recovery tests proving scheduled rides stay on one screen from booking through completion
- Worker/reconciler tests for:
  - dispatch opening at `T-60`
  - `pool_fill_failed` at `T-30`
  - `driver_assignment_failed` at `T-30`
  - reminder emission at `T-20` and `T-10`
  - grace start/end and missed-ride transition
  - idempotent phase events and notification dedupe
- Integration tests for late recovery:
  - app restart during each phase
  - accepted after failure surface was already shown
  - reconnect after missed realtime
- Regression tests confirming non-scheduled rides keep current behavior

## Assumptions
- The product doc is the UX source of truth; the new 60-minute dispatch rule is an operational override chosen for this plan.
- The 30-minute user-facing expectation remains copy/experience guidance, not the actual dispatch start.
- Lock time equals dispatch start unless product later defines a separate cancellation policy.
- Automatic missed-ride penalty charging is not included in this status rollout.
- The new scheduled screen and backend phase payload should ship behind a feature flag, with client fallback to current behavior when the scheduled state object is absent.
