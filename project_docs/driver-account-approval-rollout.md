# Driver account approval rollout

Keke Driver onboarding is approval-gated. Firebase Authentication still owns
the applicant's email/password credential, but a new identity receives no
`users/{uid}` rider profile and no `app_role: rider` claim until an administrator
approves its immutable request.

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
   profile exists with `role: rider`, `role: authenticated`, and
   `app_role: rider` while unrelated custom claims remain intact.
8. Sign in with the approved email/password and confirm Rider Home loads.
9. Repeat approval and confirm the response is idempotent.
10. Exercise a failed approval in staging and confirm the row exposes Retry
    approval and converges on the next attempt.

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
