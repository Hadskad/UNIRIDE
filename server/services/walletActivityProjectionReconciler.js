const { FieldPath, FieldValue } = require("firebase-admin/firestore");

const {
  buildWithdrawalActivityProjection,
  isPositiveWholeNaira,
  withdrawalActivityId,
} = require("../walletActivityProjection");

function timestampMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

function sameProjectionValue(left, right) {
  const leftTimestamp = timestampMillis(left);
  const rightTimestamp = timestampMillis(right);
  if (leftTimestamp != null || rightTimestamp != null) {
    return leftTimestamp != null && leftTimestamp === rightTimestamp;
  }
  if (typeof left === "number" || typeof right === "number") {
    return Number(left ?? 0) === Number(right ?? 0);
  }
  return (left ?? null) === (right ?? null);
}

function projectionIsCurrent(source, projection) {
  if (!projection) return false;
  const expected = buildWithdrawalActivityProjection(source, {
    projectedAt: projection.updatedAt ?? source.updatedAt ?? null,
  });
  const comparedFields = [
    "activityOwnerId",
    "activitySchemaVersion",
    "recordType",
    "sourceCollection",
    "sourceId",
    "withdrawalId",
    "userId",
    "driverId",
    "type",
    "direction",
    "amount",
    "grossAmount",
    "feeAmount",
    "netAmount",
    "currency",
    "status",
    "bankName",
    "accountNumberLast4",
    "channel",
    "createdAt",
    "sourceUpdatedAt",
  ];
  return comparedFields.every((field) =>
    sameProjectionValue(projection[field], expected[field])
  );
}

function createWalletActivityProjectionReconciler({
  firestore,
  batchSize = 25,
} = {}) {
  if (firestore == null) throw new Error("firestore is required.");
  const safeBatchSize = Math.max(1, Math.min(Number(batchSize) || 25, 200));
  let cursor = null;

  return async function reconcileWalletActivityProjections() {
    let query = firestore
      .collection("withdrawals")
      .orderBy(FieldPath.documentId())
      .limit(safeBatchSize);
    if (cursor != null) query = query.startAfter(cursor);

    let sourceSnapshot = await query.get();
    if (sourceSnapshot.empty && cursor != null) {
      cursor = null;
      sourceSnapshot = await firestore
        .collection("withdrawals")
        .orderBy(FieldPath.documentId())
        .limit(safeBatchSize)
        .get();
    }
    if (sourceSnapshot.empty) {
      return { scanned: 0, repaired: 0, skipped: 0 };
    }

    cursor = sourceSnapshot.docs[sourceSnapshot.docs.length - 1].id;
    let repaired = 0;
    let skipped = 0;
    for (const candidate of sourceSnapshot.docs) {
      const result = await firestore.runTransaction(async (transaction) => {
        // Re-read both documents inside one transaction. If the authoritative
        // withdrawal changes concurrently, Firestore retries this callback so
        // an older repair can never overwrite a newer synchronous projection.
        const sourceSnapshotInTransaction = await transaction.get(candidate.ref);
        if (!sourceSnapshotInTransaction.exists) return "skipped";
        const source = {
          ...(sourceSnapshotInTransaction.data() ?? {}),
          withdrawalId:
            sourceSnapshotInTransaction.data()?.withdrawalId ?? candidate.id,
        };
        if (
          timestampMillis(source.createdAt) == null ||
          !isPositiveWholeNaira(source.amount)
        ) {
          return "skipped";
        }
        const projectionRef = firestore
          .collection("wallet_transactions")
          .doc(withdrawalActivityId(source.withdrawalId));
        const projectionSnapshot = await transaction.get(projectionRef);
        const projection = projectionSnapshot.exists
          ? projectionSnapshot.data() ?? {}
          : null;
        if (projectionIsCurrent(source, projection)) return "skipped";
        const projectedAt = FieldValue.serverTimestamp();
        transaction.set(
          projectionRef,
          buildWithdrawalActivityProjection(source, { projectedAt })
        );
        return "repaired";
      });
      if (result === "repaired") repaired += 1;
      else skipped += 1;
    }

    return { scanned: sourceSnapshot.docs.length, repaired, skipped };
  };
}

module.exports = {
  createWalletActivityProjectionReconciler,
  projectionIsCurrent,
  sameProjectionValue,
  timestampMillis,
};
