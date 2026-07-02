# Driver Side Mobile Audit

This walkthrough mirrors the shared scheduled mobile audit format, but focuses on the current driver-side experience and the backend lifecycle behind it.

## Goal

Confirm the current driver journey for:

- Accept Ride
- View Accepted Rides
- Complete Ride
- Be able to receive payment

## Current scope

This document describes the flow that exists today in the mobile app and backend.

It is intentionally a current-state audit, not a proposed redesign. That matters because the driver surface does not yet expose the target journey exactly as named:

- `Accept Rides` exists on the driver home screen
- `Accepted Rides` currently behaves as active-ride recovery, not as a historical or multi-ride list
- `Complete Ride` exists on the active ride screen
- `Receive Payment` exists as a separate bottom-nav tab, not as a continuation of ride completion

## What it covers

- Driver home screen entry points
- Nearby request sheet and acceptance flow
- Accepted-ride reopening and recovery
- Active ride UI and ride completion
- Driver receive-payment QR flow
- Backend routes and status mutations that support each step

## What it does not cover

- A dedicated automation script yet
- A historical accepted-rides list
- A mandatory handoff from ride completion directly into payment
- A dedicated driver UI action for `picked_up` or `in_progress`, even though the backend supports those statuses

## Primary mobile surfaces

- Driver home screen
  - `lib/screens/driver_home_screen.dart`
- Nearby requests sheet
  - `lib/screens/driver_requests_list.dart`
- Active ride screen
  - `lib/screens/active_ride_screen.dart`
- Driver accepted-ride recovery
  - `lib/services/ride_recovery_service.dart`
- Driver receive-payment tab
  - `lib/features/pay-receive/receive_payment/rider_receive_payment_screen.dart`
- Driver shell / bottom navigation
  - `lib/features/rider/rider_home.dart`

## Primary backend surfaces

- Accept ride
  - `POST /accept-ride`
  - `server/rideController.js`
- Update ride status
  - `POST /ride-status-update`
  - `server/rideController.js`
- Recover current active driver ride
  - `GET /rides/current-driver`
  - `server/rideController.js`
- Driver QR payment profile lookup
  - `GET /payments/driver-qr/me`
  - `server/walletController.js`
- Driver QR payment profile generation
  - `POST /payments/driver-qr/generate`
  - `server/walletController.js`
- Student-side payment profile lookup for paying a driver
  - `GET /payments/driver-profile/:driverId`
  - `server/walletController.js`

## Prerequisites

- A driver account logged into the phone
- Driver profile present in app state
- Plate number added to the driver profile
- Driver location permission working
- Driver online connectivity
- At least one active or nearby ride request from a student when testing acceptance
- For payment verification:
  - driver QR profile available or generatable
  - driver payment receiving not disabled

## Current end-to-end walkthrough

### 1. Driver home screen

Expected UI:

- The home screen shows two primary actions:
  - `Accept Rides`
  - `Accepted Rides`

Expected behavior:

- Tapping `Accept Rides` opens the same request-sheet flow that used to be triggered by `View Requests`
- Tapping `Accepted Rides` attempts to recover and reopen the driver's current active ride

Backend dependency:

- No direct backend call is needed just to render the home screen
- `Accepted Rides` depends on `GET /rides/current-driver` through recovery

Notes:

- `Accepted Rides` is a recovery shortcut, not a list of current and past accepted rides

### 2. Accept Rides

Trigger:

- Driver taps `Accept Rides` on the home screen

Expected UI:

- Nearby requests bottom sheet opens
- The sheet shows request-state UI based on driver eligibility:
  - missing profile
  - driver networking not configured
  - offline
  - driver mode offline
  - waiting for live location
  - loading requests
  - request load error
  - no nearby requests
  - request list

Mobile gates enforced before a successful accept:

- Driver must be marked available in `AppController`
- Driver must have a location
- Driver request service must be configured
- Driver profile must include a plate number

Backend dependency:

- Nearby request content is fed by the driver offers pipeline, not by the home screen itself
- Acceptance uses `POST /accept-ride`

### 3. Accept a specific ride

Trigger:

- Driver taps `Accept` on a request card in the nearby request sheet

Expected UI:

- Accept button enters loading state
- If acceptance succeeds:
  - local active session is saved
  - `ActiveRideScreen` opens immediately
- If acceptance fails:
  - snackbar shows backend-unavailable or no-internet messaging

Backend lifecycle:

1. Mobile calls `RideActionService.acceptRide(...)`
2. Service posts to `POST /accept-ride`
3. Backend validates:
   - `rideId`
   - `driverId`
   - `driverName`
   - `driverPhone`
   - token UID matches `driverId`
4. Backend attempts atomic acceptance / claim
5. If accepted:
   - ride becomes assigned to the driver
   - fare is calculated and locked at acceptance time
   - accepted ride payload returns passenger and fare details
6. If rejected:
   - backend returns conflict or failure

Important consequence:

- Acceptance is the moment the driver-side active ride session becomes locally recoverable

### 4. Active ride screen

Trigger:

- Immediate navigation after acceptance
- Or later reopening through `Accepted Rides`

Expected UI:

- Active ride screen header
- Sync / refresh state
- Driver tracking panel
- Fare card
- Optional schedule card when the ride is scheduled
- Passenger card with call action
- Pickup card
- `COMPLETE RIDE` button
- `Cancel Ride` button

Observed driver actions available today:

- Complete the ride
- Cancel the ride back to waiting
- Call passenger

Observed driver actions not exposed on the current UI:

- No explicit driver UI control for `picked_up`
- No explicit driver UI control for `in_progress`

Backend dependency:

- Active ride state can be kept fresh through recovery and ride realtime/session services

### 5. View Accepted Rides

Trigger:

- Driver taps `Accepted Rides` from the home screen

Expected UI:

- If a current active ride exists, `ActiveRideScreen` reopens
- If no active ride exists, the app shows:
  - `No accepted ride found.`
- If recovery fails, the app shows:
  - `Could not load your accepted ride right now.`

Backend lifecycle:

1. Home screen calls `RideRecoveryService.recoverCurrentUser(...)`
2. Driver branch resolves through `_resolveRiderRide(...)`
3. Recovery calls `RideService.fetchCurrentDriverRide()`
4. Mobile requests `GET /rides/current-driver`
5. Backend returns the latest active ride for the authenticated driver, if one exists
6. Recovery rebuilds and pushes `ActiveRideScreen`

Important limitation:

- This is not a ride-management list
- It is single-active-ride recovery

### 6. Complete Ride

Trigger:

- Driver taps `COMPLETE RIDE` on `ActiveRideScreen`

Expected UI:

- Button enters loading state
- On success:
  - local driver session clears
  - active ride screen exits
- On failure:
  - snackbar shows backend-unavailable or no-internet messaging

Backend lifecycle:

1. Mobile calls `RideActionService.updateRideStatus(...)`
2. Service posts to `POST /ride-status-update`
3. Payload includes:
   - `rideId`
   - `status=completed`
4. Backend validates:
   - ride exists
   - current ride status is one of:
     - `accepted`
     - `picked_up`
     - `in_progress`
   - authenticated user matches assigned driver
5. Backend completes the ride
6. Backend emits notification side effects when enabled
7. Backend returns `200 { ok: true }`

Current UI result:

- Completion ends the active ride flow
- There is no built-in automatic redirect from completion into payment

### 7. Receive Payment

Trigger:

- Driver switches to the `Receive` tab in bottom navigation

Expected UI states:

- `loading`
- `ready`
- `missing`
- `disabled`
- `error`

Ready-state UI:

- Driver QR card
- Driver display name
- Driver profile meta
- Recent received QR payments list

If QR profile is missing:

- Driver can generate a QR profile from the UI

If payment is disabled:

- UI shows a disabled message and does not expose a usable payment QR

Backend lifecycle:

1. Receive-payment screen loads
2. Mobile calls `DriverPaymentQrService.lookupForCurrentDriver()`
3. Service first checks local cache
4. If cache is missing or unusable, mobile requests `GET /payments/driver-qr/me`
5. If backend returns 404, UI goes to `missing`
6. If backend returns disabled profile, UI goes to `disabled`
7. If driver generates a QR:
   - mobile calls `POST /payments/driver-qr/generate`
   - backend validates driver profile completeness
   - backend creates or reuses driver payment profile
   - backend returns QR payload profile

Important distinction:

- This screen confirms the driver can receive payment
- It does not itself prove that a just-completed ride has been paid
- Actual rider-to-driver transfer is initiated from the student side

## Checkpoint list

This can be used as the markdown equivalent of a manual driver audit checklist.

### Checkpoint 1: Home screen ready

Confirm:

- `Accept Rides` is visible
- `Accepted Rides` is visible

### Checkpoint 2: Requests sheet opens

Action:

- Tap `Accept Rides`

Confirm:

- Nearby requests sheet opens
- The sheet renders a valid state instead of crashing or hanging

### Checkpoint 3: Ride acceptance succeeds

Action:

- Tap `Accept` on an available ride

Confirm:

- Active ride screen opens
- Passenger and fare data are present

### Checkpoint 4: Accepted ride is recoverable

Action:

- Leave the active ride screen
- Return to home
- Tap `Accepted Rides`

Confirm:

- The same active ride reopens

### Checkpoint 5: Complete ride works

Action:

- Tap `COMPLETE RIDE`

Confirm:

- Active ride screen closes
- Local ride session no longer behaves as active

### Checkpoint 6: Driver can receive payment

Action:

- Open the `Receive` tab

Confirm one of:

- QR is already ready and visible
- QR can be generated successfully

Failure states to capture:

- driver profile incomplete
- payment receiving disabled
- QR service unavailable
- invalid backend response

## Backend truth map

### Accept Ride

- Mobile entry:
  - `lib/screens/driver_requests_list.dart`
- Mobile service:
  - `lib/services/ride_action_service.dart`
- Backend route:
  - `POST /accept-ride`
- Backend handler:
  - `server/rideController.js`

### View Accepted Rides

- Mobile entry:
  - `lib/screens/driver_home_screen.dart`
- Recovery service:
  - `lib/services/ride_recovery_service.dart`
- Mobile fetch:
  - `lib/services/ride_service.dart`
- Backend route:
  - `GET /rides/current-driver`
- Backend handler:
  - `server/rideController.js`

### Complete Ride

- Mobile entry:
  - `lib/screens/active_ride_screen.dart`
- Mobile service:
  - `lib/services/ride_action_service.dart`
- Backend route:
  - `POST /ride-status-update`
- Backend handler:
  - `server/rideController.js`

### Receive Payment

- Mobile entry:
  - `lib/features/pay-receive/receive_payment/rider_receive_payment_screen.dart`
- Mobile service:
  - `lib/services/driver_payment_qr_service.dart`
- Backend routes:
  - `GET /payments/driver-qr/me`
  - `POST /payments/driver-qr/generate`
  - `GET /payments/driver-profile/:driverId`
  - `POST /wallet/pay-driver`
- Backend handlers:
  - `server/walletController.js`

## Known gaps against the target journey

The target journey is:

- Accept Ride
- View Accepted Rides
- Complete Ride
- Be able to receive payment

The current system partially matches that, but not perfectly.

### Gap 1: Accepted Rides is not a list

Current behavior:

- It recovers one current active ride

Target implication:

- If the intended product expectation is a list of accepted rides, current behavior does not satisfy that

### Gap 2: Completion does not lead into payment

Current behavior:

- Completing a ride ends the active ride screen and returns the driver to the prior surface

Target implication:

- If the intended journey is `Complete Ride -> Receive Payment`, the current implementation requires the driver to navigate separately to the `Receive` tab

### Gap 3: Payment is capability-based, not ride-instance-based

Current behavior:

- The driver payment screen proves the driver can receive QR payments
- It does not show that the just-completed ride has been settled

Target implication:

- To confirm full ride-to-payment closure, the student payment flow must also be audited

### Gap 4: Mid-ride progress states are backend-supported but not clearly driver-driven in UI

Current behavior:

- Backend supports `picked_up` and `in_progress`
- Current driver active ride UI exposes `Complete Ride` and `Cancel Ride`, but not explicit controls for those intermediate states

Target implication:

- If the product expects a richer driver journey before completion, the UI is currently thinner than the backend model

## Recommended next artifact

If you want parity with the shared scheduled audit package, the next deliverable should be a dedicated driver audit runner, likely something like:

- `server/scripts/driver-mobile-audit.js`

That script should orchestrate:

1. Ensure a fresh ride request exists for the driver to accept
2. Pause for driver-side home confirmation
3. Pause for request-sheet confirmation
4. Wait for backend acceptance
5. Pause for active-ride confirmation
6. Pause for accepted-ride recovery confirmation
7. Trigger or confirm completion
8. Pause for receive-payment confirmation

## Summary

Today, the driver side already supports the core audit path in broad form:

- Accept ride: yes
- View accepted ride again: yes, via recovery
- Complete ride: yes
- Be able to receive payment: yes, via separate receive-payment QR flow

But the exact user journey is currently:

`Accept Rides -> Accept request -> Active Ride -> Complete Ride -> separately open Receive tab`

not:

`Accept Ride -> View Accepted Rides -> Complete Ride -> immediate payment continuation`
