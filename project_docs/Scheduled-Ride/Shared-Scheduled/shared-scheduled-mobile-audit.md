# Shared Scheduled Mobile Audit

This runner lets the phone stay the real student surface while the script drives the rest of the shared scheduled lifecycle around it.

## What it does

- Attaches to the shared scheduled ride booked by the student on the phone
- Creates helper students to fill the pool when needed
- Posts driver availability and accepts the ride as a driver
- Forces time-driven scheduled lifecycle phases through the non-production admin test endpoint
- Opens both dispatch and live driver search before attempting driver acceptance in happy-path scenarios
- Waits on the same student `ride-status` snapshots the app uses
- In walkthrough mode, pauses at each expected user-visible state so you can confirm the phone screen before the script advances

## Supported scenarios

- `walkthrough_happy_path`
- `healthy_flow`
- `matching_failed`
- `driver_assignment_failed`
- `grace_missed`
- `observer_cancel_before_dispatch`
- `observer_cancel_after_dispatch`
- `inspect_current`

## Scenario guide

- `walkthrough_happy_path`: best for manual phone audits. It pauses at each checkpoint and advances only after you press Enter.
- `healthy_flow`: best for fast backend/UI smoke checks. It drives the full happy path without waiting for every screen confirmation.
- `matching_failed`: forces the scheduled matching failure state.
- `driver_assignment_failed`: fills the pool, opens dispatch/search, then forces driver assignment failure.
- `grace_missed`: accepts the ride, opens the grace window, then marks the ride missed.
- `observer_cancel_before_dispatch`: lets you verify cancellation before dispatch.
- `observer_cancel_after_dispatch`: lets you verify cancellation after dispatch/search has opened.
- `inspect_current`: prints the observer student's latest scheduled ride snapshot, including terminal rides. Use this when the phone appears stuck and you want to compare the backend truth.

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
4. Keep the phone on the scheduled status screen.
5. For walkthrough mode, press Enter only after the phone matches the checkpoint printed by the script.

## Example

```powershell
$env:API_BASE_URL="https://uniride-api-staging.onrender.com"
$env:MOBILE_AUDIT_ADMIN_SECRET="unirideadmin@2026"
$env:MOBILE_OBSERVER_UID="eKwv8K9LDkPnqArcdBb1VMfwYZI3"
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
node server/scripts/shared-scheduled-mobile-audit.js walkthrough_happy_path
```

## Walkthrough checkpoints

`walkthrough_happy_path` follows the happy path required by the shared scheduled flow:

1. `seat_reserved`: phone shows the persistent scheduled status screen with "Your seat has been reserved"; no driver card.
2. `driver_assignment_pending`: pool is full and the phone shows driver assignment pending; no driver card.
3. `assigning_driver`: dispatch has opened and the phone shows assigning-driver copy; no driver card.
4. `driver_assigned`: driver accepted and the phone shows "Driver Assigned", driver details, fare/payment, and Call Driver when a phone number exists.
5. `pickup_approaching_20m`: phone shows "Pickup is almost time" and "Please head to your pickup point now."
6. `pickup_approaching_10m`: phone stays on the pickup approaching state.
7. `ride_active`: driver has picked up the student and the phone shows ride-active copy; cancel is not visible.
8. `ride_completed`: phone shows ride completed and the fare/payment surface.

The script also opens the internal driver-search state before driver acceptance. That backend state should not appear as a separate user-facing screen; the phone should continue showing assigning-driver copy until a driver is assigned.

## Useful options

- `MOBILE_AUDIT_STRICT_UI_CONFIRM`: defaults to `true` for walkthrough scenarios. Set it to `false` to print checkpoints without pausing.
- `MOBILE_AUDIT_POST_ACCEPTANCE_COMPLETE_DELAY_MS`: delay before fast happy-path completion in `healthy_flow`.
- `MOBILE_AUDIT_WAIT_TIMEOUT_MS`: total time to wait for each backend state.
- `MOBILE_AUDIT_WAIT_INTERVAL_MS`: polling interval while waiting for backend state.

## Notes

- The script refuses non-local and non-staging targets unless you explicitly override the safety guard.
- Start `walkthrough_happy_path` with a fresh non-terminal ride. If the latest scheduled ride is already completed, cancelled, or missed, run `inspect_current` to verify backend state, then book a new ride.
- For cancellation scenarios, leave `AUTO_OBSERVER_ACTIONS` unset if you want to press the cancel action on the phone yourself.
- The script does not replace real device validation. It is meant to make repeated lifecycle audits faster and more consistent.
