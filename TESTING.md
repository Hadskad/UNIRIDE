# Testing Checklist (Production Readiness)

This document defines the **bad-case scenarios** to test before launch for UniRide’s offline-first ride flow.

## Prerequisites

- Two Android devices/emulators (to simulate two riders accepting the same request).
- Optional iPhone device/simulator (if shipping iOS).
- Local backend server runnable (see `server/`).
- App build variants:
  - Debug build (for logs)
  - Release build (performance sanity)

## What to Capture for Every Test

- Device model + OS version
- App version/build
- Network state (offline/weak/online)
- Steps performed
- Expected result vs actual result
- Screenshots/video if UI misbehaves
- Logs:
  - Flutter: `flutter run -v`
  - Android: `adb logcat`
  - Server: terminal output (request/status logs)

## Test Scenarios

### 1) No Internet (Offline-First Core)

**Setup**
- Enable Airplane Mode (or disable Wi‑Fi + mobile data).

**Steps**
1. Open student flow and attempt to request a ride.
2. Observe waiting/request screens.
3. Close and reopen the app.
4. Turn internet back on.

**Expected**
- App does not crash.
- Ride request is queued locally and UI remains responsive.
- When internet returns, queued items sync automatically and UI reflects updated status if a rider accepts.
- Map works offline; user dot can still appear if GPS is available.

### 2) Weak / Flaky Internet

**Setup (Android)**
- Use emulator network throttling, or a router/throttling tool:
  - High latency (e.g., 1000–2000ms)
  - Low bandwidth (e.g., 100–300kbps)
  - Intermittent drops

**Steps**
1. Request a ride from student side.
2. Open rider requests list and refresh repeatedly.
3. Accept a ride while connection is poor.

**Expected**
- No infinite spinners; timeouts fail gracefully (snackbars/messages, not crashes).
- Background polling does not freeze UI.
- Retry is possible without restarting the app.

### 3) Backend Offline

**Setup**
- Ensure the app is “online” (Wi‑Fi enabled) but stop the backend server process.

**Steps**
1. Rider opens requests list.
2. Student submits a ride request.
3. Restore backend server.

**Expected**
- Rider requests list shows a friendly empty/error state, not a crash.
- Student request remains queued/unsynced until backend returns.
- When backend returns, sync resumes automatically.

### 4) Rider Accepts an Already Accepted Ride (Race Condition)

**Setup**
- Two rider devices/emulators (Rider A + Rider B).
- One student device/emulator.

**Steps**
1. Student submits a ride request.
2. Both riders open “View Requests” and see the same request.
3. Both tap **Accept Ride** at nearly the same time.

**Expected**
- Exactly one rider succeeds and proceeds to Active Ride.
- The other rider gets a clean failure message (e.g., “already accepted / no longer available”) and the request disappears after refresh.
- No duplicate “accepted” state across both riders.

### 5) App Restarted During Waiting (Persistence)

**Steps**
1. Student requests a ride and enters “waiting/searching” screen.
2. Force close the app (swipe away).
3. Reopen the app.
4. Accept the ride from rider side after restart.

**Expected**
- Student app restores/continues the pending request state correctly.
- When rider accepts, student transitions to Ride Matched (pushReplacement behavior).

### 6) Duplicate Ride Requests (Double Tap / Retry Storm)

**Steps**
1. On student side, tap Request Ride repeatedly/quickly.
2. Do the same while toggling connectivity on/off.
3. Repeat after app resumes from background.

**Expected**
- Only one request is created per user intent (or duplicates are clearly surfaced and cancellable).
- App remains stable and does not “lock” into a bad state.
- Backend doesn’t end up with many duplicate rides from a single user action.

### 7) Location Permission Denied

**Steps**
1. Launch a map screen for the first time.
2. Deny location permission.
3. Press “Locate Me”.
4. On Android, also test “Don’t ask again” / deny-forever path if available.

**Expected**
- Map still works.
- Banner shows: `Location permission required to show your position on the map.`
- “Locate Me” retries permission request when possible.
- No crashes; user dot stays hidden when permission is denied.

### 8) Very Old Phone Performance

**Setup**
- Low-end Android device (or emulator with constrained resources).

**Steps**
1. Pan/zoom the offline map repeatedly.
2. Keep location stream running (user dot updating).
3. Open/close bottom sheets and request screens multiple times.

**Expected**
- No stutters that make the app unusable.
- No memory leaks (watch for gradual slowdown).
- Battery usage is reasonable (location updates not overly aggressive).

## Regression Checklist (Quick)

- Student request -> waiting -> matched works.
- Rider: online/offline toggle works; OFFLINE does not fetch requests.
- Map zoom does not go blank beyond MBTiles max zoom.
- Custom long-press pickups still create and render correctly.
- Pickup/Destination dropdown uses only explicit hubs list.











$body = @{
  email = $env:FIREBASE_TEST_EMAIL
  password = $env:FIREBASE_TEST_PASSWORD
  returnSecureToken = $true
} | ConvertTo-Json

$response = Invoke-RestMethod `
  -Method Post `
  -Uri "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$env:FIREBASE_WEB_API_KEY" `
  -ContentType "application/json" `
  -Body $body

$response.idToken
