# Driver account approval rollout

Keke Driver onboarding is approval-gated. Firebase Authentication still owns
the applicant's email/password credential, but a new identity receives no
`users/{uid}` rider profile and no `app_role: rider` claim until an administrator
approves its immutable request.

Approval now provisions `users/{uid}` and `wallets/{uid}` together in one
Firestore transaction before synchronizing Auth claims. A newly created wallet
starts with zero balances, `NGN` currency, the `rider` role, and withdrawal
concurrency schema version 2. This applies to approvals completed after this
release; it does not backfill already-approved Drivers.

User-role onboarding is unchanged.

## Pre-deployment checks

Run the complete test and validation set:

```powershell
cd functions
npm test
npm run audit:legacy-riders

cd ..
flutter analyze lib/features/auth lib/app/uniride_shell.dart
flutter test test/features/auth
```

The legacy audit is read-only and prints UIDs, never applicant PII. Resolve all
reported incomplete profiles, missing Auth users, and profile/claim mismatches
before production. Complete existing riders are grandfathered and are not
inserted into the request queue.

From `digicamp-admin-console`:

```powershell
npm run lint
npm run build
```

## Deployment order

1. Deploy `firestore.rules` and `firestore.indexes.json` to staging.
2. Wait for the `driver_account_creation_requests` composite index to become
   enabled.
3. Deploy all Firebase Functions from `uniride/functions`.
4. Deploy the admin console with the same Firebase project configuration used
   by the Functions deployment.
5. Publish the Flutter build containing the pending-request UI.
6. Complete the staging acceptance checks below, then repeat the same order in
   production.

When the base approval workflow is already deployed, this wallet-provisioning
release requires only steps 3 and 4. It does not change Firestore rules,
indexes, or Flutter code, so the mobile application does not need a rebuild.

This is an immediate cutover. Older app builds are securely routed into the
pending queue when they try to self-complete a new rider profile, but they can
show their legacy role-sync error after submission until they update. They
cannot receive a rider role claim without admin approval.

## Staging acceptance

1. Create a User account and confirm normal profile completion and access.
2. Create a Keke Driver account and confirm the processing dialog signs the
   applicant out.
3. Confirm `driver_account_creation_requests/{uid}` contains normalized name,
   server-derived email, phone, uppercase plate number, and `status: pending`.
4. Confirm no rider `users/{uid}` profile or `app_role` claim exists yet.
5. Sign in again and confirm only the pending-status screen is available.
6. Confirm a non-admin account cannot list or approve requests.
7. In the admin console, approve the request and confirm exactly one rider
   profile exists with `role: rider`.
8. Confirm `wallets/{uid}` exists with `userId: uid`, `role: rider`,
   `currency: NGN`, `withdrawalConcurrencyVersion: 2`, zero balances and
   totals, null active-withdrawal fields, and server timestamps.
9. Confirm Auth has `role: authenticated` and `app_role: rider` while unrelated
   custom claims remain intact.
10. Sign in with the approved email/password and confirm Rider Home and the
    Driver wallet load without a rebuild of the Flutter application.
11. Repeat approval and confirm the response is idempotent and the wallet is
    unchanged.
12. Exercise a claim-sync failure in staging. Confirm the request remains
    pending with Retry available, the profile and wallet remain provisioned,
    and the next attempt approves the request without resetting wallet values.
13. Seed an incompatible existing wallet in staging and confirm approval stays
    pending, the profile is not partially written, and Functions logs include
    `driver_account_approval_failed` with a sanitized code and reason.

## Operational behavior

- Pending requests cannot be edited, withdrawn, rejected, or converted to User
  accounts. The same email remains reserved; a User account needs another
  email.
- Approved request history is retained indefinitely.
- No approval email or push notification is sent. The applicant sees the
  result on the next sign-in.
- New workflow callables use Firebase Auth and the `is_admin` claim without App
  Check or recent-login step-up, per the chosen policy.
- Approval uses a two-minute lease. A crashed invocation becomes manually
  retryable after the lease expires; errors shown in Firestore are sanitized,
  while Cloud Functions logs contain operation/request IDs and error codes.
- Provisioning rechecks the pending request and lease operation ID inside its
  transaction. A stale or concurrent approval attempt cannot write the profile
  or wallet.
- A retry preserves an existing wallet only when its owner, role, currency,
  withdrawal schema, monetary fields, active-withdrawal marker, and timestamps
  are valid. It never resets balances, totals, or timestamps.
- There is no automatic repair or backfill for wallets belonging to previously
  approved Drivers. Handle those separately if a future migration is approved.
