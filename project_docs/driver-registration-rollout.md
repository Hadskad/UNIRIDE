# Immediate Driver registration rollout

Driver registration is server-authoritative and initiated by mobile. A successful call to `completeDriverRegistration` reserves the normalized identities, creates or validates the canonical NGN Driver wallet, writes the rider profile, synchronizes custom claims, and finalizes the operation as `active`.

Plate normalization trims leading and trailing whitespace only. Case, punctuation, and internal whitespace are significant. Phone numbers use E.164 normalization.

## Pre-deployment audit

Run with credentials for the target Firebase project:

```bash
cd functions
npm ci
npm test
npm run audit:driver-registration
```

The dry run must report:

- zero duplicate phone or plate identities;
- zero missing or incompatible Driver wallets;
- zero conflicting existing reservations;
- zero pending legacy approval requests; and
- no other blocking issues.

The report contains UIDs and issue codes but no raw phone or plate values. Resolve every issue, rerun the audit, archive the output with the release evidence, then apply once:

```bash
npm run migrate:driver-registration
```

The migration is idempotent. It preserves reservation and operation creation timestamps on retries and synchronizes missing rider claims.

## Deployment order

1. Deploy `firestore.rules` and `firestore.indexes.json`. The new server-only collections must reject every client read and write. The existing client permission to edit profile phone and plate remains unchanged.
2. Deploy Functions. The checked-in project-specific environment files set `DRIVER_SELF_REGISTRATION_ENABLED=true` for both staging and production:
   - `completeDriverRegistration`
   - `listDriverRegistrations`
   - `reconcileDriverIdentity`
   - `syncUserClaims`
   - the legacy `submitDriverAccountCreationRequest` update-required response
   - the legacy `approveDriverAccountCreationRequest` retired tombstone, which overwrites the previously deployed approval implementation
   - the legacy `listDriverAccountCreationRequests` retired tombstone
3. Run and apply the audit/migration in staging, then verify operation and reservation counts.
4. Deploy the read-only admin console and verify filtering, pagination, failure status, and the absence of approval actions.
5. Verify `DRIVER_SELF_REGISTRATION_ENABLED=true` in staging and release mobile `1.0.6+118` to internal testers.
6. Exercise registration, duplicate conflicts, callable retry, claim recovery, payment receipt, withdrawal setup, identity edits, and account deletion.
7. Repeat the audit and deployment sequence in production from the exact staging-approved commit.
8. Publish mobile `1.0.6+118`, then enable the production feature flag gradually.

After the supported admin rollback window, explicitly delete the retired `approveDriverAccountCreationRequest` callable from Firebase. Do not remove the tombstone export before it has first been deployed over the old approval implementation.

Older builds cannot create Driver accounts: both legacy Driver entry points return `DRIVER_APP_UPDATE_REQUIRED` with minimum version `1.0.6+118`. Existing signed-in users on older builds remain unaffected.

## Operational invariants

- The Firebase Auth UID is the registration idempotency key.
- Profile, wallet, operation, and both reservations are written in one Firestore transaction.
- Auth custom claims are a recoverable second phase because Firebase Auth cannot participate in a Firestore transaction.
- A retry validates and reuses the existing wallet; it never resets balances or wallet timestamps.
- Reservation IDs contain SHA-256 fingerprints, not raw phone or plate data.
- Account deletion releases owned reservations only after Auth deletion succeeds (or the Auth user is already absent), then marks the operation `deleted`.
- Direct profile phone/plate edits are reconciled by an after-update trigger. Available identities move reservations; invalid or conflicting changes are reverted. This deliberately preserves the requested client edit permission, but reconciliation is post-commit and therefore eventually consistent.

## Monitoring and alerts

Monitor structured events and the admin registration ledger for:

- `driver_registration_completed` volume and latency;
- `driver_registration_completion_failed` errors grouped by stage;
- `driver_identity_update_reverted` conflicts or invalid edits;
- operations stuck in `claims_pending` for more than five minutes;
- operations in `failed` grouped by failure code/stage; and
- unexpected differences between active operation, reservation, wallet, and rider-profile counts.

Do not log raw phone numbers, plate numbers, Auth tokens, or provider errors. The implementation records only UID, stage, sanitized code, idempotency, and wallet provisioning outcome.

## Rollback

Set `DRIVER_SELF_REGISTRATION_ENABLED=false` first. This immediately stops new self-registration without disabling existing Driver accounts. Keep the reconciliation trigger, reservations, operations, rules, and deletion cleanup deployed so existing identities remain consistent. Roll back the mobile release only after the feature flag is off. Do not re-enable web approval against the new flow.

Rollback does not delete registration data. Investigate and repair failed operations, then re-enable the flag after staging verification.
