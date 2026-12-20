# Email signup fallback rollout

Email/password is the default for new User and Driver accounts. Phone signup, phone/password sign-in, and phone recovery remain enabled. The Firebase Email/Password and Phone providers and the alias HMAC secrets must remain configured.

## Before release

1. Deploy Firestore rules, Functions, and the wallet API from the same revision. `completeEmailDriverRegistration` is a new callable. Keep `EMAIL_SIGNUP_OPENED_AT` unset until the backend is deployed and the phone reservation audit is clean. An unset value prevents new email accounts from being provisioned; it does not block existing accounts.
2. Run `npm run audit:account-phone-reservations -- --project=<exact-project-id>` in `functions/` for staging and production using the correct `ACCOUNT_PHONE_RESERVATION_HMAC_KEY`. Resolve all conflicts and active orphan reservations manually. Apply the audited backfill with `--apply --confirm=<exact-project-id>` only after reviewing the audit output, then rerun the dry-run audit. The backfill rechecks each profile before reserving its phone; a changed profile stops the run and requires a fresh audit.
3. Confirm Firebase Email/Password and Phone providers are enabled, verification and password reset email templates have the production app name and support link, and email enumeration protection and Auth abuse limits are configured. Test delivery to real inboxes and spam folders.
4. Test the release client against staging on Android and iOS. Verify email User/Driver activation, wallet and Driver payment profile creation, email reset, interrupted verification, phone-account login and recovery, and conflicting contact phone or plate. Use Firebase test phone numbers for the phone path.

## Open signup

Choose a future UTC opening timestamp with enough time to redeploy and verify every Function revision (for example `2026-12-20T14:00:00Z`). Set `EMAIL_SIGNUP_OPENED_AT` in the corresponding Functions environment file and redeploy Functions **before** that timestamp. Verify `emailSignupStatus` reports closed before the opening time and open afterward, then distribute the client. Do not backdate the timestamp: accounts created before it remain subject to the legacy User cutover. The value must be the same for every function revision in that environment. The client checks `emailSignupStatus` before creating a Firebase account; the completion endpoints independently enforce admission. Existing email and phone accounts continue to sign in when the opening timestamp is unset; do not change it after opening.

Release the client after the Functions deployment succeeds. Monitor verification completion, rejected admission reasons, claims retries, Driver registration failures, wallet provisioning, and contact phone reservation conflicts. Keep the phone signup flags enabled. A future decision to end email signup needs a separate design and rollout.

## Contact phone disputes

The contact number of an email-created account is unverified and reserved exclusively. Support must establish account ownership, examine any competing phone or email account, and record a case ID before correction. Never move a verified phone-created account's identity with this procedure.

The support script is dry-run by default:

```text
cd functions
npm run support:move-email-contact-phone -- --project=<exact-project-id> --uid=<email-account-uid> --new-phone=<Nigerian-number> --case-id=<support-case-id>
```

After reviewing the dry run, supply `--apply --confirm=<exact-project-id>` with the same arguments. Provide the environment's reservation HMAC key through the operator's secure environment; never put it on the command line or in the case notes. The script validates ownership and the account deletion fence, then moves the global reservation, Driver phone reservation and registration pointer where applicable, and the profile phone in one Firestore transaction. It stores only reservation IDs in its audit document. Re-run the reservation audit afterward.
