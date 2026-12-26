const firebase = require("../firebase");
const { FieldValue } = require("firebase-admin/firestore");

const APPLY = process.argv.includes("--apply");
const PAGE_SIZE = 250;

async function main() {
  const firestore = firebase.firestore();
  let cursor = null;
  let inspected = 0;
  let candidates = 0;
  let updated = 0;

  while (true) {
    let query = firestore
      .collection("wallet_transactions")
      .where("fundingStatus", "==", "REVIEW_REQUIRED")
      .orderBy("__name__")
      .limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    if (snapshot.empty) break;
    inspected += snapshot.size;
    const batch = firestore.batch();
    let batchUpdates = 0;
    for (const document of snapshot.docs) {
      const data = document.data() ?? {};
      if (!data.fundingIntentId) continue;
      const needsRedaction =
        data.failureReason != null ||
        data.reviewMessage == null ||
        data.reviewCode == null;
      if (!needsRedaction) continue;
      candidates += 1;
      if (APPLY) {
        batch.set(
          document.ref,
          {
            failureReason: FieldValue.delete(),
            reviewCode: data.reviewCode ?? "LEGACY_REVIEW",
            reviewMessage:
              data.reviewMessage ??
              "This top-up remains available to DigiCamp support for review.",
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        batchUpdates += 1;
      }
    }
    if (batchUpdates > 0) {
      await batch.commit();
      updated += batchUpdates;
    }
    cursor = snapshot.docs[snapshot.docs.length - 1];
    if (snapshot.size < PAGE_SIZE) break;
  }

  process.stdout.write(
    `${JSON.stringify({ mode: APPLY ? "apply" : "dry-run", inspected, candidates, updated })}\n`
  );
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
