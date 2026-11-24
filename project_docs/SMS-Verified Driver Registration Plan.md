# SMS-Verified Driver Registration Plan

## Summary

Graduate Driver signup to a hybrid Firebase architecture:

- Preserve the private email-alias/password mechanism because Firebase does not natively support phone-number/password credentials.
- For every new Driver, create the alias/password UID first, verify the submitted phone through Firebase SMS, and permanently link the resulting `PhoneAuthCredential` to that same UID.
- Require the backend to confirm the linked Firebase phone provider and exact E.164 number before provisioning the profile, wallet, payment profile, reservations, or claims.
- Keep existing alias/password Drivers unchanged indefinitely.
- Keep separate Create Driver and Driver sign-in modes. Registration uses SMS once; routine sign-in remains phone/password.
- Support Android and iOS. Web remains out of scope.
- Raise the minimum Driver-registration build to `1.0.7+126`.
- Keep App Check in monitor-only mode and the password policy at 6–128 characters, as explicitly selected.
- Implement against Firebase’s official [Flutter Phone Auth](https://firebase.google.com/docs/auth/flutter/phone-auth), [account linking](https://firebase.google.com/docs/auth/flutter/account-linking), [Android](https://firebase.google.com/docs/auth/android/phone-auth), and [Apple](https://firebase.google.com/docs/auth/ios/phone-auth) guidance.

Current baseline is clean: Flutter auth tests pass, relevant Functions tests pass, and `flutter analyze` reports no issues.

## Client and Authentication Flow

- Retain `prepareDriverPhoneAuth` for alias derivation, signup gating, build enforcement, signup-attempt creation, and rate limiting. Call it before creating any Firebase user or sending SMS.
- Save a non-secret pending draft containing only name, normalized phone, and trimmed plate before Auth creation; never persist the password, OTP, verification ID, resend token, or alias.
- Create the alias/password Firebase user, then call native `verifyPhoneNumber` and handle all official callbacks:
  - `verificationCompleted`: link the Android auto-retrieved credential exactly once.
  - `verificationFailed`: map sanitized Firebase errors and retain resumable setup.
  - `codeSent`: display the OTP screen and retain the Android resend token.
  - `codeAutoRetrievalTimeout`: keep the latest verification ID and allow manual entry.
- Build a `PhoneAuthProvider.credential` for manual codes and call `currentUser.linkWithCredential`; never call `signInWithCredential` during signup because that could switch to another UID.
- Treat `provider-already-linked` as recoverable only when the current user’s Firebase `phoneNumber` exactly matches the normalized draft. Treat `credential-already-in-use` as an account collision, clean up the new unprovisioned alias user where safe, and direct the user to Driver sign-in/support.
- Reload the user and force-refresh the ID token after linking, then call `completeDriverRegistration`.
- Use a single-flight state machine so auto-verification, manual submission, resend, navigation, and retries cannot provision twice.
- OTP UI requirements:
  - Six numeric digits with one-time-code autofill.
  - Masked destination number.
  - 60-second resend cooldown; use `forceResendingToken` only when Android supplies it.
  - A pre-send confirmation/change-number opportunity.
  - Affirmative disclosure above the send action explaining that the phone will be sent to and stored by Google for SMS delivery and abuse prevention, with Privacy Policy and Terms links.
- Resumable setup:
  - If the app restarts with an alias/password user but no profile, route to Finish Driver setup.
  - If the phone is not linked, resend verification for the immutable draft phone.
  - If already linked, resume the signup attempt or retry provisioning without another OTP.
  - Permit plate correction before a registration operation exists.
  - Explicit cancellation deletes the Auth user only after the backend confirms no application or financial resources exist.
- Add signed-out password recovery for newly verified Drivers:
  - A rate-limited backend preflight confirms that the number belongs to an active schema-v2 Driver with a linked phone provider before SMS begins, preventing accidental creation of a new phone-only UID.
  - Complete Firebase phone verification with `signInWithCredential`, confirm the returned UID/provider/profile relationship, require a new 6–128-character password, update it, then sign out and return to phone/password login.
  - Legacy unlinked Drivers receive generic support guidance and no SMS recovery attempt.
- Retain Change Password, receipt-email collection, and existing phone/password sign-in behavior. Rename internal predicates to distinguish “alias/password Driver” from “SMS-verified linked-phone Driver.”
- Introduce testable Auth abstractions around `verifyPhoneNumber`, credential linking, and password recovery rather than embedding Firebase callbacks directly in widgets.

## Backend, Data, and Firebase Configuration

- Harden `completeDriverRegistration` for every new operation:
  - Validate the signed signup attempt and alias/password provider as today.
  - Fetch the Auth user server-side and require an enabled `password` provider, a linked `phone` provider, and `authUser.phoneNumber === normalized profile.phone`.
  - Never accept a client-declared verification flag or timestamp.
  - Preserve the existing atomic profile, wallet, payment-profile, phone/plate reservation, and operation transaction followed by retryable claims synchronization.
- Write new private identities as schema v2:
  - `verification.status = verified`
  - `verification.method = firebase_phone_auth`
  - server timestamp `verifiedAt`
  - credential strategy identifying alias/password plus linked phone
  - operation source identifying SMS-verified mobile registration
- Continue accepting and auditing schema-v1 `firebase_password_alias` identities for legacy Drivers without modifying their UIDs, providers, profiles, or wallets.
- Update `resumeDriverPhoneSignup` and `cancelUnprovisionedDriverSignup` to support alias users whose phone provider may already be linked.
- Add a rate-limited `prepareDriverPasswordRecovery` callable that returns only generic eligibility/error information and logs no identifiers.
- Expand the phone-auth audit to enumerate all Auth phone providers and detect duplicate normalized phones, phone-provider/UID/profile mismatches, schema-v2 identities without a linked provider, linked phones without identities, alias/phone collisions, and stale no-resource Auth users. Never merge or delete active-resource UIDs automatically.
- Preserve the HMAC alias secret and sign-in mapping indefinitely; it remains required for both legacy and new phone/password login.
- Firebase console/configuration gates for staging and production:
  - Blaze billing linked; Phone and Email/Password providers enabled.
  - SMS region policy allowlists Nigeria only.
  - Password policy explicitly enforces 6–128 characters for new passwords without forced upgrade on legacy sign-in.
  - Email-enumeration protection remains enabled.
  - App Check registrations and metrics remain monitor-only for Authentication and Functions.
  - Add frequently rotated fictional Nigerian test numbers/codes to staging; never place them in source.
- Android:
  - Register debug, upload, release, and Google Play App Signing SHA-1/SHA-256 fingerprints in the correct Firebase project.
  - Validate Play Integrity and forced reCAPTCHA fallback.
- iOS:
  - Complete the missing staging Firebase app/options.
  - Upload APNs authentication keys to both Firebase projects.
  - Enable Push Notifications plus Background Fetch and Remote Notifications.
  - Add the Firebase encoded-app-ID callback schemes required for both environments while preserving existing Google Sign-In and deposit schemes.
  - Validate silent APNs verification and reCAPTCHA fallback with Background App Refresh disabled.
- Rewrite `project_docs/driver-registration-rollout.md` to describe this hybrid architecture, configuration, recovery, audits, rollout, monitoring, and rollback. Update testing documentation and CI instructions accordingly.

## Rollout and Operations

- Run the expanded dry-run audit against staging and production before deployment. Preserve active UIDs; delete stale no-resource users only through explicit apply mode with exact-project confirmation.
- Deploy backend compatibility first with Driver signup disabled and minimum build 126. Confirm existing alias/password and email/Google accounts still sign in.
- Configure Phone Auth, Nigerian SMS policy, fingerprints, APNs, callback schemes, fictional test numbers, and monitor-only App Check before distributing mobile.
- Release `1.0.7+126` from the same commit to Android and iOS, then enable staging signup and complete the full staging matrix.
- Promote the exact approved commit to production while signup remains disabled. Verify legacy sign-in and wallet paths, then enable signup and perform one controlled production registration.
- Monitor Firebase SMS sent/verified ratios, quota and throttling errors, verification callback failures, linking collisions, signup-to-registration conversion, recovery attempts, claims-pending age, orphan Auth users, and wallet/payment regressions. Follow Firebase’s documented [phone-auth limits and abuse controls](https://firebase.google.com/docs/auth/limits).
- Never log raw phones, OTPs, verification IDs, resend tokens, aliases, passwords, signup tokens, or provider error bodies.
- Rollback by disabling new Driver signup first. Keep Phone Auth enabled, retain schema-v2 support, recovery, alias secrets, linked providers, and all provisioned accounts so already-created Drivers continue working.

## Test Plan and Acceptance Criteria

- Flutter unit/widget tests cover signup state transitions, all four Firebase callbacks, Android auto-verification, manual OTP, resend tokens, iOS null resend token, timeout, wrong/expired codes, double-callback races, consent copy, masking, app restart, cancellation, linking collisions, and recovery sign-out.
- Functions tests cover exact phone/provider validation, legacy schema compatibility, schema-v2 writes, expired attempts, disabled signup, build cutoff, duplicate phone/plate conflicts, idempotent retry, recovery eligibility, cancellation fencing, and redacted logs.
- Add Auth + Functions + Firestore emulator integration coverage using the official [Authentication Emulator phone flow](https://firebase.google.com/docs/emulator-suite/connect_auth); use Firebase fictional numbers for staging device tests.
- Physical-device staging matrix includes:
  - Android Play Integrity and reCAPTCHA fallback.
  - Android auto-retrieval and manual entry.
  - iOS silent APNs verification, simulator reCAPTCHA, and physical-device fallback.
  - App termination after password creation, code sent, credential linking, transaction completion, and claims failure.
  - Existing-phone Create attempt, duplicate plate, SMS quota/throttling, offline/retry, and account cancellation.
  - New-driver OTP password recovery followed by mandatory phone/password login.
  - Legacy Driver sign-in/change-password behavior and support-only recovery.
  - QR receive, deposit with receipt email, withdrawal, account deletion, and claims/role regression checks.
- Acceptance requires that no new Driver resource is provisioned without a server-confirmed linked Firebase phone provider matching the stored E.164 phone, no old build can create a Driver, and every interruption is either resumable or safely cancellable without UID or financial-resource loss.
