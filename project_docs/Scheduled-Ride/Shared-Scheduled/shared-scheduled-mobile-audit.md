# Shared Scheduled Mobile Audit

This runner lets the phone stay the real student surface while the script drives the rest of the shared scheduled lifecycle around it.

## What it does

- Attaches to the shared scheduled ride booked by the student on the phone
- Creates helper students to fill the pool when needed
- Posts driver availability and accepts the ride as a driver
- Forces time-driven scheduled lifecycle phases through the non-production admin test endpoint
- Opens both dispatch and live driver search before attempting driver acceptance in happy-path scenarios
- Waits on the same student `ride-status` snapshots the app uses

## Supported scenarios

- `healthy_flow`
- `matching_failed`
- `driver_assignment_failed`
- `grace_missed`
- `observer_cancel_before_dispatch`
- `observer_cancel_after_dispatch`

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
2. Run the script for the scenario you want to audit.
3. Book a shared scheduled ride on the phone with the observer student account.
4. Keep the phone on the scheduled status screen.
5. Let the script drive the rest of the lifecycle and watch the UI update.

## Example

```powershell
$env:API_BASE_URL="https://uniride-api-staging.onrender.com"
$env:MOBILE_AUDIT_ADMIN_SECRET="unirideadmin@2026"
$env:MOBILE_OBSERVER_UID="yrG6oQktX9TSwW8ne2eRfvl89ME2"
$env:FIREBASE_WEB_API_KEY="AIzaSyBdJkp2z5DS6FWkHATrSTZMKAwGmWlcoq4"
$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-staging.json"
node server/scripts/shared-scheduled-mobile-audit.js healthy_flow
```

## Notes

- The script refuses non-local and non-staging targets unless you explicitly override the safety guard.
- For cancellation scenarios, leave `AUTO_OBSERVER_ACTIONS` unset if you want to press the cancel action on the phone yourself.
- The script does not replace real device validation. It is meant to make repeated lifecycle audits faster and more consistent.
