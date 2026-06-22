# Push Notifications (FCM)

UniRide uses Firebase Cloud Messaging (FCM) to deliver ride notifications when the app is in the foreground, background, or opened from a notification.

## Current implementation

- Requests notification permission during app startup.
- Initializes Firebase before using FlutterFire messaging APIs.
- On Apple platforms, waits for an APNs token before calling `getToken()`.
- Retains the current FCM token in app state instead of relying only on stream delivery.
- Stores the token in the signed-in user Firestore doc (`users/{uid}.fcmTokens`).
- Registers the token with the backend (`POST /fcm-tokens`) when `UNIRIDE_API_BASE_URL` is configured.
- Exposes a Settings -> Notification Diagnostics panel for permission, APNs, token, and registration state.

## Delivered notification types

- Rider: `new_ride_request`
- Student: `ride_accepted`
- Student: `ride_status` for `completed` and `cancelled`

## Android channel behavior

- `ride_requests_v2`: shared high-importance channel for driver ride requests and all other high-urgency ride notifications.
- `ride_updates`: default channel for general ride status notifications.
- `ride_requests_v2` uses a bundled Android alert sound (`ride_request_alert`) for all high-urgency notifications.
- Foreground `new_ride_request` messages are mirrored into a local heads-up notification so drivers still get a strong alert while the app is open.
- Background and terminated `new_ride_request` notifications, plus all high-urgency scheduled ride updates, target the `ride_requests_v2` channel from the backend payload.
- The app creates both channels during bootstrap, and Android will remember user overrides after the first creation.
- Settings now includes a Driver Alert Setup entry that opens the exact Android notification channel settings screen so drivers can enable sound, Pop on screen, and lock-screen visibility.

Each payload includes:

- `rideId`
- `type`
- `status` for ride status notifications

## Required Firebase and device setup

### Server

- The backend sends push notifications with `firebase-admin`.
- The runtime must have Application Default Credentials configured with `GOOGLE_APPLICATION_CREDENTIALS`.
- The Firebase Admin credentials must belong to the same Firebase project as the mobile apps.

### Android

- Test on a device or emulator with Google Play services / Google APIs.
- The `firebase_messaging` plugin already contributes `POST_NOTIFICATIONS` in its Android manifest.
- Android 13+ users must grant notification permission before notifications can be shown.
- Drivers can still mute or downgrade the `ride_requests` channel in device settings, and Do Not Disturb / OEM battery policies can still reduce interruption behavior.

### iOS

- `ios/Runner/Info.plist` includes `UIBackgroundModes` for `fetch` and `remote-notification`.
- `ios/Runner/Runner.entitlements` enables `aps-environment` for development signing.
- The Xcode target must still have Push Notifications capability enabled.
- The app must be signed with a provisioning profile that supports push notifications.
- Firebase Console must have a valid APNs authentication key uploaded for the Apple app.

## Running locally

Start the backend:

```bash
cd server
npm start
```

Run the app with the backend base URL:

```bash
flutter run --dart-define=UNIRIDE_API_BASE_URL=http://<YOUR_SERVER_HOST>:3000
```

## On-device diagnostics

Open Settings -> Notification Diagnostics and verify:

- Permission status is not `denied`
- APNs status is `available` on iOS
- FCM token is present
- Firestore sync is `success`
- Backend sync is `success` or `not_configured`

If backend sync fails, the panel now shows the failure reason returned by the registration request.

## End-to-end test flow

1. Start the backend with valid `GOOGLE_APPLICATION_CREDENTIALS`.
2. Run two app sessions:
   - Student user
   - Rider user
3. On rider, set ONLINE so location updates post to the server.
4. Create a ride request as student:
   - rider should receive a heads-up `New ride request`
   - tapping it opens the rider requests bottom sheet
5. Accept the ride as rider:
   - student should receive `Ride accepted`
   - tapping it opens `WaitingForDriverScreen(rideId)`
6. Complete or cancel the ride:
   - student should receive `Ride completed` or `Ride cancelled`
