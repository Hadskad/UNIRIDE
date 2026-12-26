A Git branch is only a temporary lane for preparing and reviewing code. It is not the staging environment itself.
For this repository, the safest beginner-friendly release process is:
Local work
  → release branch
  → GitHub pull request
  → merge into main
  → deploy that exact main commit to staging
  → test and approve
  → deploy the same commit to production
Merging into main does not automatically deploy anything because the Render configuration has automatic deployments disabled. Firebase and the Flutter app also require explicit deployment commands.
Important terminology
- Branch: A separate lane containing code changes.
- Commit: A permanent snapshot with a unique ID.
- Push: Upload commits to GitHub.
- Pull request: A request to review and merge a branch.
- Merge: Add the approved branch changes to main.
- Staging environment: Separate Firebase, Render, Flutterwave and test-app resources.
- Production environment: The resources used by real users.
- Deploy: Install a particular commit into an environment.
- Git staging area: Files selected for the next commit. It has nothing to do with the staging environment.
Phase 1: Create the release branch
Start in the repository:
Set-Location C:\Users\HP\flutter_projects\uniride-parent-folder\uniride
Create and enter a release branch:
git switch -c release/native-funding-staging
This creates:
release/native-funding-staging
Your uncommitted work comes with you into the branch. main itself remains unchanged.
Nothing has been uploaded or deployed yet.
Inspect the changes
git status --short
You will see entries such as:
M  server/server.js
?? server/fundingController.js
- M means a tracked file was modified.
- ?? means a new file is not yet tracked.
Because the workspace contains unrelated changes, do not run git add ..
Select only the release files
For each reviewed file:
git add server/fundingController.js
git add server/fundingStore.js
git add server/services/fundingReconciler.js
git add lib/services/wallet_funding_service.dart
The complete list needs to include the backend, Flutter, rules/indexes, manifests, tests, lockfiles and runbook that belong to the release.
Selecting a file does not upload it. It only marks it for the next commit.
Check what has been selected:
git diff --cached --stat
git diff --cached --check
git diff --cached
- --stat shows the selected filenames and change sizes.
- --check finds malformed patches.
- The final command shows every selected line.
Also run:
git status --short
Files in the left-hand status column are selected for the commit. Unrelated files should remain unselected.
Create the commit
git commit -m "Implement native NGN bank-transfer funding"
Git creates a snapshot with an ID similar to:
a4c971e
The commit still exists only on your computer.
Push the branch to GitHub
git push --set-upstream origin release/native-funding-staging
This uploads the branch to GitHub.
It should trigger the repository’s Server and Flutter CI workflows. It still does not deploy Render, Firebase or the app.
Phase 2: Open and merge the pull request
On GitHub:
1. Open the UNIRIDE repository.
2. GitHub should offer to create a pull request for release/native-funding-staging.
3. Set the destination branch to main.
4. Review the file list carefully.
5. Confirm no local secrets or unrelated changes are included.
6. Wait for all automated checks.
7. Resolve failures before merging.
8. Merge the pull request.
After merging:
release/native-funding-staging → main
The official main branch now contains the implementation.
Production is still unchanged because deployment is manual.
Update your local main
After the merge:
git fetch origin
git switch main
git pull --ff-only origin main
- fetch refreshes information from GitHub.
- switch main moves back to the official branch.
- pull --ff-only updates it without creating an unexpected merge commit.
Record the release commit:
$releaseSha = (git rev-parse HEAD).Trim()
$releaseSha
PowerShell will print a long identifier such as:
a4c971e25a07044692abfdcb53a24a6f7c834f4b
That is the exact version you will deploy to staging and, if approved, production.
Optional release-candidate tag
git tag -a staging-native-funding-rc1 $releaseSha -m "Native funding staging candidate 1"
git push origin staging-native-funding-rc1
A tag is a readable label attached to a commit. It makes it easier to identify the tested candidate later.
Phase 3: Create a clean release checkout
Your current folder may still contain unrelated uncommitted files. Do not deploy Firebase or build the app from a dirty folder.
Create a separate clean checkout containing only the approved commit:
git worktree add ..\uniride-staging-release $releaseSha
Set-Location ..\uniride-staging-release
Verify it:
git status --short
git rev-parse HEAD
git status --short should return nothing. The reported commit must equal $releaseSha.
Render builds directly from GitHub, so it is already protected from your uncommitted local files. This clean checkout protects local Firebase deployments and Flutter builds.
Phase 4: Verify the clean candidate
Run:
flutter pub get
flutter analyze
flutter test
Then:
Set-Location server
npm ci
npm audit --omit=dev
npm test
npm run test:firestore-emulator
Then:
Set-Location ..\functions
npm ci
npm audit
npm test
Return to the repository root:
Set-Location ..
If any check fails, stop. Fix it through a new branch and pull request. Do not quietly edit the release checkout.
Phase 5: Deploy Firebase to staging
Staging Firebase is:
uniride-staging
Production Firebase is:
uniride-142c3
Always use the explicit staging project ID.
Confirm your Firebase account
firebase login
firebase projects:list
Make sure uniride-staging is visible.
Deploy indexes first
firebase deploy `
  --project uniride-staging `
  --only firestore:indexes
Indexes can take time to build. Open Firebase Console, select uniride-staging, then check Firestore → Indexes.
Do not continue until the new indexes and TTL policies are ready.
Deploy rules and Functions
firebase deploy `
  --project uniride-staging `
  --only firestore:rules,functions
This deploys:
- Firestore client permissions;
- Firebase callable Functions;
- Driver-registration logic;
- supporting Firebase backend code.
It does not deploy the Render API or worker.
Phase 6: Deploy the staging worker
Open Render and select:
uniride-wallet-worker-staging
Verify:
- Repository is Hadskad/UNIRIDE.
- Branch is main.
- Root directory is server.
- Automatic deployment is disabled.
- Environment variables use staging Firebase and Flutterwave test credentials.
Choose the manual option to deploy a specific commit and enter or select $releaseSha.
Deploying the worker first is important because the worker performs:
- payment reconciliation;
- webhook processing;
- delayed verification;
- recovery after failures;
- wallet activity repair.
Wait for it to start successfully.
Phase 7: Deploy the staging API
In Render, select:
uniride-api-staging
Verify the same repository and commit.
Keep this setting disabled initially:
DIRECT_BANK_TRANSFER_ENABLED=false
Deploy the same $releaseSha.
Check the API:
Invoke-RestMethod https://<staging-api-host>/health
Then check deep health using the required operator access:
Invoke-RestMethod https://<staging-api-host>/health/deep
Deep health should show:
- Firestore is reachable;
- the worker heartbeat is fresh;
- the funding worker job is healthy;
- other wallet jobs are healthy.
Configure Flutterwave staging webhook
In the Flutterwave test dashboard, configure:
https://<staging-api-host>/webhooks/flutterwave
The Flutterwave webhook secret hash must equal the API’s staging FLW_SECRET_HASH.
Never use production Flutterwave keys in staging.
Phase 8: Build the staging Flutter app
From the clean release checkout:
flutter build apk `
  --debug `
  --flavor staging `
  --dart-define=APP_ENV=staging `
  --dart-define=UNIRIDE_API_BASE_URL=https://<staging-api-host>
The APK should appear at:
build/app/outputs/flutter-apk/app-staging-debug.apk
Install it only on internal test devices.
Because staging currently uses the same Android package ID as production, the staging and production apps cannot safely coexist. A debug APK may require uninstalling the production app first.
For a permanent staging application, the recommended solution is a separate package ID such as:
com.neurax.uniride.staging
That requires registering a new staging Firebase Android application.
Phase 9: Enable native funding in staging
At this point:
- Firebase is current.
- The worker is current.
- The API is current.
- The staging app is current.
- Flutterwave’s test webhook is configured.
Now change the staging API’s Render variable:
DIRECT_BANK_TRANSFER_ENABLED=true
Redeploy the staging API. The worker does not need to be restarted merely for this API flag.
Phase 10: Test staging
Use synthetic staging accounts and Flutterwave test credentials.
At minimum, test:
1. Sign into a staging Student account.
2. Enter a valid whole-naira funding amount.
3. Receive bank-transfer instructions.
4. Close and reopen the app.
5. Confirm the instructions remain available.
6. Simulate poor connectivity.
7. Reconnect and confirm status refresh resumes.
8. Complete the test payment.
9. Confirm the wallet is credited once.
10. Send or replay the webhook again.
11. Confirm the wallet is not credited twice.
12. Confirm the admin console shows the intent, deposit and provider transaction.
13. Confirm the worker remains healthy.
14. Confirm hosted checkout still works as a fallback.
Record:
- release SHA;
- deployment time;
- tester;
- screenshots;
- relevant sanitized logs;
- payment reference;
- wallet balance before and after;
- API and worker health results.
If staging fails
Do not patch the staging server manually.
Instead:
Create fix branch from main
  → make fix
  → commit
  → push
  → new pull request
  → merge
  → obtain new SHA
  → redeploy staging
  → restart staging testing
For example:
git switch main
git pull --ff-only origin main
git switch -c fix/native-funding-reconnect
Once a fix is merged, the original release SHA is no longer the candidate. The new SHA must pass the complete staging process.
Phase 11: Approve the staging candidate
When every staging test passes, approve the exact SHA.
You can add a production release tag without changing the code:
git tag -a native-funding-v1 $releaseSha -m "Approved native funding release"
git push origin native-funding-v1
The tag and the staging candidate must point to the same commit.
You do not merge another branch for production. The already-tested commit is promoted unchanged.
Phase 12: Deploy the same commit to production
Production deployment follows the same sequence, but targets production resources.
Production Firebase
Deploy indexes:
firebase deploy `
  --project uniride-142c3 `
  --only firestore:indexes
Wait until they are ready.
Then deploy rules and Functions:
firebase deploy `
  --project uniride-142c3 `
  --only firestore:rules,functions
Production Render worker
Deploy $releaseSha to:
uniride-wallet-worker-production
Wait for its heartbeat and jobs to become healthy.
Production Render API
Deploy $releaseSha to:
uniride-api-production
Initially keep:
DIRECT_BANK_TRANSFER_ENABLED=false
Verify:
/health
/health/deep
Production Flutter application
Build from the same release commit:
flutter build appbundle `
  --release `
  --flavor production `
  --dart-define=APP_ENV=production `
  --dart-define=UNIRIDE_API_BASE_URL=https://<production-api-host>
Upload the bundle to Google Play and begin with an internal, closed or small staged rollout.
Phase 13: Enable production gradually
After the production backend and application are healthy:
1. Confirm the production Flutterwave webhook.
2. Confirm the worker heartbeat.
3. Confirm the new indexes are ready.
4. Set the production API’s DIRECT_BANK_TRANSFER_ENABLED=true.
5. Redeploy only the production API.
6. Run one controlled low-value payment.
7. Monitor reconciliation, deposits and wallet credits.
8. Expand access only while the system stays healthy.
Rollback
If native funding has a problem:
1. Set DIRECT_BANK_TRANSFER_ENABLED=false.
2. Redeploy the API.
3. Keep the worker running.
4. Preserve payment records and logs.
5. Reconcile any existing intents.
6. If necessary, redeploy the previous known-good API/worker commit.
7. Pause the mobile rollout.
Do not delete payment documents or manually edit wallet balances.
What happens to the release branch?
After the pull request has been merged, the branch is no longer needed:
git branch -d release/native-funding-staging
git push origin --delete release/native-funding-staging
Deleting it does not delete the merged code. The code remains permanently in main and in its release tags.
The essential rule is:
Staging and production are not different code branches. They are different environments running the same approved commit with different credentials, Firebase projects, URLs and feature flags.