# Phone-Based Driver Authentication Plan

## Summary

Move new driver authentication to phone number + password on Android and iOS while retaining Firebase Authentication as the credential and session authority.

Firebase has no native phone-and-password provider; native phone authentication requires SMS verification. Therefore, use an opaque internal email alias backed by Firebase Email/Password. Later, link an OTP-created phone credential to the same Firebase user, preserving the UID, wallet, profile, and financial history. [Firebase phone authentication](https://firebase.google.com/docs/auth/flutter/phone-auth), [provider linking](https://firebase.google.com/docs/auth/flutter/account-linking).

Locked decisions:

- Applies only to new drivers.
- Existing email/Google drivers keep their current login and UID.
- Students continue using email authentication.
- Driver login is Nigerian phone number + password.
- Driver phone becomes immutable.
- Password policy remains Firebase’s six-character minimum, capped at 128 characters in the new UI.
- No SMS verification or self-service password recovery yet.
- App Check is monitored but not enforced.
- Future OTP is a one-time ownership-verification step; normal sign-in remains phone + password.
- Plate-number behavior remains unchanged and no reconciliation trigger is reintroduced.

## Authentication and Data Design

### Internal alias

Add a callable `prepareDriverPhoneAuth`:

```text
Input:
  phone: Nigerian local or +234 number
  mode: sign_in | sign_up

Output:
  internalAlias
  aliasVersion
  signupAttemptId?       // sign_up only
  signupAttemptToken?    // sign_up only
```

Behavior:

- Canonicalize the phone to `+234XXXXXXXXXX`.
- Derive an opaque alias using versioned HMAC-SHA-256:
  `driver-v1-<base64url digest>@<project>.firebaseapp.com`.
- Store the HMAC key separately for staging and production in Secret Manager.
- Never return whether the phone already has an account.
- Never log the phone, alias, password, or fingerprint.
- Keep alias creation behind the callable so the algorithm can be replaced without changing permanent identities.
- Use Firebase’s standard `createUserWithEmailAndPassword` and `signInWithEmailAndPassword`; passwords never pass through UniRide Functions. Firebase retains password hashing, throttling, refresh tokens, and revocation. [Firebase password authentication](https://firebase.google.com/docs/auth/flutter/password-auth).

### Server-only records

Create `driver_auth_identities/{uid}`:

```text
schemaVersion: 1
uid
identityType: "phone"
primaryPhoneE164
phoneReservationId
verification:
  status: "unverified"
  verifiedAt: null
  method: null
credential:
  strategy: "firebase_password_alias"
  alias
  aliasVersion: 1
createdAt
updatedAt
```

Create short-lived `driver_auth_signup_attempts/{attemptId}` containing the phone fingerprint, alias fingerprint, token hash, state, timestamps, and expiry. Raw passwords are never stored. Firestore rules must deny all client access to both collections.

The Firebase UID remains the permanent account identifier. Profiles, wallets, ledgers, withdrawals, and registration operations must never use the phone or alias as their primary key.

### Registration contract

Extend `completeDriverRegistration` with `signupAttemptId` and `signupAttemptToken`.

For a new operation, the callable must:

- Validate the signup attempt and authenticated UID.
- Confirm the Auth user is a password user whose email equals the expected internal alias.
- Confirm the submitted phone matches the alias-bound phone.
- Create the auth-identity document in the same Firestore transaction as the profile, wallet, phone/plate reservations, and registration operation.
- Consume the signup attempt transactionally.
- Continue using the existing recoverable custom-claims phase.

Retries for existing registration operations remain idempotent. Pre-existing legacy operations can retry without an alias attempt, but a new ordinary email/Google user cannot start a driver registration.

Add:

- `resumeDriverPhoneSignup({phone})`: authenticated; issues a fresh signup attempt only when the signed-in alias account matches that phone.
- `cancelUnprovisionedDriverSignup()`: authenticated; deletes the Firebase user only after confirming that no profile, wallet, reservation, registration operation, or financial record exists. Once provisioning has written resources, use the normal account-deletion saga.

### Immutable phone

Update Firestore rules so an active rider cannot directly change `phone`; student behavior remains unchanged. Plate editing remains as currently implemented.

A future change-phone operation must be a server-authoritative flow that verifies the new phone and atomically moves the phone reservation and identity record.

## Mobile Experience

- Replace the single entry point with:
  - `Continue with Phone` for new/current phone-password drivers.
  - `Continue with Email` for students and existing legacy drivers.
- The phone flow has Sign in and Create account modes.
- Signup collects name, Nigerian phone, plate, password, and confirmation before starting.
- Normalize Nigerian formats locally and validate again on the server.
- Ordinary email/Google onboarding exposes only the Student role.
- Backend enforcement—not UI visibility—prevents new email-based driver creation.
- On ambiguous registration failure or application restart, detect the internal alias account and route it to driver-setup recovery rather than general role selection.
- Phone conflicts require cancellation or the correct existing login; plate conflicts allow correcting the plate and retrying.
- Settings must display the real phone, never the alias.
- Replace reset-email behavior for phone accounts with an authenticated change-password screen requiring the current password and recent reauthentication.
- If a logged-out driver forgets the password, show that recovery is unavailable; do not expose a fake email-reset path.
- Retire the unused OTP screen and phone methods that call `signInWithCredential`, because that could later create a second UID. Future verification must use `currentUser.linkWithCredential`.
- Require mobile `1.0.7+119`; older builds receive an update-required response when attempting new driver creation.

## Security, Operations, and Future Verification

- Enable Firebase email-enumeration protection and map all phone/password failures to the same generic login error. [Enumeration protection](https://cloud.google.com/identity-platform/docs/admin/email-enumeration-protection)
- Accept 6–128-character passwords without custom composition rules, reflecting the selected Firebase-minimum policy. [Firebase password policies](https://cloud.google.com/identity-platform/docs/password-policy)
- Add App Check to Android using Play Integrity and iOS using App Attest with DeviceCheck fallback. Collect Authentication and Functions metrics without enforcement. [Flutter App Check](https://firebase.google.com/docs/app-check/flutter/default-providers)
- Apply cost/abuse controls to `prepareDriverPhoneAuth`: bounded instances, generic errors, server-side TTL counters, 20 signup preparations per hashed IP per hour, five per phone fingerprint per hour, and 120 sign-in alias resolutions per hashed IP per hour. Firebase continues enforcing actual password-attempt throttling.
- Do not use phone-based rate limits for failed passwords, avoiding attacker-induced account lockout.
- Add `DRIVER_PHONE_SIGNUP_ENABLED`; disabling it blocks new signup preparation while leaving sign-in and authenticated signup resumption available.
- Monitor alias resolution volume, signup funnel failures, incomplete registrations, rate-limit events, and alias/profile mismatches without recording raw identifiers.

Future verification will:

1. Authenticate the existing password account.
2. Send OTP through Firebase Phone Auth.
3. Link the resulting `PhoneAuthCredential` to the current user.
4. Verify the linked Firebase phone equals `primaryPhoneE164`.
5. Mark the identity verified without creating another UID.

Additional providers, MFA, recovery methods, or removal of the alias provider must always be linked to the existing UID. The alias may be retired only after another recoverable provider is active.

## Migration, Testing, and Rollout

- Audit existing Auth users, driver profiles, phone reservations, and wallets before rollout.
- Verify no existing Auth email uses the reserved alias namespace and no duplicate normalized driver phones exist.
- Do not rewrite existing UIDs, Auth providers, wallets, claims, or registration records.
- Add a dry-run audit for stale alias-only Auth users; deletion requires an explicit apply mode and proof that no application or financial resources exist.
- Deploy rules, private collections, indexes/TTL configuration, Functions, and secrets to staging with signup disabled.
- Register App Check providers and validate monitoring metrics.
- Run emulator/unit tests for normalization, HMAC determinism, alias/version handling, attempt expiry/consumption, enumeration-safe errors, registration idempotency, rules, cancellation safety, and account deletion.
- Run Android and iOS integration tests for signup, sign-in, restart recovery, duplicate phone/plate handling, password change, lost-password messaging, payment receipt, withdrawal, logout, and legacy email-driver login.
- Enable signup in staging, then production after verification.
- Rollback disables new signup only; alias sign-in, partial-signup resumption, and existing accounts remain operational.

Accepted risk: until OTP verification launches, anyone can claim an unregistered phone number, and a driver who forgets their password has no self-service recovery. These are explicit consequences of the selected no-verification and no-recovery policies.
