# Payment-first startup

## Initialization boundaries

The student home remains the wallet. Firebase, local preferences, account
hydration and existing payment authorization checks remain on the required path.
Service objects can be constructed there, but construction does not start ride
database loading, pickup synchronization or ride configuration downloads.

After the first signed-in home frame:

1. Start connectivity monitoring and pending-payment recovery independently.
   Restore the small saved ride-session record. A recovered active ride starts
   realtime/fallback recovery immediately; this is deliberately not optional.
   Notification listeners and launch-intent capture attach independently of
   token acquisition, starting after the root's first frame.
2. After 500 ms without interaction, prepare local ride dependencies one step
   at a time: cached configuration, Hive, pickups, request database and session.
3. At least two seconds after home, and only while idle, admit optional network
   tasks serially: notification registration, ride data refresh and update checks.
   Ride refresh checks idle/session state between each operation.

These are admission thresholds, not promises that initialization will finish
within 500 ms or two seconds. "Idle" means foreground, no active pointers, no
payment activity, and 500 ms since the last interaction.

## Foreground demand and safety

- Opening Ride or submitting a request joins the same local-readiness future
  and promotes a paused warmup immediately. It never waits for the optional
  queue, FCM registration, pickup uploads or Supabase authentication.
- Pickup selection observes live local data, including an already-open sheet.
  Pending initialization shows progress; local failures can be retried.
- The visible Pay tab, Pay Driver route and root payment recovery hold counted
  payment-activity leases. Native scanner/background transitions do not release
  these leases. An offscreen mounted Pay tab does not hold a lease.
- Payment activity prevents admission of new optional work. Work already in
  flight finishes normally; a payment request is never cancelled by this scheduler.
- Ride notification navigation waits behind payment. Notification listeners do
  not wait for the optional token-registration task. Existing native Firebase
  Messaging auto-initialization is unchanged.
- Student notification education moves to Ride engagement. Update prompts wait
  for idle home, with no payment, covering route or keyboard.
- Session generations discard queued work and stale continuations on account
  changes. Successful local steps are reused; failed steps can be retried.
- Driver home behavior and urgent active-ride restoration retain priority.

No backend transaction, debit/credit/ledger code, payment request identifiers,
PIN authorization, quote validation or persisted storage schema is changed.
Network access remains necessary to authorize and confirm a payment.

## Terminal tracing

Run the app with the normal staging environment configuration and device ID:

```powershell
flutter run --profile --flavor staging -d <device-id> --dart-define-from-file=<staging-config.json>
```

Look for `[Startup]` messages in that terminal. New events include
`home interactive`, `ride local preparation start/complete`,
`notification registration start/complete`, `ride data refresh start/complete`,
`optional update check start/complete`, `FCM listeners ready`,
`Pay scanner requested` and `Google scanner module ready`.
Failures also emit a stage label without payment credentials.

Dart elapsed timestamps are monotonic and relative to the first Dart trace,
not the operating-system process launch. Native timestamps have their own
origin. `Google scanner module ready` is not a camera-first-frame measurement.

## Release validation

Use physical low-end Android devices and supported iPhones with the real
staging services. Compare at least 20 cold launches per device/network scenario
against the previous version, using the same account and cached data. Force-stop
between launches; do not clear data except in explicit fresh-install cases.
Record median and p95 time to wallet frame, scanner readiness and confirmed
payment. Profile/release results, not debug timings, determine performance.

Exercise immediate Scan and immediate Ride; offline-to-online transitions;
denied notification permission; native scanner cancellation and module install;
payment timeout/relaunch recovery; saved active rides; notification cold launch
and taps during payment; rapid sign-out/sign-in; background/resume during warmup;
and local initialization failures followed by retry. Verify no duplicate ride
submissions, lost notification intent, new optional work during payment, or
changes to backend payment outcomes.

Automated tests cover scheduling, payment leases, promotion/retry, notification
listener/token separation, disposal, pickup local-only initialization and update
prompt deferral, alongside the existing payment and ride recovery tests.
Physical-device latency, live payment/notification delivery and iOS packaging
still require release validation; automated tests do not establish those claims.

### Local verification (2026-09-14)

- 117 targeted startup, payment, wallet and ride-recovery tests passed.
- Android staging debug ARM64 APK packaging passed. On this 8 GB development
  machine, the build used process-local Gradle heap/worker limits rather than
  changing `android/gradle.properties`.
- Analysis reported no errors; pre-existing warnings remain outside the startup
  changes (including an unused payment-screen helper).
- A separate broader run found two existing failures in
  `test/ui/ride_request_wallet_gate_test.dart`. Its threshold/copy expectations
  differ from the unchanged `lib/ui/ride_request_wallet_gate.dart` implementation.
  Neither file was changed for this startup work.
- No Android/iOS device was connected. No measured startup-speed improvement or
  live-service end-to-end result is claimed.
