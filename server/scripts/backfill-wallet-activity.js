const { FieldPath, FieldValue } = require("firebase-admin/firestore");

const firebase = require("../firebase");
const {
  WALLET_ACTIVITY_SCHEMA_VERSION,
  buildWithdrawalActivityProjection,
  isPositiveWholeNaira,
  withdrawalActivityId,
} = require("../walletActivityProjection");

const PAGE_SIZE = 300;
const CHECKPOINT_COLLECTION = "_wallet_activity_migrations";
const CHECKPOINT_ID = "wallet_activity_v1";

function isTimestamp(value) {
  return value instanceof Date || typeof value?.toMillis === "function";
}

function ownerForTransaction(data) {
  if (data?.type === "deposit") return String(data.userId ?? "").trim() || null;
  if (
    data?.type === "permanent_qr_payment" ||
    data?.source === "driver_permanent_qr"
  ) {
    return String(data.toUserId ?? "").trim() || null;
  }
  return null;
}

function hasRenderableTransactionAmount(data) {
  if (data?.type === "deposit") {
    const creditedAmount = data.credited === true ? data.creditedAmount : null;
    const displayAmount = isPositiveWholeNaira(creditedAmount)
      ? creditedAmount
      : data.grossAmount ?? data.amount;
    return isPositiveWholeNaira(displayAmount);
  }
  if (
    data?.type === "permanent_qr_payment" ||
    data?.source === "driver_permanent_qr"
  ) {
    return (
      isPositiveWholeNaira(data.driverAmount ?? data.amount) &&
      isPositiveWholeNaira(data.amount)
    );
  }
  return false;
}

async function runPhase({ firestore, phase, collection, apply, transform }) {
  const checkpointRef = firestore
    .collection(CHECKPOINT_COLLECTION)
    .doc(CHECKPOINT_ID);
  const checkpoint = (await checkpointRef.get()).data() ?? {};
  let cursor = apply ? checkpoint[`${phase}Cursor`] ?? null : null;
  let scanned = 0;
  let written = 0;
  let skipped = 0;
  const issues = [];
  let phaseComplete = checkpoint[`${phase}Complete`] === true;

  while (true) {
    let query = firestore
      .collection(collection)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor != null) query = query.startAfter(cursor);
    const snapshot = await query.get();
    if (snapshot.empty) {
      if (apply && !phaseComplete) {
        const completionBatch = firestore.batch();
        completionBatch.set(
          checkpointRef,
          {
            [`${phase}Complete`]: true,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        await completionBatch.commit();
      }
      break;
    }
    const batch = firestore.batch();

    for (const document of snapshot.docs) {
      scanned += 1;
      const result = transform(document);
      if (result.issue != null) {
        skipped += 1;
        issues.push(result.issue);
        continue;
      }
      if (result.ref == null || result.data == null) {
        skipped += 1;
        continue;
      }
      written += 1;
      if (apply) {
        if (result.merge === false) batch.set(result.ref, result.data);
        else batch.set(result.ref, result.data, { merge: true });
      }
    }

    cursor = snapshot.docs[snapshot.docs.length - 1].id;
    phaseComplete = snapshot.docs.length < PAGE_SIZE;
    if (apply) {
      batch.set(
        checkpointRef,
        {
          [`${phase}Cursor`]: cursor,
          [`${phase}Complete`]: phaseComplete,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      await batch.commit();
    }
    if (snapshot.docs.length < PAGE_SIZE) break;
  }

  return { phase, scanned, written, skipped, issues: issues.slice(0, 100) };
}

async function main() {
  const apply = process.argv.slice(2).includes("--apply");
  const firestore = firebase.firestore();
  const transactionResult = await runPhase({
    firestore,
    phase: "transactions",
    collection: "wallet_transactions",
    apply,
    transform(document) {
      const data = document.data() ?? {};
      if (data.recordType === "withdrawal_activity_projection") return {};
      const owner = ownerForTransaction(data);
      if (owner == null) return {};
      if (!isTimestamp(data.createdAt)) {
        return {
          issue: { code: "MISSING_CREATED_AT", collection: document.ref.parent.id, id: document.id },
        };
      }
      if (!hasRenderableTransactionAmount(data)) {
        return {
          issue: { code: "INVALID_AMOUNT", collection: document.ref.parent.id, id: document.id },
        };
      }
      if (
        data.activityOwnerId === owner &&
        Number(data.activitySchemaVersion) === WALLET_ACTIVITY_SCHEMA_VERSION
      ) {
        return {};
      }
      return {
        ref: document.ref,
        data: {
          activityOwnerId: owner,
          activitySchemaVersion: WALLET_ACTIVITY_SCHEMA_VERSION,
        },
      };
    },
  });
  const withdrawalResult = await runPhase({
    firestore,
    phase: "withdrawals",
    collection: "withdrawals",
    apply,
    transform(document) {
      const data = {
        ...(document.data() ?? {}),
        withdrawalId: document.data()?.withdrawalId ?? document.id,
      };
      if (!String(data.driverId ?? "").trim()) {
        return { issue: { code: "MISSING_DRIVER_ID", collection: "withdrawals", id: document.id } };
      }
      if (!isTimestamp(data.createdAt)) {
        return { issue: { code: "MISSING_CREATED_AT", collection: "withdrawals", id: document.id } };
      }
      if (!isPositiveWholeNaira(data.amount)) {
        return { issue: { code: "INVALID_AMOUNT", collection: "withdrawals", id: document.id } };
      }
      return {
        ref: firestore
          .collection("wallet_transactions")
          .doc(withdrawalActivityId(data.withdrawalId)),
        data: buildWithdrawalActivityProjection(data, {
          projectedAt: FieldValue.serverTimestamp(),
        }),
        merge: false,
      };
    },
  });

  process.stdout.write(
    `${JSON.stringify({ apply, transactionResult, withdrawalResult }, null, 2)}\n`
  );
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  hasRenderableTransactionAmount,
  isTimestamp,
  ownerForTransaction,
  runPhase,
};
