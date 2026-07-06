# Shared Scheduled Mobile Audit

This runner lets the phone stay the real student surface while the script drives the rest of the shared scheduled lifecycle around it.

## What it does

- Attaches to the shared scheduled ride booked by the student on the phone
- Creates helper students to fill the pool when needed
- Posts driver availability and accepts the ride as a driver
- Forces time-driven scheduled lifecycle phases through the non-production admin test endpoint
- Opens both dispatch and live driver search before attempting driver acceptance in happy-path scenarios
- Waits on the same student `ride-status` snapshots the app uses
- Pauses at each expected user-visible state so you can confirm the phone screen before the script advances
- For scenarios that emit scheduled ride notifications, verifies backend send status, device delivery, notification copy, tap recovery, and the post-tap UI state
- For student self-cancel scenarios, verifies the real app behavior instead of expecting a push: the flow should close and the ride should stop being active on the phone

## Supported scenarios

- `walkthrough_happy_path`
- `walkthrough_notifications_happy_path`
- `healthy_flow`
- `matching_failed`
- `driver_assignment_failed`
- `grace_missed`
- `batch_full`
- `observer_cancel_before_dispatch`
- `observer_cancel_after_dispatch`
- `inspect_current`

## Scenario guide

- `walkthrough_happy_path`: canonical full interactive audit for the happy path. It verifies the early foreground-only states, then backgrounds the app at each real push point and checks notification delivery plus tap recovery before continuing.
- `walkthrough_notifications_happy_path`: backward-compatible alias for `walkthrough_happy_path`.
- `healthy_flow`: now runs the same full interactive happy-path audit as `walkthrough_happy_path`.  
- `matching_failed`: interactive unmatched-ride failure walkthrough. It verifies the initial seat-reserved UI, then the matching-failed notification and recovery surface.
- `driver_assignment_failed`: interactive no-driver-found failure walkthrough. It verifies the pre-dispatch states, then the failure notification and recovery surface.
- `grace_missed`: interactive grace-window and missed-ride walkthrough. It verifies the entire lead-up, then the grace notification, countdown UI, missed notification, and terminal UI.
- `batch_full`: pre-occupies one departure time at live backend capacity, prints the exact route and departure to try on the phone, then pauses so you can verify the batch-full alternatives dialog instead of a scheduled status screen.
- `observer_cancel_before_dispatch`: interactive student self-cancel before dispatch. No push is expected; the script verifies that the scheduled flow closes on the phone after cancellation.
- `observer_cancel_after_dispatch`: interactive student self-cancel after dispatch/search opens but before driver acceptance. No push is expected; the script verifies that the scheduled flow closes on the phone after cancellation.
- `inspect_current`: prints the observer student's latest scheduled ride snapshot, including terminal rides, then pauses so you can compare that backend truth with the phone.

## Prerequisites

- Non-production backend only
- `UNIRIDE_ADMIN_API_SECRET` or `MOBILE_AUDIT_ADMIN_SECRET`
- One student identity used on the phone:
  - `MOBILE_OBSERVER_UID`, or
  - `OBSERVER_ID_TOKENS_FILE`
- Helper student and driver identities:
  - token files, or
  - Firebase token minting with `FIREBASE_WEB_API_KEY` and `GOOGLE_APPLICATION_CREDENTIALS`

## Typical flow

1. Start the backend in a local or staging environment.
2. Run the script for the scenario you want to audit. Use `walkthrough_happy_path` for screen-by-screen phone validation.
3. Book a fresh shared scheduled ride on the phone with the observer student account.
4. Keep the phone on the scheduled status screen until the script tells you to background the app for a push-delivery step.
5. Press Enter only after the phone matches the checkpoint or behavior printed by the script.

For `batch_full`, the script prints the route and departure after creating helper rides to fully occupy that departure. At that point, book the same route and time on the phone and verify that the app shows the full-time dialog instead of opening the scheduled status flow.

## Example

```powershell
$env:API_BASE_URL="https://uniride-api-staging-production.up.railway.app"

$env:MOBILE_AUDIT_ADMIN_SECRET="unirideadmin@2026"
$env:MOBILE_OBSERVER_UID="3bEsKuYRzMaKO6Owuc5cenyeqQs1"
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
node server/scripts/shared-scheduled-mobile-audit.js walkthrough_happy_path
```
## Happy-path checkpoints

`walkthrough_happy_path`, `walkthrough_notifications_happy_path`, and `healthy_flow` now all follow the same full interactive happy path:

1. `seat_reserved`: phone shows the persistent scheduled status screen with "Your seat has been reserved"; no driver card.
2. `driver_assignment_pending`: pool is full and the phone shows driver assignment pending; no driver card.
3. `assigning_driver`: dispatch has opened and the phone shows assigning-driver copy; no driver card.
4. `driver_search_live`: backend search is live, but the phone should still show assigning-driver copy.
5. `driver_assigned`: background the app, verify the driver-assigned push, tap it, then confirm the reopened "Driver Assigned" UI with driver details, fare/payment, and Call Driver when a phone number exists.
6. `pickup_approaching_20m`: background the app, verify the T-20 push, tap it, then confirm the reopened pickup reminder UI.
7. `pickup_approaching_10m`: background the app, verify the T-10 push, tap it, then confirm the reopened pickup reminder UI.
8. `ride_active`: driver has picked up the student and the phone shows ride-active copy; cancel is not visible.
9. `ride_completed`: background the app, verify the completion push, tap it, then confirm the reopened ride-completed surface.

The script also opens the internal driver-search state before driver acceptance. That backend state should not appear as a separate user-facing screen; the phone should continue showing assigning-driver copy until a driver is assigned.

## Useful options

- `MOBILE_AUDIT_STRICT_UI_CONFIRM`: defaults to `true` for every supported scenario. Set it to `false` to print checkpoints without pausing.
- `MOBILE_AUDIT_POST_ACCEPTANCE_COMPLETE_DELAY_MS`: reserved for legacy fast-complete helpers; the current interactive scenarios do not use it.
- `MOBILE_AUDIT_WAIT_TIMEOUT_MS`: total time to wait for each backend state.
- `MOBILE_AUDIT_WAIT_INTERVAL_MS`: polling interval while waiting for backend state.

## Notes

- The script refuses non-local and non-staging targets unless you explicitly override the safety guard.
- Start `walkthrough_happy_path` with a fresh non-terminal ride. If the latest scheduled ride is already completed, cancelled, or missed, run `inspect_current` to verify backend state, then book a new ride.
- For cancellation scenarios, leave `AUTO_OBSERVER_ACTIONS` unset if you want to press the cancel action on the phone yourself.
- `batch_full` needs at least as many helper student identities as the live `maxDriversPerDeparture` value returned by `/ride-config`, because it fills each departure slot with one full shared batch.
- The script does not replace real device validation. It is meant to make repeated lifecycle audits faster and more consistent.




$env:API_BASE_URL="https://uniride-api-staging-production.up.railway.app"
$env:MOBILE_AUDIT_ADMIN_SECRET="unirideadmin@2026"
$env:DRIVER_AUDIT_PRIMARY_STUDENT_UID="3bEsKuYRzMaKO6Owuc5cenyeqQs1"
$env:DRIVER_AUDIT_REAL_DRIVER_UID="UIoEah2hWMOmsxLQKjlR8LVz6DU2"
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
$env:REQUEST_TIMEOUT_MS="45000"

node server/scripts/driver-shared-scheduled-dispatch-audit.js