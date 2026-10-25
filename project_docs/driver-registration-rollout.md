# Phone-based Driver registration rollout

New Drivers authenticate with a Nigerian phone number and password. Firebase Auth still owns credentials and sessions: the backend derives a project-specific opaque email alias with HMAC-SHA-256, while the password is sent only to Firebase Auth. The permanent application identity remains the Firebase UID.

Registration is server-authoritative. One Firestore transaction consumes the signed signup attempt and creates the rider profile, zero-balance NGN wallet, active payment profile, phone/plate reservations, private phone-auth identity, and recoverable registration operation. Custom claims are synchronized and finalized in a retryable second phase.

Plate normalization trims leading and trailing whitespace only. It does not uppercase or otherwise rewrite the value. Driver phone is immutable after registration; plate editing retains its existing behavior.

## Release artifacts

- Mobile: `1.0.7+119` or later.
- Firebase Functions: `prepareDriverPhoneAuth`, `resumeDriverPhoneSignup`, `cancelUnprovisionedDriverSignup`, `completeDriverRegistration`, and `completeUserProfile` (deploying the complete Functions codebase is preferred).
- Firestore rules and indexes, including TTL policies for signup attempts and rate-limit buckets.
- Wallet API/server, for phone-Driver deposit receipt emails and deletion of private phone-auth identity records.
- Firebase console configuration: Email/Password provider, email-enumeration protection, and App Check provider registrations.

No Firestore/Eventarc trigger is part of this design. Deploying it does not recreate `reconcileDriverIdentity` or require an Eventarc service agent.

## Configuration invariants

`DRIVER_PHONE_ALIAS_HMAC_KEY` is a Secret Manager secret bound only to the relevant callable Functions. Use a different random value in staging and production. The value must be standard base64 encoding of at least 32 random bytes.

Generate a value locally, then paste it into the interactive Firebase CLI prompt:

```bash
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"
firebase functions:secrets:set DRIVER_PHONE_ALIAS_HMAC_KEY --project uniride-staging
firebase functions:secrets:set DRIVER_PHONE_ALIAS_HMAC_KEY --project uniride-142c3
```

Never commit or log the values. Preserve each environment's version-1 secret: changing it changes every derived alias and prevents existing phone/password Drivers from signing in. A future rotation must introduce a new alias version while retaining version 1 for existing accounts.

`DRIVER_PHONE_SIGNUP_ENABLED` is explicitly `false` in both checked-in project environment files. This blocks only new signup preparation. Sign-in, recovery of an already-created partial account, legacy email/Google Drivers, and all active account functionality remain available. Enabling or disabling the flag requires redeploying `prepareDriverPhoneAuth` because Functions environment values are revision configuration.

## Pre-deployment gates

Use credentials scoped to the exact target project. The phone-auth audit requires the project ID explicitly and never prints raw phone numbers, plates, aliases, passwords, or tokens.

```bash
cd functions
npm ci
npm test
npm run audit:driver-registration
npm run audit:driver-phone-auth -- --project=uniride-staging
```

For production, replace the project with `uniride-142c3`. Resolve every reported issue before enabling signup, especially:

- duplicate normalized Driver phones;
- invalid or missing phone reservations;
- missing Auth users or wallets;
- any Auth account already using the reserved `driver-v...firebaseapp.com` namespace without a matching private identity;
- alias/profile/identity mismatches; and
- stale alias-only Auth users.

The phone-auth audit is dry-run by default. A stale alias-only Auth user may be removed only with the explicit project confirmation below. Apply mode rechecks all profile, wallet, registration, reservation, bank, withdrawal, ledger, payment-attempt, payout, and account-deletion resources before deleting Auth.

```bash
npm run audit:driver-phone-auth -- \
  --project=uniride-staging \
  --apply-stale-alias-users \
  --confirm-project=uniride-staging
```

Do not use apply mode for an alias account that has any application or financial resource. Complete setup or use the normal account-deletion saga instead.

## Staging deployment

1. In Firebase Authentication, confirm Email/Password sign-in is enabled, the password policy accepts the selected 6–128-character client policy, and email-enumeration protection is enabled.
2. Register the Android staging app with Play Integrity and the iOS staging app with App Attest (DeviceCheck fallback). Leave enforcement off; this release collects Authentication and Functions metrics only. Register debug tokens used by authorized development/CI builds.
3. Create the staging HMAC secret as described above.
4. Keep `DRIVER_PHONE_SIGNUP_ENABLED=false`.
5. Deploy Firestore rules and indexes, then Functions:

   ```bash
   firebase deploy --only firestore:rules,firestore:indexes --project uniride-staging
   firebase deploy --only functions --project uniride-staging
   ```

6. Deploy the wallet API/server from the same commit. This is required before a phone-based Driver can start a wallet deposit without exposing the internal alias to Flutterwave. It also makes normal account deletion remove `driver_auth_identities/{uid}`.
7. Build and distribute mobile `1.0.7+119` from the same commit. Android release uses Play Integrity; iOS release uses App Attest with DeviceCheck fallback.
8. Verify with signup still disabled that legacy email/Google Drivers and students can sign in, and that existing Drivers can generate QR, receive payment, deposit, configure bank details, withdraw, and delete an eligible account.
9. Set `DRIVER_PHONE_SIGNUP_ENABLED=true` in `.env.uniride-staging` and deploy `prepareDriverPhoneAuth` again.
10. Run the staging matrix below. Rerun both audits and archive their redacted output with the release evidence.

## Required staging matrix

- Create a phone/password Driver from Nigerian local format and confirm the stored profile uses E.164.
- Sign out and sign back in with both local and `+234` formatting.
- Confirm duplicate phone and exact duplicate trimmed plate conflicts create no partial wallet/profile writes.
- Force a failure after Firebase Auth creation, restart the app, and finish setup through recovery.
- Confirm cancellation succeeds only before any application/financial resource exists.
- Confirm password change requires the current password and the signed-out screen offers no fake reset-email flow.
- Confirm Settings, logs, Flutterwave payloads, and errors never expose the internal alias.
- Generate and scan the permanent Driver QR; complete a payment and observe the Driver receipt/activity update.
- Start a Driver wallet deposit, provide a receipt email, complete and reconcile the deposit.
- Configure a bank account and exercise a controlled low-value withdrawal through its final state.
- Confirm direct Driver phone edits fail, plate edits retain current behavior, and student phone edits remain allowed.
- Confirm existing email/Google Drivers retain their UID and every wallet/payment/withdrawal capability.
- Inspect App Check metrics for Authentication and Functions while enforcement remains off.

## Production rollout

1. Promote the exact staging-approved commit and repeat the production dry-run audits.
2. Create and bind the independent production HMAC secret.
3. Enable email-enumeration protection and register production App Check providers, still without enforcement.
4. Keep production phone signup disabled while deploying rules/indexes, Functions, the wallet API/server, and mobile `1.0.7+119`.
5. Verify legacy sign-in and the existing Driver money paths in production with controlled accounts.
6. Change only `.env.uniride-142c3` to `DRIVER_PHONE_SIGNUP_ENABLED=true` and deploy `prepareDriverPhoneAuth`.
7. Run one controlled production signup and the QR receive/deposit/withdrawal smoke tests. Then monitor before expanding acquisition.

## Monitoring

Alert on:

- `driver_phone_auth_prepared` volume by mode and App Check presence;
- callable `resource-exhausted`, `permission-denied`, and `failed-precondition` rates;
- `driver_registration_completed` and `driver_registration_completion_failed`, grouped by sanitized stage/code;
- registrations in `claims_pending` for more than five minutes or repeated `failed` state;
- unprovisioned alias counts, alias/identity/profile mismatches, and cancellation failures;
- differences among active Driver profiles, wallets, payment profiles, operations, and owned reservations; and
- deposit, payment, and withdrawal error-rate changes for phone-auth Drivers.

Never add raw phones, plates, aliases, passwords, signup tokens, HMAC fingerprints, or provider error bodies to logs or analytics.

## Rollback

Set `DRIVER_PHONE_SIGNUP_ENABLED=false` and redeploy `prepareDriverPhoneAuth` first. This stops only new phone signup preparation. Keep alias derivation, alias sign-in, partial-signup recovery, rules, TTL, private identity records, deletion cleanup, and the wallet API changes deployed so existing phone Drivers remain fully functional.

Do not rotate/delete the HMAC secret, delete alias Auth users, revert to web approval, or remove the new callables during rollback. Investigate and repair failed registrations, validate in staging, then re-enable signup with another `prepareDriverPhoneAuth` deployment.
