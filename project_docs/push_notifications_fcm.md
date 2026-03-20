# Push Notifications (FCM)

UniRide uses Firebase Cloud Messaging (FCM) to deliver ride notifications even when the app is not open.

## What’s implemented

- **Rider**: notified when a new ride request is created (only for “nearby” riders).
- **Student**: notified when a rider accepts a ride.
- **Student**: notified when a ride is marked **completed** or **cancelled**.

Each notification includes a `data` payload with:

- `rideId`
- `type`
- `status` (for status notifications)

## Nearby rider logic (backend)

When a new ride request is created, the backend looks at the last known driver locations posted to `POST /driver-location` and:

1. scans for drivers within **1km**
2. if none, expands to **2km**, **3km**, **4km**
3. caps at **5km**

Only drivers that have posted a recent location (defaults to **2 minutes**) are considered. You can tune this with:

- `DRIVER_STALE_MS` (milliseconds)

## Backend setup

The server sends pushes using `firebase-admin` with **ADC**. For local/prod, provide credentials via:

- `GOOGLE_APPLICATION_CREDENTIALS`

Start the server:

```bash
cd server
npm start
```

## Flutter setup (Android first)

The Flutter app:

- requests notification permission on startup
- retrieves an FCM token and refreshes it when it changes
- stores the token in the signed-in user Firestore doc (`users/{uid}.fcmTokens`)
- registers the token with the backend (`POST /fcm-tokens`) when `UNIRIDE_API_BASE_URL` is configured

Run the app with the API base URL:

```bash
flutter run --dart-define=UNIRIDE_API_BASE_URL=http://<YOUR_SERVER_HOST>:3000
```

## End-to-end test flow (no builds)

1. Start the backend with valid `GOOGLE_APPLICATION_CREDENTIALS`.
2. Run **two** app sessions:
   - Student user
   - Rider user
3. On rider: set ONLINE so location updates post to the server.
4. Create a ride request as student:
   - rider should receive **New ride request**
   - tapping it opens the rider requests bottom sheet (requests list)
5. Accept the ride as rider:
   - student should receive **Ride accepted**
   - tapping it opens `WaitingForDriverScreen(rideId)`
6. Complete or cancel the ride (status update):
   - student should receive **Ride completed** or **Ride cancelled**

