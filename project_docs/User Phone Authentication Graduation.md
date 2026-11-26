# User Phone Authentication Graduation

## Summary

Extend the existing Driver phone-auth architecture to new User accounts while preserving every existing User UID, profile, wallet, claim, role, and login method.

- New User signup becomes phone-only: name, Nigerian phone, password, SMS OTP.
- OTP is required once during account creation and for password recovery only.
- Normal login uses phone and password.
- The UI label is **User**; the persisted role remains `student`.
- Existing email/Google Users continue signing in exactly as today. They are not migrated or automatically linked to phone authentication.
- Keep Firebase Email/Password enabled because internal phone aliases depend on it.
- Follow Firebase’s native [`verifyPhoneNumber`](https://firebase.google.com/docs/auth/flutter/phone-auth) and [`linkWithCredential`](https://firebase.google.com/docs/auth/flutter/account-linking) flow so the password and verified-phone providers share one Firebase UID.

## Interfaces and Data Contracts

- Generalize shared Driver phone-auth primitives—normalization, alias derivation, attempts, callback fencing, recovery, error mapping, and safe cancellation—without changing existing Driver callable names or payloads.
- Add these User-specific callable functions:
  - `prepareUserPhoneAuth({phone, mode, appBuildNumber})`
  - `resumeUserPhoneSignup({signupAttemptId, signupAttemptToken})`
  - `completeUserPhoneRegistration({name, phone, signupAttemptId, signupAttemptToken})`
  - `prepareUserPasswordRecovery({phone})`
  - `cancelUnprovisionedUserSignup()`
- Use deterministic internal aliases shaped as `student-v1-<HMAC>@<project>.firebaseapp.com`. Never display, log, store as a contact address, or send this alias to a payment provider.
- Add:
  - `USER_PHONE_ALIAS_HMAC_KEY`: independent, project-specific, base64 secret of at least 32 random bytes.
  - `ACCOUNT_PHONE_RESERVATION_HMAC_KEY`: shared cross-role secret used to create non-reversible reservation IDs.
  - `USER_PHONE_SIGNUP_ENABLED`: affects signup only; login and recovery remain available.
  - `USER_PHONE_AUTH_CUTOVER_AT`: server-authoritative cutoff for legacy account creation.
  - A minimum supported app build for User phone signup.
- Add server-only collections:
  - `student_auth_identities`
  - `student_auth_signup_attempts`
  - `student_auth_cancellations`
  - `student_registration_operations`
  - `account_phone_reservations`
  - `account_phone_auth_rate_limits`
- Give attempts and rate-limit buckets Firestore TTL fields. Deny all client reads and writes to these collections.
- Preserve the existing User profile and wallet schemas. Registration must continue using the canonical Student profile, wallet, `wallet_provisioning`, and claim builders.

## Implementation Changes

### Client flow

- Change “Continue with Phone” to open an adaptive role selector with **User** and **Driver** choices.
- Keep a secondary “Sign in to an existing email account” path. Remove new email-account creation from the current email screen while preserving email login and password reset.
- Build the User flow from the generalized Driver components:
  - Sign up: name, Nigerian phone, password, password confirmation, consent disclosure.
  - Sign in: phone and password.
  - Verification: six-digit OTP, Android automatic verification, manual entry, resend cooldown, timeout handling, and stale-callback protection.
- Before sending the OTP, disclose that Firebase sends and stores the number for authentication and abuse prevention, as required by Firebase’s phone-auth guidance.
- Signup sequence:
  1. Prepare a signed, rate-limited server attempt and receive the internal alias.
  2. Create the Firebase password account using the alias.
  3. Call `verifyPhoneNumber`.
  4. Build the `PhoneAuthCredential` and call `currentUser.linkWithCredential`.
  5. Refresh the ID token and call `completeUserPhoneRegistration`.
  6. Wait for successful claims synchronization before entering the User shell.
- Persist only the minimum resumable draft and opaque attempt details; never persist the password or OTP. Clear all draft state after completion or cancellation.
- On restart, detect incomplete User alias accounts and resume verification/provisioning. Allow safe cancellation only when the backend proves that no profile, wallet, claims, payment resources, or operations exist.
- Generalize password recovery:
  - Verify the phone through Firebase.
  - Confirm the signed-in UID has the exact User alias, password provider, linked phone provider, complete `student` profile, and matching phone.
  - Require the refreshed token’s latest sign-in provider to be `phone`.
  - Call Firebase `updatePassword`, then sign out; the next login uses phone and the new password.
- Keep the login phone immutable in the app. Phone changes are support-assisted and outside this implementation.
- Generalize internal-alias detection in Settings and payment/top-up paths. Prompt for a real receipt/contact email only when the financial provider requires one; do not replace the Auth alias.

### Backend provisioning and compatibility

- `completeUserPhoneRegistration` must fetch the Firebase Auth user and validate:
  - Exact deterministic alias and alias version.
  - Enabled password provider.
  - Linked Firebase Phone provider with the exact normalized E.164 number.
  - Valid, unexpired, UID-bound, single-use signup attempt using constant-time token comparison.
  - No conflicting profile, role, operation, cancellation, or global phone reservation.
- Provision atomically:
  - Existing-format `users/{uid}` Student profile.
  - Canonical Student wallet and `wallet_provisioning` marker.
  - `student_auth_identities/{uid}`.
  - Active global phone reservation.
  - Registration operation in `claims_pending`.
  - Consumed signup attempt.
- Synchronize the existing `student` claims after the transaction, refresh the client token, then mark the operation `active`. Claims failures remain idempotently retriable and never create a second wallet.
- Enforce one phone → one UID → one immutable role across Users and Drivers:
  - Backfill `account_phone_reservations` for every active existing profile.
  - Make both new User and future Driver registration check and create the global reservation transactionally.
  - Retain current Driver reservations and identity documents for compatibility.
  - Abort rollout if the audit finds duplicate phones, conflicting owners, invalid numbers, or Auth/profile mismatches. Never auto-merge or delete accounts.
- Keep `completeUserProfile` for existing and pre-cutover incomplete email/Google accounts only:
  - Existing complete profiles always remain valid.
  - Auth accounts created before the cutoff may complete the legacy Student profile.
  - Post-cutover Auth-only accounts are rejected with an upgrade-required result.
  - Safely delete such post-cutover orphan accounts only after a comprehensive server-side no-resources proof. If proof fails, deny access, retain the account, and emit an operational alert.
- Extend account deletion to remove the User phone identity, release only the caller-owned global reservation, expire signup state, and mark the registration operation deleted while preserving existing wallet-close safeguards.

### Session security

- A linked Firebase Phone provider can technically sign in through OTP from a modified client. Enforce the requested phone-and-password login policy at every data boundary:
  - For accounts whose Auth email matches an internal Driver/User alias, normal Firestore, Storage, callable, and custom-server access requires `firebase.sign_in_provider == "password"`.
  - Phone-provider sessions may perform only the narrow signup/recovery operations required for verification and password replacement.
  - Recovery sessions cannot read wallet/profile data or invoke business operations.
- Apply this rule centrally in Firestore rules, Cloud Function authorization helpers, and the custom API’s authentication middleware.
- Preserve normal email and federated-provider behavior for legacy Users.
- Retain generic user-facing errors, server-side rate limits by IP/phone/purpose, bounded function instances, structured PII-safe logs, email-enumeration protection, and App Check tokens. Monitor App Check before enforcing it, following Firebase’s [App Check rollout guidance](https://firebase.google.com/docs/app-check/flutter/default-providers).

## Rollout and Verification

- Create an idempotent audit/backfill command that is dry-run by default, paginates Auth and Firestore, redacts phone numbers in reports, and requires an explicit `--apply`.
- Deployment order:
  1. Deploy rules, indexes/TTL policies, shared authorization changes, server changes, secrets, and functions with User signup disabled.
  2. Run the collision/integrity audit in staging and production.
  3. Resolve every reported conflict manually, then apply and verify global reservations.
  4. Test the new app in staging with Firebase fictional numbers and real Android/iOS devices.
  5. Release the new client while signup remains disabled.
  6. Set the minimum build and exact cutoff timestamp, enable User phone signup, and remove new email signup from the released UI.
  7. Monitor SMS quota/cost, preparation and completion rates, linked-provider failures, claim retries, orphan cancellations, wallet provisioning, and cross-role conflicts.
  8. Enforce App Check for Functions and Authentication only after valid-client metrics show safe adoption. Firebase Authentication enforcement requires Identity Platform.
- Rollback disables only new User signup. Existing phone-password login, recovery, Driver authentication, and all legacy User logins remain operational.

## Test Plan and Acceptance Criteria

- Unit and emulator tests:
  - Alias determinism, secret separation, Nigerian normalization, attempt expiry/replay, constant-time verification, rate limits, and feature/build gates.
  - Exact password-plus-phone provider linking on one UID.
  - Atomic Student profile, wallet, provisioning marker, identity, reservation, operation, and claims creation.
  - Retry after claims failure without duplicate wallets or profiles.
  - User/User, User/Driver, existing-profile, Auth-provider, and reservation collisions.
  - Cross-role attempt replay, alias mismatch, unverified/wrong phone, expired tokens, cancellation races, and unsafe-orphan deletion rejection.
  - Pre-cutover legacy completion, post-cutover rejection, and preservation of all existing complete accounts.
  - Account deletion releases only owned User authentication records and reservations.
- Security tests:
  - A direct OTP sign-in to a complete Driver or User alias cannot read Firestore or call business APIs.
  - The same account can update its password during the approved recovery session, sign out, and then regain access through password login.
  - Internal aliases never appear in UI, profile contact data, receipts, or payment-provider requests.
  - New internal collections reject all client access.
- Flutter tests:
  - User/Driver role routing, legacy email sign-in, signup validation, OTP callbacks, resend/timeout behavior, interruption recovery, cancellation, password recovery, keyboard/small-screen/tablet layouts, accessibility, and offline/retry states.
- Real-device acceptance:
  - Android automatic and manual verification.
  - iOS APNs verification and reCAPTCHA fallback.
  - Firebase fictional-number tests without hardcoded production test credentials, following the [official testing guidance](https://firebase.google.com/docs/auth/flutter/phone-auth).
  - New User receives the existing `student` role and claims, exactly one canonical wallet, and full existing User functionality.
  - Existing email/Google Users retain the same UID, data, wallet, claims, and login behavior.

## Locked Assumptions

- “User” is presentation copy only; the internal role remains `student`.
- New User signup is phone-only; existing email/Google account login remains supported.
- Existing accounts are not automatically migrated, merged, or linked.
- One normalized phone number may own only one UniRide account and one role.
- No contact email is collected during phone signup.
- Login-phone changes are support-assisted only.
- The implementation supports the same native platforms as the current Driver phone-auth flow.
