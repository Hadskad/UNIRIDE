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

- Firebase Console -> create project.
- Project settings -> "Your apps" -> add **Android** app with package name **`com.neurax.uniride`**.
- Download `google-services.json` and place it at `android/app/google-services.json`.

Important: the `package_name` inside `google-services.json` must match `applicationId` (`com.neurax.uniride`) or the build will fail / Firebase won't work.

### 2) Enable Phone Auth

Firebase Console -> Authentication -> Sign-in method -> enable **Phone**.

For Android debug builds, add your debug signing fingerprints:
- `cd android`
- `gradlew signingReport`
- Copy SHA-1 (and SHA-256) into Firebase Console -> Project settings -> Android app -> "Add fingerprint".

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

Firebase Console -> Authentication -> Sign-in method:
- Enable **Phone**, **Google**, and **Email/Password**.

### Google Sign-In (iOS)

To use Google Sign-In on iOS you must add the iOS app in Firebase and include `GoogleService-Info.plist` in `ios/Runner/`.
Then add the reversed client ID URL scheme from that plist into `ios/Runner/Info.plist` (`CFBundleURLTypes`).
