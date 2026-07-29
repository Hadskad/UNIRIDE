const { FieldValue } = require("firebase-admin/firestore");

const firebase = require("../firebase");
const {
  ADMIN_DEPOSIT_BUCKETS,
  ADMIN_PAYMENT_BUCKETS,
  WALLET_CURRENCY,
  deriveAdminDepositBucket,
} = require("../walletStore");

const PAGE_SIZE = 200;

function hasApplyFlag(argv = process.argv.slice(2)) {
  return argv.includes("--apply");
}

function paymentAttemptId(payment) {
  const studentId = String(payment.fromUserId ?? payment.userId ?? "").trim();
  const clientRequestId = String(payment.clientRequestId ?? "").trim();
  if (!studentId || !clientRequestId) return null;
  return `${studentId}_${clientRequestId}`;
}

function validPaymentAudit({ payment, studentLedger, driverLedger, idempotency }) {
  const txId = payment.txId;
  const studentId = payment.fromUserId ?? payment.userId;
  const driverId = payment.toUserId;
  const amount = Number(payment.amount ?? 0);
  const driverAmount = Number(payment.driverAmount ?? amount);
  const commissionAmount = Number(payment.commissionAmount ?? 0);
  const studentDebit =
    studentLedger?.transactionId === txId &&
    studentLedger?.userId === studentId &&
    studentLedger?.direction === "debit" &&
    Number(studentLedger?.amount) === amount;
  const driverCredit =
    driverLedger?.transactionId === txId &&
    driverLedger?.userId === driverId &&
    driverLedger?.direction === "credit" &&
    Number(driverLedger?.amount) === driverAmount;
  const idempotent =
    idempotency?.transactionId === txId &&
    idempotency?.userId === studentId &&
    idempotency?.driverId === driverId &&
    Number(idempotency?.amount) === amount &&
    Number(idempotency?.driverAmount ?? amount) === driverAmount &&
    Number(idempotency?.commissionAmount ?? 0) === commissionAmount;
  return {
    studentDebit,
    driverCredit,
    idempotent,
    bucket:
      studentDebit && !driverCredit
        ? ADMIN_PAYMENT_BUCKETS.DEBIT_CREDIT_MISMATCH
        : studentDebit && driverCredit && idempotent
          ? ADMIN_PAYMENT_BUCKETS.HEALTHY
          : ADMIN_PAYMENT_BUCKETS.AUDIT_MISMATCH,
  };
}

async function processQueryPages(query, processPage) {
  let cursor = null;
  let processed = 0;
  while (true) {
    let pageQuery = query.limit(PAGE_SIZE);
    if (cursor != null) pageQuery = pageQuery.startAfter(cursor);
    const snapshot = await pageQuery.get();
    if (snapshot.empty) return processed;
    await processPage(snapshot.docs);
    processed += snapshot.docs.length;
    cursor = snapshot.docs[snapshot.docs.length - 1];
    if (snapshot.docs.length < PAGE_SIZE) return processed;
  }
}

async function backfillDepositBuckets({ firestore, apply }) {
  const query = firestore
    .collection("wallet_transactions")
    .where("type", "==", "deposit")
    .where("provider", "==", "flutterwave")
    .orderBy("createdAt", "asc");
  let changed = 0;
  const scanned = await processQueryPages(query, async (docs) => {
    const writes = [];
    for (const doc of docs) {
      const bucket = deriveAdminDepositBucket(doc.data() ?? {});
      if (doc.data()?.adminResolutionBucket === bucket) continue;
      changed += 1;
      if (apply) {
        writes.push(
          doc.ref.update({
            adminResolutionBucket: bucket,
            adminOperationsBackfilledAt: FieldValue.serverTimestamp(),
          })
        );
      }
    }
    await Promise.all(writes);
  });
  return { scanned, changed };
}

async function backfillPaymentAttempts({ firestore, apply }) {
  const query = firestore
    .collection("wallet_transactions")
    .where("type", "==", "permanent_qr_payment")
    .orderBy("createdAt", "asc");
  const changedPaths = new Set();
  let skipped = 0;
  const recentByPaymentKey = new Map();
  const scanned = await processQueryPages(query, async (docs) => {
    const results = await Promise.all(
      docs.map(async (doc) => {
        const payment = { txId: doc.id, ...(doc.data() ?? {}) };
        const attemptId = paymentAttemptId(payment);
        if (attemptId == null) return { skipped: true };
        const studentId = payment.fromUserId ?? payment.userId;
        const [attempt, studentLedger, driverLedger, idempotency] =
          await Promise.all([
            firestore.collection("wallet_payment_attempts").doc(attemptId).get(),
            firestore.collection("wallet_ledger").doc(`ledger_${doc.id}_student`).get(),
            firestore.collection("wallet_ledger").doc(`ledger_${doc.id}_driver`).get(),
            firestore
              .collection("payment_idempotency")
              .doc(`${studentId}_${payment.clientRequestId}`)
              .get(),
          ]);
        const audit = validPaymentAudit({
          payment,
          studentLedger: studentLedger.data() ?? null,
          driverLedger: driverLedger.data() ?? null,
          idempotency: idempotency.data() ?? null,
        });
        const current = attempt.data() ?? null;
        const update = {
          adminResolutionBucket: audit.bucket,
          adminOperationsBackfilledAt: FieldValue.serverTimestamp(),
        };
        if (!attempt.exists) {
          Object.assign(update, {
            attemptId,
            clientRequestId: payment.clientRequestId,
            studentId,
            driverId: payment.toUserId,
            amount: Number(payment.amount ?? 0),
            driverAmount: Number(payment.driverAmount ?? payment.amount ?? 0),
            commissionAmount: Number(payment.commissionAmount ?? 0),
            currency: payment.currency ?? WALLET_CURRENCY,
            status: "successful",
            transactionId: doc.id,
            requestCount: 1,
            idempotentRetryCount: 0,
            createdAt: payment.createdAt,
            receivedAt: payment.createdAt,
            completedAt: payment.createdAt,
            updatedAt: payment.updatedAt ?? payment.createdAt,
            legacy: true,
          });
        }
        const needsWrite =
          !attempt.exists || current.adminResolutionBucket !== audit.bucket;
        return {
          skipped: false,
          needsWrite,
          ref: attempt.ref,
          update,
          payment,
        };
      })
    );
    const pendingUpdates = new Map();
    const queueUpdate = (ref, update) => {
      const current = pendingUpdates.get(ref.path);
      pendingUpdates.set(ref.path, {
        ref,
        update: { ...(current?.update ?? {}), ...update },
      });
      changedPaths.add(ref.path);
    };
    for (const result of results) {
      if (result.skipped) {
        skipped += 1;
        continue;
      }
      if (!result.skipped) {
        const payment = result.payment;
        const key = [
          payment.fromUserId ?? payment.userId,
          payment.toUserId,
          Number(payment.amount ?? 0),
        ].join("|");
        const createdAt = payment.createdAt?.toMillis?.() ?? 0;
        const previous = recentByPaymentKey.get(key);
        if (
          previous &&
          payment.clientRequestId !== previous.clientRequestId &&
          createdAt - previous.createdAt <= 2 * 60 * 1000
        ) {
          result.update.adminResolutionBucket =
            ADMIN_PAYMENT_BUCKETS.POSSIBLE_DUPLICATE;
          result.needsWrite = true;
          queueUpdate(previous.ref, {
            adminResolutionBucket:
              ADMIN_PAYMENT_BUCKETS.POSSIBLE_DUPLICATE,
            adminOperationsBackfilledAt: FieldValue.serverTimestamp(),
          });
        }
        recentByPaymentKey.set(key, {
          ref: result.ref,
          clientRequestId: payment.clientRequestId,
          createdAt,
        });
      }
      if (result.needsWrite) {
        queueUpdate(result.ref, result.update);
      }
    }
    if (apply) {
      await Promise.all(
        Array.from(pendingUpdates.values()).map(({ ref, update }) =>
          ref.set(update, { merge: true })
        )
      );
    }
  });
  return { scanned, changed: changedPaths.size, skipped };
}

async function main() {
  const apply = hasApplyFlag();
  const firestore = firebase.firestore();
  const [deposits, payments] = await Promise.all([
    backfillDepositBuckets({ firestore, apply }),
    backfillPaymentAttempts({ firestore, apply }),
  ]);
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        deposits,
        payments,
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  backfillDepositBuckets,
  backfillPaymentAttempts,
  hasApplyFlag,
  paymentAttemptId,
  validPaymentAudit,
};
