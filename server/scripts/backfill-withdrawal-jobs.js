const { FieldPath } = require("firebase-admin/firestore");

const firebase = require("../firebase");
const { createWalletStore } = require("../walletStore");

const PAGE_SIZE = 250;

async function main() {
  const apply = process.argv.slice(2).includes("--apply");
  const firestore = firebase.firestore();
  const wallets = createWalletStore({ firestore });
  let cursor = null;
  const summary = { mode: apply ? "apply" : "dry-run", scanned: 0, eligible: 0, created: 0, existing: 0, skipped: 0 };

  while (true) {
    let query = firestore
      .collection("withdrawal_attempts")
      .where("status", "==", "processing")
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    for (const document of snapshot.docs) {
      summary.scanned += 1;
      const attempt = { ...(document.data() ?? {}), attemptId: document.id };
      const withdrawal = await wallets.getWithdrawalForAdmin(attempt.withdrawalId);
      if (
        !withdrawal ||
        withdrawal.status !== "processing" ||
        withdrawal.activeAttemptId !== attempt.attemptId
      ) {
        summary.skipped += 1;
        continue;
      }
      summary.eligible += 1;
      const existing = await wallets.getWithdrawalJob(attempt.attemptId);
      if (existing) {
        summary.existing += 1;
        continue;
      }
      if (apply) {
        const result = await wallets.ensureWithdrawalJobForAttempt({ withdrawal, attempt });
        if (result.created) summary.created += 1;
        else summary.existing += 1;
      }
    }
    if (snapshot.docs.length < PAGE_SIZE) break;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (!apply && summary.eligible > summary.existing) {
    process.stdout.write("Dry run only. Re-run with --apply to create missing jobs.\n");
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main };
