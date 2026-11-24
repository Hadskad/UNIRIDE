# SMS-verified Driver registration rollout

## Architecture and compatibility contract

Release `1.0.7+126` creates each new Driver as one Firebase Auth user with two permanently linked providers:

1. `prepareDriverPhoneAuth` validates the Nigerian number, feature gate, build, rate limits, and creates a signed signup attempt. It returns a project-bound, HMAC-derived private email alias.
2. Flutter creates that alias/password Firebase user and stores only a non-secret local draft (name, E.164 phone, and plate).
3. Native Firebase Phone Auth verifies the same number by SMS. Flutter links the resulting `PhoneAuthCredential` to the existing alias UID; it never signs in with that credential during signup.
4. `completeDriverRegistration` fetches the Auth user server-side and requires an enabled password provider, an exact linked phone provider, and an exact top-level E.164 phone match.
5. One Firestore transaction consumes the attempt and creates the rider profile, zero-balance NGN wallet, active Driver payment profile, phone/plate reservations, schema-v2 private identity, and registration operation. Claims are synchronized in the retryable second phase.

Existing schema-v1 alias/password Drivers remain supported indefinitely. Routine Driver sign-in remains phone/password through the private alias. New schema-v2 Drivers can use SMS password recovery; legacy unlinked Drivers use support recovery. Phone Auth must remain enabled after rollback because it is now part of provisioned account identity.

Never rotate or remove an environment's `DRIVER_PHONE_ALIAS_HMAC_KEY`, delete linked providers, merge UIDs, or expose an alias. A future key rotation must introduce another alias version while retaining version 1.

## Release artifacts

- Mobile `1.0.7+126` for Android and iOS. Web Driver signup is unsupported.
- Full Firebase Functions deployment, including `prepareDriverPhoneAuth`, `prepareDriverPasswordRecovery`, `resumeDriverPhoneSignup`, `cancelUnprovisionedDriverSignup`, and `completeDriverRegistration`.
- Firestore rules/indexes and TTL policies for attempts and rate-limit buckets.
- Wallet API/server from the same commit so receipt email, payments, withdrawal, and account deletion understand private phone identities.
- iOS configuration from this release: staging Firebase options, both Firebase encoded-app-ID callback schemes, Push Notifications entitlement, Background Fetch, and Remote Notifications.

`DRIVER_PHONE_SIGNUP_ENABLED=false` in both checked-in Functions environment files is the emergency and deployment gate. It blocks only new preparations. Sign-in, partial-account recovery, password recovery, and active accounts remain available. Changing it requires redeploying the affected Functions revision.

## Firebase console gates (both projects)

Complete and record these checks in Firebase/Google Cloud before distributing the build. They are external configuration and cannot be guaranteed by repository code.

- Blaze billing is linked. Email/Password and Phone providers are enabled.
- Authentication SMS region policy allows Nigeria only. Add rotated fictional Nigerian test numbers/codes to staging only; never commit them.
- Password policy permits 6–128 characters and does not force an upgrade during legacy sign-in. Email-enumeration protection remains enabled.
- App Check registrations exist for Android Play Integrity and iOS App Attest with DeviceCheck fallback. Authentication and Functions enforcement stays off (monitor-only) for this release.
- Android debug, upload, release, and Google Play App Signing SHA-1/SHA-256 fingerprints are registered in the correct project. Re-download `google-services.json` if Firebase says configuration changed.
- APNs authentication keys are uploaded to both Firebase projects. The Apple target has Push Notifications, Background Fetch, and Remote Notifications capabilities.
- Confirm the production callback scheme is `app-1-960830751983-ios-77ca2206848fc6ccd7071a` and staging is `app-1-906194516602-ios-679ef0a67897c1d0bd59c3` in Firebase Console and Xcode.

Firebase Phone Auth sends and stores submitted numbers at Google for SMS delivery and abuse prevention. The pre-send UI must retain that affirmative disclosure plus working Privacy Policy and Terms links.

## Secrets and pre-deployment audit

Use a distinct standard-base64 random value of at least 32 bytes per environment:

```bash
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"
firebase functions:secrets:set DRIVER_PHONE_ALIAS_HMAC_KEY --project uniride-staging
firebase functions:secrets:set DRIVER_PHONE_ALIAS_HMAC_KEY --project uniride-142c3
```

Never print or commit the values. Run the complete verification suite and dry-run audits with credentials scoped to the exact target:

```bash
flutter analyze
flutter test
cd functions
npm ci
npm test
npm run audit:driver-registration
npm run audit:driver-phone-auth -- --project=uniride-staging
```

Repeat the phone-auth audit with `--project=uniride-142c3` for production. Resolve duplicate normalized profile phones, linked-provider duplicates, cross-UID collisions, schema-v2/provider mismatches, reservation problems, missing wallets/payment profiles, and alias users with resources.

The audit is dry-run by default and redacts phones and aliases. Its apply mode deletes only an Auth alias UID that has no profile, identity, registration, wallet, reservation, bank, withdrawal, ledger, payment, payout, or deletion resource, after an exact project confirmation:

```bash
npm run audit:driver-phone-auth -- \
  --project=uniride-staging \
  --apply-stale-alias-users \
  --confirm-project=uniride-staging
```

Never apply a deletion to an active-resource UID. Repair it or use normal account deletion.

## Staging sequence

1. Keep signup disabled and complete every console gate above.
2. Deploy Firestore and the full Functions codebase, then deploy the wallet API/server from the same commit.
3. Distribute `1.0.7+126` from that commit. Confirm legacy Driver, email/Google, and Student sign-in plus existing wallet paths while signup is still disabled.
4. Set only staging `DRIVER_PHONE_SIGNUP_ENABLED=true` and redeploy Functions.
5. Execute the device matrix below, inspect App Check metrics with enforcement off, rerun both audits, and archive redacted evidence.
6. Promote the exact approved commit. Do not rebuild from a different source revision.

## Production sequence

1. Keep production signup disabled. Repeat all production console checks and both production dry-run audits.
2. Deploy rules/indexes, full Functions, wallet API/server, and the exact approved mobile release.
3. Verify legacy sign-in and QR receive, deposit, bank, withdrawal, and deletion paths using controlled accounts.
4. Set only production `DRIVER_PHONE_SIGNUP_ENABLED=true` and redeploy Functions.
5. Perform one controlled registration, sign-out/sign-in, password recovery, QR/payment, deposit, and low-value withdrawal smoke test. Monitor before expanding acquisition.

## Required device and interruption matrix

- Android physical device: Play Integrity, forced reCAPTCHA fallback, automatic SMS retrieval, manual OTP, resend token, wrong/expired codes, throttling, and offline retry.
- iOS physical device: silent APNs verification and reCAPTCHA fallback with Background App Refresh disabled. Validate simulator reCAPTCHA as well.
- Terminate/relaunch after password-user creation, SMS sent, credential linking, transaction completion, and claims failure. Every state must resume or be safely cancellable.
- Verify duplicate phone and exact trimmed-plate conflicts produce no partial profile, wallet, payment, reservation, or claim writes.
- Verify credential collision cleans up only through the backend no-resource fence and routes the user to sign-in/support.
- Verify schema-v2 SMS password recovery changes the password, signs out, and requires phone/password sign-in. Terminate immediately after OTP acceptance and confirm relaunch resumes only the password-completion screen; it must never enter the Driver shell. Confirm profile-validation failures sign out, expired recent-login sessions exit cleanly, and password updates reject tokens whose latest sign-in provider is not `phone`. Verify schema-v1 legacy accounts receive generic support guidance and no SMS.
- Verify legacy Driver sign-in/change-password and email/Google accounts retain their UID and capabilities.
- Exercise QR receive/payment, deposit with receipt email, bank setup, withdrawal finalization, and eligible account deletion.
- Confirm logs, analytics, crash reports, and UI never expose raw phones, OTPs, verification IDs, resend tokens, aliases, passwords, signup tokens, HMAC fingerprints, or provider error bodies.

## Monitoring and rollback

Monitor SMS sent/verified ratios, quota and throttling failures, callback failures, credential collisions, signup-to-active conversion, recovery preparation, claims-pending age, orphan Auth users, audit deltas, and wallet/payment regressions. Alert on `driver_registration_completion_failed` by sanitized stage/code and operations stuck outside `active` for more than five minutes.

Rollback starts by setting `DRIVER_PHONE_SIGNUP_ENABLED=false` and redeploying Functions. Keep Phone and Email/Password providers enabled; keep schema-v2 support, password recovery, aliases/secrets, linked providers, rules, and cleanup code deployed. Do not unlink or delete already-created accounts. Repair failures in staging before re-enabling signup.
