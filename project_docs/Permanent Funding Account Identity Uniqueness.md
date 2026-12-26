# Permanent Funding Identity Uniqueness

:codex-annotation{index="1" id="cc059e29-b332-475f-8c22-7aa487ce15c8"}

## Summary

Implement production-grade duplicate prevention so one BVN or NIN can be attached to only one DigiCamp UID at a time. Generate a keyed, non-reversible fingerprint, reserve it transactionally with account provisioning, retain it through retries/replacements, and release it after safe account deletion.

This phase deliberately does not verify identity ownership, match names, or correlate a person’s BVN with their NIN. Uniqueness is enforced separately within the BVN and NIN namespaces.

Selected decisions:

- Keep both BVN and NIN, with per-type uniqueness only.
- Store the HMAC key as a protected Render secret.
- Keep the existing revocation-checked Firebase token requirement; do not add reauthentication.
- Release the identity immediately after the existing deletion process confirms deactivation and reconciles deposits; add no extra quarantine.
- No migration is required because no real permanent accounts exist.
- Release to production after staging validation; do not wait for the later identity-verification phase.

## Implementation Changes

### Fingerprinting and configuration

- Add a server-only identity fingerprint module using HMAC-SHA-256.
- Normalize identifiers as trimmed 11-digit strings, preserving leading zeroes; never parse them as numbers.
- Calculate the lowercase hexadecimal document ID from:

```text
HMAC-SHA256(
  configuredKey,
  "digicamp:pfa-identity:v1|<RELEASE_ENV>|<bvn-or-nin>|<identity-number>"
)
```

- Configure `PFA_IDENTITY_HMAC_KEYRING_JSON` as a protected Render secret on both API and worker services. It contains a current key version and one or more base64-encoded keys of at least 32 random bytes.
- New claims use the current key. Each activation computes fingerprints under every configured key version so legacy claims remain detectable after rotation.
- Never log the raw identifier, fingerprint, key, or keyring.
- Add `identityClaimsReady` to permanent-funding configuration and deep health. Activation fails with `503 PFA_IDENTITY_SECURITY_UNAVAILABLE` unless the keyring and `RELEASE_ENV` are valid.
- Change the activation feature-flag fallback to disabled; production enablement must always be explicit.
- Rotation procedure: add a new current key while retaining old versions; migrate an old claim transactionally when its owner next resubmits the identifier. Do not remove an old key while claims reference it.

### Firestore identity registry

Add the server-only collection:

```text
permanent_funding_identity_claims/{hmacFingerprint}
```

Each live document contains only:

```json
{
  "schemaVersion": 1,
  "keyVersion": "v1",
  "namespace": "production",
  "identityType": "bvn",
  "uid": "firebase-uid",
  "state": "reserved",
  "accountVersion": 1,
  "accountReference": "PFA-...",
  "clientRequestId": "pfa_...",
  "createdAt": "server timestamp",
  "updatedAt": "server timestamp",
  "activatedAt": null
}
```

- Supported states are `reserved` and `active`; released claims are deleted.
- Add `identityClaimId` and `identityClaimKeyVersion` to the server-only permanent-funding account document.
- Never return these fields through public serializers or APIs.
- Deny all client reads and writes to the claim collection in Firestore rules.
- Add any index needed to inspect stale `reserved` claims by `state` and `updatedAt`; automatic cleanup is prohibited.

### Atomic provisioning lifecycle

Extend the existing activation reservation transaction to read the account, wallet, provider reference, and all candidate identity-claim documents before writing anything.

Apply these rules:

- New UID + unused identifier: create the account reservation, provider reference, and `reserved` identity claim atomically.
- Same UID + same pending claim: return the existing pending operation idempotently.
- Same UID + active account: return the existing public account without modifying the claim.
- Same UID + different identifier while pending, active, suspended, or awaiting replacement: reject without changing either binding.
- Different UID + existing claim: reject without revealing who owns it.
- Terminal `ACTION_REQUIRED` with no possible provider account: delete the reserved claim and clear the account’s claim fields so the user may retry.
- Provider timeout or ambiguous response: retain the reserved claim while existing reconciliation determines the outcome.
- Successful provisioning: in the existing `markActive` transaction, verify the claim’s UID, account version, and reference, then mark the account and claim active together.
- Admin suspension: retain the active claim.
- Admin replacement: retain the claim and require the same identifier when creating the replacement account; update it to the new account version.
- Account deletion: retain the claim through provider deactivation and deposit reconciliation. In the final PII-purge transaction, verify the expected binding, delete the claim, and remove claim fields from the account.
- Any deletion failure before final purge leaves the claim intact.

Add a non-mutating integrity audit that reports, without identifiers or fingerprints:

- account with missing claim;
- claim with missing account;
- UID, version, reference, or state mismatch;
- reserved claim older than the provisioning reconciliation window.

It must alert for manual investigation and never automatically release an ambiguous claim.

### API, mobile, and privacy behaviour

Keep the activation request schema unchanged:

```json
{
  "identityType": "bvn",
  "identityNumber": "12345678901"
}
```

Add stable responses:

- `409 PFA_NIN_ALREADY_LINKED`: the submitted NIN claim belongs to another UID.
- `409 PFA_BVN_ALREADY_LINKED`: the submitted BVN claim belongs to another UID.
- `409 PFA_IDENTITY_MISMATCH`: the current UID's funding account is already linked to different identification details.
- `409 PFA_IDENTITY_UNAVAILABLE`: the stored claim relationship is internally inconsistent and requires support.
- `503 PFA_IDENTITY_SECURITY_UNAVAILABLE`: fingerprint configuration is absent or invalid.

Use one generic user message:

> This NIN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.

Use the equivalent BVN wording when BVN was submitted. These authenticated, rate-limited responses disclose only that the exact submitted credential is already linked. They must never include the other account's name, email, phone, UID, partial credential, or any other identifying detail. Repeated conflicts are security-monitoring signals.

Do not disclose whether the identifier belongs to another DigiCamp user.

The mobile flow only needs to map the new codes to the generic message; it must not cache the identifier or fingerprint.

Increment the consent/privacy version and disclose that DigiCamp temporarily processes the supplied identifier, sends it to Flutterwave, and retains a keyed pseudonymous fingerprint while the permanent funding relationship exists. The raw number remains excluded from Firestore, logs, analytics, crash reporting, and local storage. This follows the NDPA’s minimisation, transparency, retention, and security requirements. [Nigeria Data Protection Act](https://ndpc.gov.ng/wp-content/uploads/2024/03/Nigeria_Data_Protection_Act_2023.pdf)

Update the production runbook with secret generation, rotation, deletion release, conflict support, audit, rollback, and incident procedures.

## Test Plan

- Unit-test deterministic HMAC output, domain separation by environment and identity type, preservation of leading zeroes, malformed input rejection, keyring validation, and absence of raw values from errors.
- Firestore emulator-test two concurrent UIDs claiming the same identifier; exactly one transaction must succeed.
- Verify same-UID retries are idempotent and a different identifier cannot replace a live binding.
- Document the accepted boundary by proving identical digits under `bvn` and `nin` produce different claims.
- Verify ambiguous provider timeouts retain claims and reconciliation activates the original claim without duplication.
- Verify conclusive rejection and exhausted account-not-found reconciliation release reserved claims.
- Verify suspension and replacement retain the binding, while successful deletion releases it only after all existing deletion prerequisites pass.
- Verify failed deactivation, unresolved deposits, and failed PII purge never release the claim.
- Verify old and current key versions both detect duplicates and replacement can migrate a legacy claim.
- Verify Firestore clients cannot read or write claim documents.
- Verify API responses, structured logs, stored errors, analytics, crash reporting, and local storage contain no raw identifier or fingerprint.
- Run the complete server suite, Firestore emulator suites, Flutter analysis/tests, and the identity-claim integrity audit; resolve the existing permanent-funding configuration test inconsistency so the full suite is green.

## Rollout and Operations

1. Generate separate staging and production keyrings using a cryptographically secure generator; never reuse keys across environments.
2. Deploy Firestore rules/indexes, API, worker, mobile handling, monitoring, and documentation with activation disabled.
3. Configure the staging keyring and verify deep health reports identity claims ready.
4. Enable staging activation and exercise concurrency, retries, provider timeouts, replacement, deletion/reuse, key rotation, and log/storage scans.
5. Run the integrity audit and all automated suites; require zero orphaned or mismatched claims.
6. Deploy production with activation initially disabled, configure the distinct production keyring, confirm deep health and the empty claim registry, then explicitly enable activation.
7. Alert on claim conflicts, invalid keyring configuration, stale reserved claims, claim/account integrity mismatches, and abnormal activation volume.
8. Roll back by disabling new activation while leaving the worker, reconciliation, existing claims, deposits, and account reads operational.

## Assumptions and Accepted Boundaries

- Uniqueness means one DigiCamp UID per exact identifier within its declared type.
- The same person may still use BVN on one UID and NIN on another; this phase intentionally does not correlate them.
- A unique identifier is not proof of ownership. Users who know another person’s identifier can still claim it first; authoritative name/ownership verification remains a separate future phase.
- User-provided names remain unverified in this phase.
- Current Firebase token authentication remains unchanged by explicit decision.
- Claim release has no additional quarantine, but it occurs only after the existing provider-deactivation and deposit-reconciliation safety steps complete.
- Production rollout may proceed after staging validation by explicit product decision, with the residual identity risks documented and accepted.





Run npm run audit:pfa-identity-claims and complete the documented staging gates.
Then enable PERMANENT_FUNDING_ACTIVATION_ENABLED.
