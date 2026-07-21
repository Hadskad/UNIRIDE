# iOS App Store Release Runbook With Codemagic

This is the working release plan for publishing the Flutter app to TestFlight and the App Store through Codemagic. We should complete and verify one numbered step before moving to the next.

Last researched: 2026-07-20.

## Current Repo Facts

- There is no `codemagic.yaml` in the repo yet, so Codemagic has nothing committed to use for YAML builds.
- The production iOS bundle ID in Xcode is `com.neurax.uniride`.
- `ios/Runner/GoogleService-Info.plist` is registered for Firebase project `uniride-142c3` and bundle ID `com.neurax.uniride`.
- `pubspec.yaml` currently sets `version: 1.0.0+101`.
- The app requires these release dart-defines:
  - `APP_ENV=production`
  - `UNIRIDE_API_BASE_URL=https://uniride-api-production.onrender.com`
  - `UNIRIDE_SUPABASE_URL=<production Supabase URL>`
  - `UNIRIDE_SUPABASE_PUBLISHABLE_KEY=<production Supabase publishable key>`
- `ios/Runner/Runner.entitlements` currently says `aps-environment = production`. That is better than the older TODO, but iOS notifications are still not complete until Apple capabilities, APNs key upload, provisioning, real-device delivery, and notification tap recovery are verified.
- The detailed notification checklist remains in `To-Dos/ios-notifications-setup.md`. Treat this runbook as the App Store sequence and that file as the focused notification sub-checklist.

## Source References

- Codemagic Flutter YAML quick start: https://docs.codemagic.io/yaml-quick-start/building-a-flutter-app/
- Codemagic iOS signing: https://docs.codemagic.io/yaml-code-signing/signing-ios/
- Codemagic App Store Connect publishing: https://docs.codemagic.io/yaml-publishing/app-store-connect/
- Flutter iOS deployment: https://docs.flutter.dev/deployment/ios
- Firebase Cloud Messaging for Flutter: https://firebase.google.com/docs/cloud-messaging/flutter/get-started
- Apple App Store Connect API keys: https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api
- Apple app privacy details: https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy
- Apple screenshots: https://developer.apple.com/help/app-store-connect/manage-app-information/upload-app-previews-and-screenshots
- Apple App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/

## Step 1 - Freeze Release Identity

Do not configure Codemagic signing until this is settled.

1. Confirm the final App Store app name. The iOS display name currently says `DigiCamp`, while the repo/product docs often say `UniRide`.
2. Confirm the final Apple bundle ID is `com.neurax.uniride`.
3. Confirm the Apple Developer account/team that will own the app.
4. Confirm the Firebase production project is `uniride-142c3`.
5. Confirm the production backend URL is `https://uniride-api-production.onrender.com`.
6. Confirm the production Supabase URL and publishable key.

Exit criteria:

- App name, bundle ID, Apple team, Firebase project, backend URL, and Supabase values are final.

## Step 2 - Finish Production Firebase Prerequisites

Use `To-Dos/prod-firebase-setup.md` as the detailed Firebase checklist.

1. In Firebase Console, verify the iOS app uses bundle ID `com.neurax.uniride`.
2. Re-download `GoogleService-Info.plist` if the Firebase app registration was changed.
3. Confirm the `REVERSED_CLIENT_ID` in `ios/Runner/GoogleService-Info.plist` matches the URL scheme in `ios/Runner/Info.plist`.
4. Verify Firebase Auth providers needed for production are enabled.
5. Deploy Firestore rules and indexes to production.
6. Deploy Firebase Functions to production.
7. Confirm Render production API and worker have `FIREBASE_SERVICE_ACCOUNT_JSON` from the same production Firebase project.

Useful commands:

```bash
firebase deploy --project production --only firestore
firebase deploy --project production --only functions
```

Exit criteria:

- Production Firebase client config, Auth, Firestore, Functions, and backend service-account wiring all target the same production project.

## Step 3 - Complete iOS Notifications Before TestFlight

This is required before we rely on TestFlight for real release QA. The app can build without it, but a ride app with driver/passenger notification flows is not release-ready until this works.

Follow `To-Dos/ios-notifications-setup.md`, with this current correction: `ios/Runner/Runner.entitlements` now contains `aps-environment = production`, so the remaining work is verification and external account setup, not simply changing that file.

1. In Apple Developer, open the App ID for `com.neurax.uniride` and enable Push Notifications.
2. Create or reuse an APNs authentication key in Apple Developer. Save the `.p8`, Key ID, and Team ID securely.
3. In Firebase Console, upload the APNs authentication key to the iOS app for `com.neurax.uniride`.
4. In Xcode, open `ios/Runner.xcworkspace`, select the Runner target, and confirm:
   - Push Notifications capability exists.
   - Background Modes includes Remote notifications.
   - The selected signing team is the production Apple Developer team.
5. Ensure the App Store provisioning profile used by Codemagic includes the push notification capability.
6. Archive or CI-build a release and inspect the signed entitlements. The effective release entitlement must show `aps-environment = production`.
7. On a real iPhone, install a TestFlight or production-signed build, allow notifications, and verify:
   - notification permission is granted
   - APNs token is available
   - FCM token is available
   - Firebase Console test push delivers in foreground, background, and terminated states
   - tapping a ride notification opens the correct ride/status screen

Exit criteria:

- A real iPhone receives production-path FCM/APNs notifications and notification taps route correctly.

## Step 4 - Create the App Record in App Store Connect

Codemagic can upload builds, but the app record and first-release metadata still need to exist in App Store Connect.

1. In App Store Connect, create a new iOS app.
2. Use bundle ID `com.neurax.uniride`.
3. Set SKU to a stable internal value, for example `uniride-ios`.
4. Fill app category, age rating, support URL, marketing URL if available, and contact details.
5. Add the privacy policy URL. Apple requires a privacy policy in App Store Connect metadata and the app should also expose it accessibly in-app.
6. Complete App Privacy answers. This app likely collects or processes account identity, contact details, location, ride/payment activity, and device tokens; verify the exact data handling before submission.
7. Prepare screenshots. Apple allows 1 to 10 screenshots per required device display set; provide high-quality iPhone screenshots at minimum.

Exit criteria:

- App Store Connect has an editable app version ready to receive the first build.

## Step 5 - Create Codemagic Apple Integration

Codemagic needs Apple access for both signing and App Store Connect upload.

1. In App Store Connect, go to Users and Access -> Integrations -> App Store Connect API.
2. Create a dedicated API key for Codemagic.
3. Use `App Manager` access, because Codemagic publishing requires it.
4. Download the `.p8` immediately. Apple only lets you download it once.
5. Record:
   - API key name
   - Issuer ID
   - Key ID
   - `.p8` private key file
6. In Codemagic, go to Team integrations -> Developer Portal -> Manage keys.
7. Add the App Store Connect API key and give it a clear reference name, for example `uniride-app-store-connect`.

Exit criteria:

- Codemagic has a working Apple Developer Portal / App Store Connect integration with App Manager access.

## Step 6 - Configure iOS Signing in Codemagic

Recommended path: use Codemagic YAML plus automatic fetching by distribution type and bundle identifier.

1. In Codemagic code signing identities, ensure an Apple Distribution certificate is available.
2. Ensure an App Store provisioning profile exists for `com.neurax.uniride`.
3. If Codemagic creates or fetches signing files, confirm the profile includes the Push Notifications capability.
4. In `codemagic.yaml`, configure:

```yaml
environment:
  ios_signing:
    distribution_type: app_store
    bundle_identifier: com.neurax.uniride
```

5. Before the Flutter build command, run:

```yaml
- name: Set up code signing settings on Xcode project
  script: xcode-project use-profiles
```

Exit criteria:

- Codemagic can fetch or generate the distribution certificate and App Store provisioning profile for `com.neurax.uniride`.

## Step 7 - Add `codemagic.yaml`

Add the YAML only after the external Apple/Firebase values are known. A starting workflow should look like this, with real secret groups and values substituted in Codemagic:

```yaml
workflows:
  ios-app-store:
    name: iOS App Store
    max_build_duration: 120
    instance_type: mac_mini_m2

    integrations:
      app_store_connect: uniride-app-store-connect

    environment:
      flutter: stable
      groups:
        - uniride_production_mobile
      ios_signing:
        distribution_type: app_store
        bundle_identifier: com.neurax.uniride

    scripts:
      - name: Get Flutter packages
        script: flutter pub get

      - name: Analyze
        script: flutter analyze

      - name: Test
        script: flutter test

      - name: Set up code signing settings on Xcode project
        script: xcode-project use-profiles

      - name: Build iOS IPA
        script: |
          flutter build ipa --release \
            --build-name=1.0.0 \
            --build-number=$BUILD_NUMBER \
            --dart-define=APP_ENV=production \
            --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-production.onrender.com \
            --dart-define=UNIRIDE_SUPABASE_URL=$UNIRIDE_SUPABASE_URL \
            --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=$UNIRIDE_SUPABASE_PUBLISHABLE_KEY

    artifacts:
      - build/ios/ipa/*.ipa
      - build/ios/archive/*.xcarchive

    publishing:
      app_store_connect:
        auth: integration
        submit_to_testflight: false
```

Notes:

- Keep `submit_to_testflight: false` for the first CI upload so we can inspect the build in App Store Connect manually.
- Add `submit_to_testflight: true` only after the first upload is stable.
- Do not set `submit_to_app_store: true` until we have completed TestFlight QA and app metadata.
- Store `UNIRIDE_SUPABASE_URL` and `UNIRIDE_SUPABASE_PUBLISHABLE_KEY` in a Codemagic environment variable group, not in the repository.

Exit criteria:

- `codemagic.yaml` is committed and Codemagic detects the `ios-app-store` workflow.

## Step 8 - Run Local Release Validation

Before spending Codemagic build minutes, run the checks available locally.

```bash
flutter pub get
flutter analyze
flutter test
flutter build ios --release --no-codesign \
  --dart-define=APP_ENV=production \
  --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-production.onrender.com \
  --dart-define=UNIRIDE_SUPABASE_URL=<production Supabase URL> \
  --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=<production Supabase publishable key>
```

On a machine with signing access, also run:

```bash
flutter build ipa --release \
  --dart-define=APP_ENV=production \
  --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-production.onrender.com \
  --dart-define=UNIRIDE_SUPABASE_URL=<production Supabase URL> \
  --dart-define=UNIRIDE_SUPABASE_PUBLISHABLE_KEY=<production Supabase publishable key>
```

Exit criteria:

- Analyze, tests, and a release iOS build complete without production config errors.

## Step 9 - Run the First Codemagic Build

1. Push the branch containing `codemagic.yaml`.
2. In Codemagic, scan the repository for configuration.
3. Select `ios-app-store`.
4. Confirm the required secret group exists.
5. Start a manual build.
6. If signing fails, check:
   - Apple API key role is `App Manager`
   - `bundle_identifier` is exactly `com.neurax.uniride`
   - App Store profile exists and includes Push Notifications
   - `xcode-project use-profiles` ran before `flutter build ipa`
7. If upload fails, check:
   - App Store Connect app record exists
   - build number is unique
   - API key has publishing access

Exit criteria:

- Codemagic produces an `.ipa` and uploads it to App Store Connect.

## Step 10 - Process the Build in App Store Connect

1. Wait for Apple processing. Codemagic notes that post-processing can be asynchronous; Apple may also email build processing failures.
2. In App Store Connect -> TestFlight, select the uploaded build.
3. Answer export compliance questions if prompted.
4. Add internal testers first.
5. Do not start external TestFlight or App Review until iOS notification testing passes on a real device.

Exit criteria:

- Internal testers can install the build from TestFlight.

## Step 11 - TestFlight Release QA

Run this on real devices with production backend/Firebase/Supabase:

1. Fresh install.
2. Sign up / sign in.
3. Complete profile.
4. Student ride request.
5. Driver receives notification and accepts.
6. Student receives driver-accepted notification.
7. Scheduled shared ride happy path, including notification reminders.
8. Notification tap recovery into the correct ride/status screen.
9. Wallet deposit and QR payment flows.
10. Account deletion or logout, if exposed.
11. Offline/poor network behavior.
12. Production backend health checks and worker health during the test.

Exit criteria:

- No critical ride, auth, payment, notification, or data-consistency issues remain.

## Step 12 - Complete App Store Metadata and Review Prep

1. Upload final screenshots.
2. Finalize description, keywords, support URL, and privacy policy URL.
3. Complete App Privacy responses accurately.
4. Complete age rating.
5. Complete pricing and availability.
6. Add App Review notes:
   - test account credentials, if review needs login
   - short explanation of campus/ride flow
   - any location or notification behavior reviewers must exercise
7. Confirm the app has an accessible privacy policy in-app.
8. Confirm permission prompts have clear purpose strings. Current iOS strings cover location and camera; notification permission copy is system/plugin-driven unless customized.

Exit criteria:

- The App Store version page has no missing metadata warnings.

## Step 13 - Submit for App Review

Recommended first release settings:

1. Submit manually from App Store Connect after TestFlight QA.
2. Use manual release after approval unless there is a specific launch date.
3. Do not enable Codemagic `submit_to_app_store: true` until we have completed at least one manual App Store submission successfully.

Exit criteria:

- App is submitted for review and the team is monitoring App Store Connect/email for reviewer feedback.

## Step 14 - After Approval

1. Release manually or according to the selected release mode.
2. Monitor:
   - Render API and worker health
   - Firebase Auth and Firestore activity
   - FCM delivery behavior
   - Supabase errors and database load
   - payment provider callbacks
3. Keep the Codemagic workflow manual until the release process is stable.
4. After the first successful release, consider enabling:
   - automatic TestFlight upload on release branches
   - `submit_to_testflight: true`
   - beta tester groups
   - release notes publishing

Exit criteria:

- Production release is live and monitored.

