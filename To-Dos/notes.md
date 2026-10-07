. Deploy and wait for the Firestore index
The unified activity listener requires this composite index:
wallet_transactions
activityOwnerId ASC
createdAt DESC
document ID DESC
It is already declared in [firestore.indexes.json](C:/Users/HP/flutter_projects/uniride-parent-folder/uniride/firestore.indexes.json).
Deployment order:
1. Keep unified_driver_wallet_activity_enabled off.
2. Deploy backend writers that populate activityOwnerId.
3. Deploy Firestore rules and indexes to the correct project:
firebase use <production-project-alias>
firebase deploy --only firestore:rules,firestore:indexes
4. Open Firebase Console → Firestore → Indexes.
5. Wait until the new index reports Enabled, not Building.
6. Exercise the unified query in staging and verify it returns the latest six records without a FAILED_PRECONDITION or missing-index error.
7. Run the rules emulator test again:
cd server
npm run test:wallet-activity-rules
Do not enable the client flag while the index is still building; unified listeners would fail.