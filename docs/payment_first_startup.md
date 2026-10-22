# Payment-first startup

## Required startup path

The signed-in app initializes only the services required to render and operate the wallet:

1. local storage and connectivity state;
2. Firebase and authenticated profile state;
3. wallet/payment service objects;
4. driver balance and unified activity coordination for a driver account;
5. deposit-return and pending payment/withdrawal recovery;
6. app-update checks and optional notification registration after the priority UI is available.

No map, location, pickup, matching, scheduling, external database, or ride recovery is part of cold start.

## Student behavior

The student shell contains Home, Scan to Pay, and Settings. Only a visible scan/payment surface owns payment priority. A QR scan, payment submission, or recovery must not wait for notification token registration or update checks.

The client displays a committed HTTP receipt immediately, then reconciles wallet balance and activity with authoritative server-backed data. A timeout never becomes a claimed failure or a second payment: recovery reuses the original payment intent ID.

## Driver behavior

On authenticated driver startup, one coordinator owns:

- the wallet balance listener;
- the unified wallet activity listener;
- independent cache/server freshness for both sources;
- the latest-transaction popup's local acknowledgement state.

Cached data may render promptly, but the UI must preserve freshness state until each source receives a server-confirmed snapshot. The QR profile is loaded from its user-scoped local cache immediately and refreshed separately. Full deposits/withdrawals pagination is outside the confirmation-critical path.

## Optional work

FCM registration is wallet-neutral and optional. It may reuse existing OS notification permission, but startup does not display a legacy permission prompt and payments do not depend on permission or token registration. Update prompts and other optional work must not cover an active payment UI.

## Lifecycle safety

- User/session generations discard late async results after sign-out or account switch.
- Listener refresh cancels the superseded subscription without cancelling a newly installed subscription.
- Pending payment and withdrawal recovery permits one in-flight request and retries transient failures with bounded backoff after connectivity return, app resume, or a fresh authoritative snapshot.
- Services are disposed on account/session teardown so listeners and cached identity state cannot cross users.

## Release validation

Use physical low-end Android devices and supported iPhones connected to staging. Compare at least 20 force-stopped cold launches per device/network condition. Record median and p95 time to:

- first wallet frame;
- cached driver balance/activity;
- server-confirmed balance/activity;
- scanner readiness;
- committed payment receipt;
- driver-side payment confirmation.

Test fresh install, warm cache, weak network, offline-to-online, denied notification permission, scan cancellation, native scanner module installation, payment timeout/relaunch recovery, rapid sign-out/sign-in, and background/resume. Automated tests protect contracts; they do not prove physical-device latency or live provider behavior.
