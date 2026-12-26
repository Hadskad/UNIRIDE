DigiCamp pilot audit
Go/no-go today: no-go for real money. The wallet implementation has strong local evidence, but the current source is not a certified release candidate. The wallet tree has 26 modified files, the admin tree also has uncommitted changes, and the retained automated gate covers an earlier commit. No application source files were changed during this audit.
What is ready at code level
- Registration, roles, and session recovery: Student profile completion creates a zero wallet atomically; Driver registration has a separate server path. The app restores Firebase sessions and checks role claims, while API financial routes enforce those claims. See [profileCompletion.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/functions/src/profileCompletion.js), [auth_service.dart](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/features/auth/auth_service.dart), and [server.js (line 405)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/server.js:405).
- Core money movement: Deposit credit, QR transfer, and withdrawal holds use Firestore transactions, ledger/posting records, and idempotency keys. Webhooks verify signatures and queue work before acknowledging it; clients cannot write balances or financial records. See [walletStore.js (line 5842)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletStore.js:5842), [walletDepositConfirmation.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/walletDepositConfirmation.js), [flutterwaveWebhook.js](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/flutterwaveWebhook.js), and [firestore.rules (line 172)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/firestore.rules:172).
- History and operations: Passenger and Driver activity has paginated client reads; admin deposit/payment views and withdrawal actions exist. Local checks on this workspace passed: 417 server unit tests (38 emulator-only skips), 38/38 emulator tests, 39 Functions tests, 144 selected Flutter tests, Flutter analysis, and the gateway journal test. Server and admin production dependency audits reported zero vulnerabilities.
These results establish implementation behavior under the tested conditions, not deployed financial correctness.
P0 — clear before taking pilot money
1. Certify one exact release candidate. The [November 20 gate](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/DigiCamp wallet Test 1 automated gate evidence 2026-11-20.md) predates the current changes. The current admin npm run build failed here because [layout.tsx (line 2)](/C:/Users/HP/flutter_projects/uniride-parent-folder/digicamp-admin-console/src/app/layout.tsx:2) fetches Google fonts and the request timed out. Freeze a commit, obtain a reproducible admin build, and rerun CI and device checks on that commit.
2. Restore and prove staging readiness. The latest retained deployed check reported /health/deep 503, a critical withdrawal dispatcher, and two stale workers; the deployed QR retry remained uncertified. See [Test 2 evidence](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/DigiCamp wallet Test 2 access-control evidence 2026-11-20.md) and [Test 3.3 evidence](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/DigiCamp wallet Test 3.3 concurrency evidence 2026-11-20.md). Recheck current state, repair the gateway/worker path, and complete the physical-device retry.
3. Prove the complete real provider journeys. For the chosen funding rail, retain provider payment, signed webhook, verified credit, wallet/ledger reconciliation, QR receipt, and Driver withdrawal through settlement or a safely held unknown outcome. The remaining deployed, recovery, close, alert, and capacity gates in the [readiness checklist (line 73)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/DigiCamp wallet production readiness testing.md:73) have no completion evidence for this candidate.
4. Set safe production switches before deployment. The [production manifest (line 68)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/render.production.yaml:68) declares withdrawals enabled and payout submissions unpaused; spending pause is an externally supplied value. Verify the actual deployed values and begin with spending, withdrawal admission, and submissions paused until the production canary and monitoring pass.
P1 — fix for a usable controlled pilot
- Make Top Up match enabled rails. The [selection sheet (line 9)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/features/wallet/widgets/funding_method_selection_sheet.dart:9) offers one-time and permanent bank funding, but both are disabled in [production configuration (line 38)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/render.production.yaml:38). Hosted checkout is buried under “Other methods” in [wallet_funding_flow.dart (line 518)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/lib/features/wallet/wallet_funding_flow.dart:518). Expose the tested pilot rail directly and hide unavailable choices.
- Repair admin coverage. [admin-api.ts (line 111)](/C:/Users/HP/flutter_projects/uniride-parent-folder/digicamp-admin-console/src/lib/admin-api.ts:111) calls /admin/shared-scheduled-metrics and /admin/driver-efficiency, which the wallet-only [server.js (line 210)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/server/server.js:210) does not serve. The withdrawal API and [payouts page (line 67)](/C:/Users/HP/flutter_projects/uniride-parent-folder/digicamp-admin-console/src/app/payouts/page.tsx:67) also stop at the newest 100 records without a cursor; older support cases can be missed. Hide obsolete pages and add withdrawal pagination or an explicit older-case lookup.
- Prove alert delivery and support ownership. Deep health, logs, and support contact links exist, but the [readiness checklist (line 170)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/DigiCamp wallet production readiness testing.md:170) still requires an alert reaching and being acknowledged by an operator.
P2 — defer
Keep permanent funding and native one-time transfer disabled for this pilot unless their separate provider tests pass. Permanent funding also requires Flutterwave V3/V4 account-arrangement confirmation, published privacy notice, and late-settlement proof in the [funding runbook (line 22)](/C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/project_docs/Permanent_Funding_Account_Production_Runbook.md:22). Push notification enhancements and the existing admin lint warning can wait.
Missing automated coverage
Add an admin-to-API route contract test (including removed routes and withdrawal pagination), a funding-choice test against pilot feature flags, and a release gate that builds the current admin candidate. Local webhook and concurrency tests exist; they cannot replace physical-device, real provider, gateway volume-loss, alert-delivery, and bank reconciliation drills.
Seven-day order — three founder hours per day
Day	Minimum outcome
1	Freeze candidate and pilot rail; verify production history, secrets, switches, and deployed revisions.
2	Repair staging dispatcher/gateway and obtain healthy deep health; make admin build reproducible.
3	Fix Top Up choices and admin dead pages; run all candidate CI and emulator gates.
4	Complete Student/Driver registration, login recovery, funding, and QR lost-response drills on a physical staging device.
5	Complete verified bank account, withdrawal success/failure/unknown, webhook, and journal recovery drills.
6	Reconcile balances and provider evidence; prove close/restore and delivered operator alerts; run scoped capacity checks.
7	Perform the paused production canary, inspect every posting, then record a go/no-go decision.


With 21 founder hours, Day 7 is a conditional decision point, not a promised launch. Any failed or unperformed P0 gate keeps real-money traffic paused.




#!/bin/bash
set -euo pipefail

cd "$CM_BUILD_DIR"

flutter --version | head -1 | grep -F "Flutter 3.41.3"
xcodebuild -version | head -1 | grep -Fx "Xcode 27.2"
test "$(pod --version)" = "1.17.0"

test -f ios/Podfile.lock

flutter pub get

cd ios
pod install --deployment
cd ..

git diff --exit-code -- ios/Podfile.lock

plutil -lint ios/Runner/Info.plist
plutil -lint ios/Runner/Runner.entitlements