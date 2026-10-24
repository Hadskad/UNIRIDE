# Production Plan: Immediate Mobile Driver Registration

## Summary

Replace manual web approval with a mobile-initiated, server-authoritative registration flow. Mobile will never write roles, wallets, uniqueness records, or financial permissions directly.

A successful registration will:

1. Reserve the driver’s unique phone and plate.
2. Atomically create the driver profile and wallet.
3. Assign the `rider` custom claim from Firebase Admin.
4. Refresh the mobile ID token.
5. Route directly to Rider Home.

The existing QR flow remains lazy, but the new driver can immediately generate an active payment QR, receive payments, add a verified bank account, and request withdrawals subject to existing balance, bank-verification, PIN, and withdrawal-policy checks.

## Backend and Data Changes

### Canonical registration callable

Add `completeDriverRegistration`, accepting:

```text
{name, phone, plateNumber}
```

Return:

```text
{
  ok: true,
  status: "active",
  appRole: "rider",
  claimsUpdated: true,
  idempotent: boolean
}
```

The callable must:

- Derive UID and authentication identity exclusively from `request.auth`.
- Reject unauthenticated, disabled, deleted, or conflicting-role accounts.
- Apply server-side length and shape validation consistent with Firestore rules.
- Normalize phone to E.164.
- Normalize plate by trimming only. Case, separators, and internal spacing remain significant.
- Never accept role, UID, wallet values, activation state, or claims from mobile.

### Unique driver identities

Create server-only `driver_identity_reservations` documents keyed by a SHA-256 fingerprint:

- `phone:<sha256(E.164 phone)>`
- `plate:<sha256(trimmed plate)>`

Each reservation records its type, owner UID, active state, and server timestamps. Raw phone and plate values remain in the user profile, not in reservation document IDs.

Within one Firestore transaction, read before writing:

- Registration operation.
- User profile.
- Wallet.
- Phone reservation.
- Plate reservation.

Then atomically:

- Reject reservations owned by another nondeleted driver.
- Create both reservations for the authenticated UID.
- Create/update `users/{uid}` with `role: rider`.
- Create the canonical zero-balance NGN wallet if absent.
- Validate and preserve any compatible existing wallet.
- Write claims-sync state and registration operation state.

If both identifiers conflict, return `already-exists` with sanitized details:

```text
{
  code: "DRIVER_IDENTITY_CONFLICT",
  fields: ["phone", "plateNumber"]
}
```

Do not reveal the conflicting account or its data.

### Registration operation state

Add server-only `driver_registration_operations/{uid}` with:

- `uid`
- `status`: `claims_pending | active | failed | deleted`
- `source`: `mobile_self_service | legacy_admin_approval`
- `attemptCount`
- `createdAt`, `updatedAt`, `completedAt`
- Sanitized `lastFailureCode` and `lastFailureStage`
- Phone and plate reservation document IDs

The UID is the idempotency key. Repeating the same completed registration returns success without rewriting the wallet, timestamps, or claims. A retry with different phone or plate after provisioning begins is rejected.

### Claims and recovery

After the Firestore transaction:

- Read the current Firebase Auth user.
- Preserve unrelated custom claims.
- Set `role: authenticated` and `app_role: rider`.
- Revalidate the profile, wallet, and reservations.
- Mark the operation and `claimsSync` as active/synchronized.

If claim assignment fails:

- Preserve the already-created profile, wallet, and reservations.
- Mark the operation as retryable failure with sanitized diagnostics.
- Allow the same callable or `syncUserClaims` to resume and finalize it.
- Return success only after operation finalization completes.

This explicitly handles the non-atomic boundary between Firestore and Firebase Auth.

### Identity immutability and deletion

Keep the existing Firestore permission for an active driver to edit `phone` and `plateNumber`. A server-side update trigger transactionally moves reservations for a valid available identity and reverts invalid or conflicting identity edits. Because Firestore triggers run after a committed client write, this is eventual reconciliation rather than a pre-commit lock; registration itself remains strictly transactional.

Extend account deletion to:

1. Capture the driver’s reservation IDs when deletion begins.
2. Keep reservations active throughout deletion processing.
3. Disable payment receipt and delete Firebase Auth as currently implemented.
4. Delete reservations transactionally only when they are still owned by that UID.
5. Mark the registration operation `deleted`.
6. Anonymize the profile and finish deletion.

Reservations therefore become reusable only after completed account deletion.

## Mobile and Compatibility Changes

### New mobile flow

Release version `1.0.6+118`:

- Replace driver request submission with `completeDriverRegistration`.
- Keep the driver signed in.
- Show a non-optimistic “Creating your Driver account…” state.
- On success, force-refresh the Firebase ID token, verify the rider claim, hydrate `AppController`, and enter Rider Home.
- On timeout or retryable failure, show Retry and Sign out. Retrying invokes the same idempotent callable.
- Map phone and plate conflicts to their respective form fields.
- Allow correction after a pre-provisioning conflict; the already-created Firebase Auth credential remains valid.
- Remove the administrator-waiting dialog, request status screen, request fetch/watch models, and request gate from the new build.
- Preserve the existing claim-ready gate as recovery for a profile committed before a claim failure.

### Older builds

Only legacy driver signup is blocked; existing app functionality remains available.

- `submitDriverAccountCreationRequest` returns a clear `DRIVER_APP_UPDATE_REQUIRED` failure and creates no pending request.
- `completeUserProfile` continues supporting students but returns the same update-required failure for rider input.
- Configure the existing Remote Config update notice for build 118 before cutover.
- Do not trust a client-supplied build number. The new app uses the new callable; legacy callable usage itself identifies an obsolete signup flow.

### Admin console

Replace Account Creation Requests with a read-only Driver Registrations view:

- Show active, finishing, failed, deleted, and migrated legacy registrations.
- Retain filters, pagination, refresh, timestamps, and sanitized failure status.
- Load current display data from user profiles rather than storing additional PII in operation documents.
- Remove Approve, Retry approval, confirmation dialogs, and the approval API client.
- Keep technical recovery user-driven through the mobile retry flow; the admin UI performs no provisioning mutation.
- Stop exporting `approveDriverAccountCreationRequest` after the read-only console is deployed.

## Migration and Rollout

1. Deploy Firestore rules that deny all direct access to reservations and registration operations without locking active driver phone/plate changes.
2. Run a read-only audit across existing nondeleted rider profiles:

   - Confirm there are no pending approval requests.
   - Detect duplicate normalized E.164 phones.
   - Detect duplicate trimmed, case-sensitive plates.
   - Validate wallets and existing rider claims.
   - Abort rollout if any collision or incompatible wallet exists.

3. Run an idempotent migration script with dry-run as the default and explicit `--apply`:

   - Create identity reservations for existing drivers.
   - Convert historical approved requests into `active` registration-operation records with `source: legacy_admin_approval`.
   - Preserve the old request collection as a read-only archive.
   - Verify source, operation, and reservation counts after migration.

4. Deploy the new callable and read-only listing callable to staging with self-registration disabled by a server-controlled feature flag.
5. Complete staging tests, enable the feature, and publish mobile build 118.
6. After the store release is confirmed available, deploy the legacy update-required behavior and the read-only admin console.
7. Repeat the audited sequence in production.
8. Monitor registration completion, conflicts, claim failures, and stuck `claims_pending` operations before removing the old approval export.
9. Rollback disables only new self-registration through the server flag; active drivers and existing wallets remain untouched.

## Test and Acceptance Plan

- Unit-test validation, exact plate normalization, E.164 phone normalization, and field-specific conflict responses.
- Test simultaneous accounts attempting the same phone, plate, or both; exactly one transaction may succeed.
- Test concurrent duplicate taps from one UID and retries after a lost response.
- Test conflicting student roles, deleted users, incompatible wallets, and deletion-in-progress wallets.
- Test that existing valid wallets retain balances, totals, timestamps, and withdrawal state.
- Test custom-claim preservation, claim failure recovery, operation finalization, and forced token refresh.
- Test that active registration retries cannot change phone or plate.
- Test Firestore rules preventing direct reservation, operation, role, and wallet mutations; test the server trigger moving or reverting phone/plate reservations.
- Test account deletion retains reservations while processing and releases only the deleting UID’s reservations after Auth deletion.
- Test legacy driver callables return update-required while student profile completion remains unchanged.
- Test mobile success, validation conflicts, network timeout, app restart during claims sync, retry, and direct navigation to Rider Home.
- Test admin filtering and pagination and verify no approval action remains.
- Run full Functions, Firestore emulator, Flutter auth/shell, server account-deletion, server wallet, admin lint, and admin production-build suites.
- In staging, register two competing drivers concurrently, generate the winning driver’s QR, receive a payment, add a verified bank account, and exercise withdrawal eligibility.

## Explicit Assumptions

- Uniqueness applies only among nondeleted driver accounts; student phone numbers do not participate.
- Phone uniqueness uses canonical E.164.
- Plate uniqueness uses trim only; case, punctuation, and internal spacing remain significant.
- Driver phone and plate remain client-editable, with reservation changes reconciled server-side and conflicts reverted.
- No verified email, phone ownership, App Check enforcement, or additional anti-abuse system is included in this release by product decision.
- Consequently, identifier squatting and fraudulent self-registration remain accepted risks until the future verification phase.
- Immediate financial access means the existing financial prerequisites still apply; it does not bypass bank verification, wallet PIN, available balance, withdrawal limits, or account-deletion fences.
- Existing unrelated working-tree changes must be preserved.
