# DigiCamp Wallet

DigiCamp Wallet is a Flutter wallet and QR scan-to-pay application backed by Firebase and a Node.js API. Students can fund a wallet and pay an approved driver by scanning a QR code. Drivers can receive payments, inspect their balance and unified activity feed, manage a payout account, and request withdrawals.

This repository intentionally contains no ride booking, matching, maps, location tracking, scheduling, Supabase, campaign worker, or student web application.

## Runtime components

- `lib/`: Flutter app for students and drivers.
- `server/`: Firestore-backed wallet API and wallet reconciliation worker (Node.js 22).
- `functions/`: Firebase Functions for account claims, profiles, immediate Driver registration, uniqueness reservations, and wallet provisioning (Node.js 22).
- `payout-gateway/`: isolated withdrawal-provider gateway and durable dispatch journal (Node.js 24+).
- `money-movement-admin/`: retained wallet operations tooling.
- `firestore.rules` and `firestore.indexes.json`: client authorization and query/index configuration.
- `render.staging.yaml` and `render.production.yaml`: API and wallet-worker deployment blueprints.

The immutable financial records and wallet balances in Firestore remain authoritative. The per-user wallet activity collection is a derived read model for fast UI loading and is repaired by the worker when necessary.

## Environments

Firebase aliases are defined in `.firebaserc`:

- `staging` → `uniride-staging`
- `production` → `uniride-142c3`

Non-release Flutter builds require an explicit environment. Release builds default to production, but production release commands should still pass the environment explicitly for clarity.

```powershell
flutter run --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://uniride-api-staging.onrender.com
```

Never point a staging mobile build at production Firebase, API, Flutterwave, or payout-gateway resources.

## Local verification

Install dependencies in each component, then run:

```powershell
flutter pub get
flutter analyze
flutter test

Set-Location server
npm ci
npm run check:wallet-only
npm audit --omit=dev --audit-level=high
npm test

Set-Location ../functions
npm ci
npm test

Set-Location ../payout-gateway
npm ci
npm test
```

The Firestore rules test additionally needs the Firebase emulator tooling:

```powershell
Set-Location server
npm run test:wallet-activity-rules
```

Build the staging Android artifact with:

```powershell
flutter build apk --debug --flavor staging --dart-define=APP_ENV=staging --dart-define=UNIRIDE_API_BASE_URL=https://<staging-api>
```

iOS builds require macOS and are verified by CI with a no-codesign staging build.

## Financial safety boundaries

- Clients never write balances, ledger entries, payment results, withdrawal state, worker runtime state, or account-deletion state directly.
- The API authenticates Firebase ID tokens and performs financial changes in Firestore transactions.
- Payment and withdrawal requests are idempotent and support recovery after an uncertain network response.
- A QR payment uses stable account IDs; payer/payee names stored in the receipt are presentation snapshots.
- Account deletion is rejected while funds, an active withdrawal, or a deposit that can still settle remains; it fences wallet mutations, disables the QR profile, removes reusable credentials, and preserves immutable audit records.
- FCM registration is optional and outside the payment-critical startup path. Tokens are stored only in a server-managed subcollection.

## Deployment

The required testing-to-production sequence, environment checks, rollback rules, and promotion evidence are defined in [`To-Dos/repo-cleanup.md`](To-Dos/repo-cleanup.md). Operational wallet details are in `docs/` and `lib/features/wallet/docs/`.

Production is promoted only from a commit already verified in staging. Do not rebuild from a different commit between staging approval and production deployment.
