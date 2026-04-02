# uniride

Offline-first campus ride matching app (Unimaid MVP).

## Getting Started

This project is a starting point for a Flutter application.

A few resources to get you started if this is your first Flutter project:

- [Lab: Write your first Flutter app](https://docs.flutter.dev/get-started/codelab)
- [Cookbook: Useful Flutter samples](https://docs.flutter.dev/cookbook)

For help getting started with Flutter development, view the
[online documentation](https://docs.flutter.dev/), which offers tutorials,
samples, guidance on mobile development, and a full API reference.

## Firebase Setup (Android)

This app uses FlutterFire (`firebase_core`, `firebase_auth`, `cloud_firestore`).

### 1) Create Firebase project + Android app

- Firebase Console → create project.
- Project settings → “Your apps” → add **Android** app with package name **`com.neurax.uniride`**.
- Download `google-services.json` and place it at `android/app/google-services.json`.

Important: the `package_name` inside `google-services.json` must match `applicationId` (`com.neurax.uniride`) or the build will fail / Firebase won’t work.

### 2) Enable Phone Auth

Firebase Console → Authentication → Sign-in method → enable **Phone**.

For Android debug builds, add your debug signing fingerprints:
- `cd android`
- `gradlew signingReport`
- Copy SHA-1 (and SHA-256) into Firebase Console → Project settings → Android app → “Add fingerprint”.

### 3) Install CLIs (optional)

FlutterFire CLI can generate configs automatically:
- `dart pub global activate flutterfire_cli`
- `flutterfire configure`

This project initializes Firebase with native Android config, so `flutterfire configure` is optional if you already have `android/app/google-services.json`.

### 4) Run

- `flutter pub get`
- `flutter run`

If Firebase is not configured, the app falls back to local-only repositories (no syncing between devices).

## Auth Providers

- Android: Phone + Google + Email/Password
- iOS: Google + Email/Password (no Phone Auth)

### Enable providers

Firebase Console → Authentication → Sign-in method:
- Enable **Phone**, **Google**, and **Email/Password**.

### Google Sign-In (iOS)

To use Google Sign-In on iOS you must add the iOS app in Firebase and include `GoogleService-Info.plist` in `ios/Runner/`.
Then add the reversed client ID URL scheme from that plist into `ios/Runner/Info.plist` (`CFBundleURLTypes`).



Global free-ride limit
This controls the default limit for everyone.

Run this in Supabase SQL editor:

insert into public.app_config (key, value_int, updated_at)
values ('free_completed_rides_limit', 10, extract(epoch from now())::bigint * 1000)
on conflict (key) do update
set value_int = excluded.value_int,
    updated_at = excluded.updated_at;
To change it to, say, 1000 for testing:

update public.app_config
set value_int = 1000,
    updated_at = extract(epoch from now())::bigint * 1000
where key = 'free_completed_rides_limit';
Per-user override
If you want only your account to have a different limit, use user_entitlements.

Example:

insert into public.user_entitlements (user_id, free_completed_rides_limit, paywall_disabled, updated_at)
values ('YOUR_FIREBASE_UID', 1000, false, extract(epoch from now())::bigint * 1000)
on conflict (user_id) do update
set free_completed_rides_limit = excluded.free_completed_rides_limit,
    paywall_disabled = excluded.paywall_disabled,
    updated_at = excluded.updated_at;
Disable paywall entirely for one user
insert into public.user_entitlements (user_id, free_completed_rides_limit, paywall_disabled, updated_at)
values ('YOUR_FIREBASE_UID', null, true, extract(epoch from now())::bigint * 1000)
on conflict (user_id) do update
set paywall_disabled = excluded.paywall_disabled,
    updated_at = excluded.updated_at;
How it works
Backend resolution order is:

if user_entitlements.paywall_disabled = true → user is never blocked
else if user has free_completed_rides_limit override → use that
else use global app_config.free_completed_rides_limit
then compare that limit against the user’s count of rides with:
status = 'completed'
student_id = current user
So:

app_config = default for everyone
user_entitlements = special override for specific users