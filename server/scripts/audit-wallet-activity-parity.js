const crypto = require("node:crypto");
const { FieldPath } = require("firebase-admin/firestore");
const { wholeNairaToKobo, koboToWholeNaira } = require("../money");

const firebase = require("../firebase");

const LIVE_LIMIT = 6;

function millis(value) {
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

function safeRow(document, kind) {
  const data = document.data() ?? {};
  return {
    id:
      kind === "withdrawal"
        ? String(data.withdrawalId ?? data.sourceId ?? document.id)
        : document.id,
    kind,
    amount: koboToWholeNaira(wholeNairaToKobo(
      kind === "payment" ? data.driverAmount ?? data.amount ?? 0 : data.amount ?? 0
    )),
    status: String(data.status ?? ""),
    createdAt: millis(data.createdAt),
  };
}

function newestFirst(left, right) {
  const time = (right.createdAt ?? -1) - (left.createdAt ?? -1);
  if (time !== 0) return time;
  return right.id.localeCompare(left.id);
}

function fingerprint(value) {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function redactRows(rows) {
  return rows.map(({ id, ...row }) => ({
    ...row,
    idHash: fingerprint(id),
  }));
}

async function readDriverParity(firestore, driverId) {
  const [unified, payments, deposits, withdrawals] = await Promise.all([
    firestore
      .collection("wallet_transactions")
      .where("activityOwnerId", "==", driverId)
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc")
      .limit(LIVE_LIMIT)
      .get(),
    firestore
      .collection("wallet_transactions")
      .where("toUserId", "==", driverId)
      .where("source", "==", "driver_permanent_qr")
      .orderBy("createdAt", "desc")
      .limit(LIVE_LIMIT)
      .get(),
    firestore
      .collection("wallet_transactions")
      .where("userId", "==", driverId)
      .where("type", "==", "deposit")
      .orderBy("createdAt", "desc")
      .limit(LIVE_LIMIT)
      .get(),
    firestore
      .collection("withdrawals")
      .where("driverId", "==", driverId)
      .orderBy("createdAt", "desc")
      .limit(LIVE_LIMIT)
      .get(),
  ]);

  const unifiedRows = unified.docs.map((doc) => {
    const data = doc.data() ?? {};
    if (data.type === "deposit") return safeRow(doc, "deposit");
    if (data.type === "withdrawal") return safeRow(doc, "withdrawal");
    return safeRow(doc, "payment");
  });
  const legacyRows = [
    ...payments.docs.map((doc) => safeRow(doc, "payment")),
    ...deposits.docs.map((doc) => safeRow(doc, "deposit")),
    ...withdrawals.docs.map((doc) => safeRow(doc, "withdrawal")),
  ]
    .sort(newestFirst)
    .slice(0, LIVE_LIMIT);
  const comparable = (row) => [row.id, row.kind, row.amount, row.status, row.createdAt];
  return {
    matches: JSON.stringify(unifiedRows.map(comparable)) ===
      JSON.stringify(legacyRows.map(comparable)),
    unifiedRows,
    legacyRows,
  };
}

async function main() {
  const firestore = firebase.firestore();
  const driverArgument = process.argv.find((value) => value.startsWith("--driver-id="));
  const sampleArgument = process.argv.find((value) => value.startsWith("--sample-size="));
  const sampleSize = Math.max(
    1,
    Math.min(Number(sampleArgument?.split("=")[1]) || 50, 500)
  );
  const driverIds = driverArgument
    ? [driverArgument.slice("--driver-id=".length).trim()]
    : (
        await firestore
          .collection("driver_payment_profiles")
          .orderBy(FieldPath.documentId())
          .limit(sampleSize)
          .get()
      ).docs.map((doc) => doc.id);

  const mismatches = [];
  for (const driverId of driverIds.filter(Boolean)) {
    const parity = await readDriverParity(firestore, driverId);
    if (!parity.matches) {
      mismatches.push({
        driverHash: fingerprint(driverId),
        unified: redactRows(parity.unifiedRows),
        legacy: redactRows(parity.legacyRows),
      });
    }
  }
  process.stdout.write(
    `${JSON.stringify({ sampled: driverIds.length, mismatchCount: mismatches.length, mismatches }, null, 2)}\n`
  );
  if (mismatches.length > 0) process.exitCode = 2;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  fingerprint,
  millis,
  newestFirst,
  readDriverParity,
  redactRows,
  safeRow,
};
