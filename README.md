# UniRide Admin Console

The console provides authenticated operations views for Flutterwave deposits
and student-to-driver wallet payments.

## Configuration

Copy `.env.example` to `.env.local` and fill in the Firebase web application
configuration plus the UniRide API base URL. Use the deployed API URL for a
deployed console and a local API URL during local development.

These values are public client configuration. Never place Firebase Admin
credentials, service-account JSON, Flutterwave secrets, or database service
keys in a `NEXT_PUBLIC_` variable or in this repository.

The Firebase user signing in must:

- use Firebase email/password authentication;
- have an Auth custom claim of `is_admin: true`.

A Firestore `users/{uid}.is_admin` field is not sufficient. After changing the
custom claim, sign out and sign back in so Firebase issues a fresh ID token.
The API independently verifies that token and claim on every admin request.
The Account Creation Requests view uses Firebase callable Functions directly;
the callable independently requires the same `is_admin: true` claim.

## Run locally

Start the API and worker in separate terminals:

```powershell
cd ..\uniride\server
npm start
```

```powershell
cd ..\uniride\server
npm run worker
```

Then start the console on a different port:

```powershell
npm run dev -- --port 3001
```

Open `http://localhost:3001`.

## Deposit Operations

The backend derives these states from local deposit data and the most recent
safe Flutterwave verification snapshot:

- user did not complete payment;
- provider transaction still pending;
- provider confirmed but wallet not credited;
- unsafe to auto-credit because details need review;
- healthy, credited deposit.

Stale client balance detection is intentionally not instrumented yet and is
shown as `Not tracked`.

`Reverify` uses the existing idempotent deposit confirmation path. It cannot
bypass amount, currency, or reference validation and does not expose a manual
credit action.

## Payment Operations

The backend records each payment request before PIN authorization and links a
successful request to the wallet transaction, student debit ledger, driver
credit ledger, and idempotency record. The console derives these states:

- payment not completed;
- outcome unknown;
- student debit / driver credit mismatch;
- transaction or audit mismatch;
- possible duplicate;
- healthy, completed payment.

`Reconcile` re-reads these server-side records and records an admin audit. It
does not change either wallet balance. A worker also closes stale attempts when
the idempotency record proves whether a transfer committed.

Operation lists use server-side cursor pagination with 50 records per page.
Metric cards use Firestore aggregate counts over materialized resolution
buckets, so their totals are not limited to the currently visible page.

## Verification

```powershell
npm run lint
npm run build
```

Focused API verification from `uniride/server`:

```powershell
node --test test/wallet-store.test.js test/wallet-controller.test.js test/wallet-payment-reconciler.test.js test/server-wiring.test.js
```

## Deployment

1. Deploy `uniride/firestore.rules` and `uniride/firestore.indexes.json`.
2. Wait for the new Firestore indexes to report `Enabled`.
3. From `uniride/server`, inspect the idempotent operations backfill:

   ```powershell
   npm run backfill:wallet-operations
   ```

4. Apply it after reviewing the dry-run counts:

   ```powershell
   npm run backfill:wallet-operations -- --apply
   ```

5. Deploy or restart the UniRide API so the paginated endpoints are available.
6. Deploy or restart the UniRide worker so stale payment attempts reconcile.
7. Deploy the admin console with `NEXT_PUBLIC_UNIRIDE_API_BASE_URL` set to that
   API origin.

Firestore may take several minutes to finish building the composite indexes.
Until they are ready, payment-list requests can return an index-required error.

## Driver efficiency deployment

The Drivers screen cohorts all metrics by the time each ride was accepted.
Driver cancellations mean an assigned driver explicitly returned an accepted
ride to matching; student, admin, missed, and system outcomes are excluded.

Deploy in this order:

1. Apply the Supabase migrations. The driver-assignment trigger must exist
   before the updated API receives new ride transitions.
2. Deploy or restart the UniRide API.
3. From `uniride/server`, inspect the historical backfill:

   ```powershell
   npm run backfill:driver-efficiency
   ```

4. After reviewing the dry-run counts, apply it:

   ```powershell
   npm run backfill:driver-efficiency -- --apply
   ```

   Set `SUPABASE_DB_URL`, `DATABASE_URL`, or `POSTGRES_URL` to the target
   PostgreSQL connection string before running the command.

5. Deploy the admin console.

The backfill never changes ride state. Historical cancellations are included
only when a retained `ride.requeued` event proves them. The Drivers screen
displays the timestamp from which cancellation tracking is complete.

## Driver account approvals

The Drivers dropdown includes **Account Creation Requests**. Pending Keke
Driver identities have a Firebase Auth credential but no rider profile or role
claim. Approve confirms the stored applicant details, then invokes the same
server-side profile and claim-writing operation used by account completion.

Deploy the Firestore rules/index and Firebase Functions before this console.
The callable Functions and console must use the same Firebase project. The full
cutover and staging checklist lives in
`uniride/project_docs/driver-account-approval-rollout.md`.







                        Setting admin role 

 cd C:\Users\HP\flutter_projects\uniride-parent-folder\uniride\functions


$env:GOOGLE_APPLICATION_CREDENTIALS="C:\Users\HP\Downloads\uniride-prod-firebase.json"

node

Inside the Node prompt, run each line:



const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

initializeApp({ credential: applicationDefault() });

const auth = getAuth();
const user = await auth.getUserByEmail("ismailabdulrahman555@gmail.com");

await auth.setCustomUserClaims(user.uid, {
  ...(user.customClaims ?? {}),
  is_admin: true,
});

(await auth.getUser(user.uid)).customClaims;








The final output should include:
{
  role: "authenticated",
  app_role: "student",
  is_admin: true
}
