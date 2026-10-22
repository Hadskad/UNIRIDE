# iOS Wallet Release Runbook

This runbook covers the DigiCamp wallet and scan-to-pay iOS app. The production bundle ID is currently `com.neurax.uniride`; changing it is a separate product/signing migration and must not happen during an ordinary release.

## Current platform contract

- Display name: `DigiCamp`.
- Camera permission is required only for QR payment scanning.
- Remote-notification background mode is retained for optional wallet notifications.
- Location permissions and background location are not used.
- `uniride://deposit-result` is retained for provider deposit return handling.
- Production Firebase uses the bundled `ios/Runner/GoogleService-Info.plist`.
- Staging Firebase is fail-closed: a staging build must provide the `UNIRIDE_IOS_FIREBASE_*` dart-defines. It will not silently use the production plist.

## One-time Apple/Firebase setup

1. Create or verify the production App ID and App Store Connect app for `com.neurax.uniride`.
2. Create a distinct staging Firebase iOS app. Prefer a distinct staging bundle ID if the product owner approves the bundle-ID/signing change; otherwise tightly restrict internal distribution and verify the injected project ID.
3. Enable Push Notifications on each Apple App ID that uses FCM.
4. Create an APNs authentication key and upload it only to the matching Firebase project.
5. Create development/distribution certificates and matching provisioning profiles.
6. Configure App Store Connect API access for CI with the minimum role needed to upload builds.
7. Store certificates, profiles, API keys, Firebase staging values, and backend URLs in CI secret groups—not in Git.

Required staging Firebase dart-defines:

```text
UNIRIDE_IOS_FIREBASE_API_KEY
UNIRIDE_IOS_FIREBASE_APP_ID
UNIRIDE_IOS_FIREBASE_MESSAGING_SENDER_ID
UNIRIDE_IOS_FIREBASE_PROJECT_ID
UNIRIDE_IOS_FIREBASE_STORAGE_BUCKET
UNIRIDE_IOS_FIREBASE_BUNDLE_ID
```

## CI compile gate

The repository Flutter workflow runs a macOS no-codesign build for every change. This proves that the iOS project compiles; it does not prove signing, APNs delivery, Firebase environment correctness, or App Store upload.

```bash
flutter pub get
flutter analyze
flutter test
flutter build ios --release --no-codesign \
  --dart-define=APP_ENV=staging
```

Because Firebase initializes at runtime, this compile-only job does not need secret staging values. Any installed staging build does.

## Internal staging build

Build from the same release-candidate commit deployed to the staging API and Firebase project:

```bash
flutter build ipa --release \
  --dart-define=APP_ENV=staging \
  --dart-define=UNIRIDE_API_BASE_URL=https://<staging-api> \
  --dart-define=UNIRIDE_IOS_FIREBASE_API_KEY="$UNIRIDE_IOS_FIREBASE_API_KEY" \
  --dart-define=UNIRIDE_IOS_FIREBASE_APP_ID="$UNIRIDE_IOS_FIREBASE_APP_ID" \
  --dart-define=UNIRIDE_IOS_FIREBASE_MESSAGING_SENDER_ID="$UNIRIDE_IOS_FIREBASE_MESSAGING_SENDER_ID" \
  --dart-define=UNIRIDE_IOS_FIREBASE_PROJECT_ID="$UNIRIDE_IOS_FIREBASE_PROJECT_ID" \
  --dart-define=UNIRIDE_IOS_FIREBASE_STORAGE_BUCKET="$UNIRIDE_IOS_FIREBASE_STORAGE_BUCKET" \
  --dart-define=UNIRIDE_IOS_FIREBASE_BUNDLE_ID="$UNIRIDE_IOS_FIREBASE_BUNDLE_ID"
```

Before distributing, inspect the build configuration and startup diagnostics to prove:

- app environment is staging;
- Firebase project ID is the staging project;
- API URL is the staging API;
- the build contains no production provider or service-account secret.

## Required real-device staging checks

1. Fresh install, sign-in, sign-out, account switch, and wallet provisioning.
2. Camera permission denied/allowed and QR scanning.
3. Deposit provider return through the `uniride` URL scheme and interrupted-return recovery.
4. Scan-to-pay success, wrong PIN, insufficient funds, timeout, retry, and stored receipt recovery.
5. Driver cold-open balance/activity confirmation and latest-transaction popup acknowledgement.
6. Payout-account setup, withdrawal request, background/resume, and pending recovery.
7. Notification permission denied/allowed, token rotation, and wallet-neutral notification delivery.
8. Account deletion with non-empty and empty-wallet cases.
9. Weak network, offline/online transition, process kill, and restart during each money-movement flow.

## App Store privacy and review material

Verify the final App Privacy answers against the shipped code and policies. The wallet can process account identity/contact data, financial/payment activity, payout-account details, device tokens, diagnostics, and camera access. Do not declare location collection unless it is reintroduced and actually collected.

Provide reviewers with:

- a test account that contains test funds only;
- a test driver QR/payment code;
- steps to test deposit, scan-to-pay, receipt/history, and withdrawal without real money;
- an explanation that notification permission is optional;
- support and privacy-policy URLs.

## Production archive and upload

Production must be built from the exact commit/tag approved in staging:

```bash
flutter build ipa --release \
  --dart-define=APP_ENV=production \
  --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-production.onrender.com
```

Do not pass staging Firebase values to the production build. Confirm the archive uses:

- bundle ID `com.neurax.uniride`;
- the intended production signing team/profile;
- the production Firebase plist/project;
- the production API URL;
- the version/build number recorded in the release evidence.

Upload to TestFlight first. Run the production smoke test with controlled low-value accounts before submitting for review or expanding phased release.

## Stop conditions and rollback

Pause distribution or phased rollout if any of these occur:

- the app connects to the wrong Firebase project or API;
- a debit/credit/receipt does not reconcile;
- duplicate money movement occurs;
- wallet cache crosses accounts;
- worker/deep health is degraded;
- deposit return, QR scanning, withdrawal recovery, or account deletion is broken;
- a signing, entitlement, privacy, or notification configuration differs from the approved candidate.

Use the previous approved App Store build for rollback where Apple permits it, and redeploy the matching last-known-good backend commit. Never repair a release by manually editing wallet balances or immutable financial records.
