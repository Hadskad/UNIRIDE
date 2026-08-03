const { FieldPath, FieldValue } = require("firebase-admin/firestore");

const firebase = require("../firebase");
const {
  WITHDRAWAL_CONCURRENCY_VERSION,
  isTerminalWithdrawal,
} = require("../walletStore");

const PAGE_SIZE = 250;

function hasApplyFlag(argv = process.argv.slice(2)) {
  return argv.includes("--apply");
}

async function readCollection(firestore, collectionName) {
  const rows = [];
  let cursor = null;
  while (true) {
    let query = firestore
      .collection(collectionName)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor != null) query = query.startAfter(cursor);
    const snapshot = await query.get();
    for (const doc of snapshot.docs) rows.push({ ...(doc.data() ?? {}), id: doc.id });
    if (snapshot.docs.length < PAGE_SIZE) return rows;
    cursor = snapshot.docs[snapshot.docs.length - 1];
  }
}

function buildWithdrawalActivePointerPlan({ withdrawals, wallets }) {
  const issues = [];
  const activeByDriver = new Map();
  const withdrawalById = new Map();
  for (const withdrawal of withdrawals) {
    const withdrawalId = rowId(withdrawal);
    const storedWithdrawalId = nonEmptyString(withdrawal.withdrawalId);
    if (storedWithdrawalId != null && storedWithdrawalId !== withdrawalId) {
      issues.push({
        code: "WITHDRAWAL_ID_MISMATCH",
        withdrawalId,
        storedWithdrawalId,
      });
      continue;
    }
    if (withdrawalId) withdrawalById.set(withdrawalId, withdrawal);
    const driverId = String(withdrawal.driverId ?? "").trim();
    if (!driverId || isTerminalWithdrawal(withdrawal)) continue;
    const rows = activeByDriver.get(driverId) ?? [];
    rows.push(withdrawal);
    activeByDriver.set(driverId, rows);
  }

  const invalidWalletIds = new Set();
  const walletByDriver = new Map();
  for (const wallet of wallets) {
    const driverId = String(wallet.id ?? "").trim();
    const userId = String(wallet.userId ?? "").trim();
    if (!driverId) {
      issues.push({ code: "WALLET_ID_MISSING" });
      continue;
    }
    if (userId && userId !== driverId) {
      issues.push({ code: "WALLET_OWNER_MISMATCH", driverId, userId });
      invalidWalletIds.add(driverId);
    }
    walletByDriver.set(driverId, wallet);
  }
  const updates = [];
  const driverIds = new Set([...walletByDriver.keys(), ...activeByDriver.keys()]);

  for (const driverId of driverIds) {
    if (!driverId) continue;
    const wallet = walletByDriver.get(driverId);
    const active = activeByDriver.get(driverId) ?? [];
    if (invalidWalletIds.has(driverId)) continue;
    if (!wallet && active.length > 0) {
      issues.push({ code: "WALLET_MISSING", driverId, withdrawalIds: active.map(rowId) });
      continue;
    }
    if (!wallet) continue;
    if (active.length > 1) {
      issues.push({
        code: "MULTIPLE_NON_TERMINAL_WITHDRAWALS",
        driverId,
        withdrawalIds: active.map(rowId),
      });
      continue;
    }

    const pendingBalance = Number(wallet.pendingWithdrawalBalance ?? 0);
    if (!Number.isSafeInteger(pendingBalance) || pendingBalance < 0) {
      issues.push({ code: "INVALID_PENDING_BALANCE", driverId });
      continue;
    }
    const expected = active[0] ?? null;
    if (expected == null && pendingBalance !== 0) {
      issues.push({ code: "PENDING_BALANCE_WITHOUT_WITHDRAWAL", driverId, pendingBalance });
      continue;
    }
    const expectedAmount = expected == null ? 0 : Number(expected.amount);
    if (
      expected != null &&
      (!Number.isSafeInteger(expectedAmount) || expectedAmount <= 0)
    ) {
      issues.push({
        code: "INVALID_WITHDRAWAL_AMOUNT",
        driverId,
        withdrawalId: rowId(expected),
      });
      continue;
    }
    if (expected != null && pendingBalance !== expectedAmount) {
      issues.push({
        code: "PENDING_BALANCE_MISMATCH",
        driverId,
        withdrawalId: rowId(expected),
        pendingBalance,
        expectedAmount,
      });
      continue;
    }

    const expectedId = expected == null ? null : rowId(expected);
    const currentId = nonEmptyString(wallet.activeWithdrawalId);
    if (currentId != null && currentId !== expectedId) {
      const pointedWithdrawal = withdrawalById.get(currentId);
      if (!pointedWithdrawal) {
        issues.push({
          code: "ACTIVE_POINTER_TARGET_MISSING",
          driverId,
          withdrawalId: currentId,
        });
        continue;
      }
      if (String(pointedWithdrawal.driverId ?? "").trim() !== driverId) {
        issues.push({
          code: "ACTIVE_POINTER_OWNER_MISMATCH",
          driverId,
          withdrawalId: currentId,
        });
        continue;
      }
      if (!isTerminalWithdrawal(pointedWithdrawal)) {
        issues.push({
          code: "ACTIVE_POINTER_CONFLICT",
          driverId,
          withdrawalId: currentId,
          expectedWithdrawalId: expectedId,
        });
        continue;
      }
    }
    if (
      currentId !== expectedId ||
      Number(wallet.withdrawalConcurrencyVersion) !==
        WITHDRAWAL_CONCURRENCY_VERSION
    ) {
      updates.push({
        driverId,
        activeWithdrawalId: expectedId,
        activeWithdrawalStartedAt: expected?.createdAt ?? null,
        expectedPreviousActiveWithdrawalId: currentId,
        expectedPendingWithdrawalBalance: pendingBalance,
      });
    }
  }

  return { issues, updates };
}

async function applyPlan(firestore, updates) {
  for (const update of updates) {
    await firestore.runTransaction(async (transaction) => {
      const walletRef = firestore.collection("wallets").doc(update.driverId);
      const walletSnapshot = await transaction.get(walletRef);
      if (!walletSnapshot.exists) {
        throw new Error(`Wallet ${update.driverId} disappeared during migration.`);
      }
      const wallet = walletSnapshot.data() ?? {};
      const currentActiveWithdrawalId = nonEmptyString(wallet.activeWithdrawalId);
      const currentPendingWithdrawalBalance = Number(
        wallet.pendingWithdrawalBalance ?? 0
      );
      if (
        currentActiveWithdrawalId !== update.expectedPreviousActiveWithdrawalId ||
        currentPendingWithdrawalBalance !== update.expectedPendingWithdrawalBalance
      ) {
        throw new Error(
          `Wallet ${update.driverId} changed after the dry-run snapshot; rerun the migration.`
        );
      }

      if (update.activeWithdrawalId != null) {
        const withdrawalSnapshot = await transaction.get(
          firestore.collection("withdrawals").doc(update.activeWithdrawalId)
        );
        const withdrawal = withdrawalSnapshot.exists
          ? withdrawalSnapshot.data() ?? {}
          : null;
        if (
          withdrawal == null ||
          String(withdrawal.driverId ?? "").trim() !== update.driverId ||
          isTerminalWithdrawal(withdrawal)
        ) {
          throw new Error(
            `Withdrawal ${update.activeWithdrawalId} changed during migration; rerun it.`
          );
        }
      }

      transaction.set(
        walletRef,
        {
          activeWithdrawalId: update.activeWithdrawalId,
          activeWithdrawalStartedAt: update.activeWithdrawalStartedAt,
          withdrawalConcurrencyVersion: WITHDRAWAL_CONCURRENCY_VERSION,
          withdrawalActivePointerBackfilledAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }
}

function rowId(row) {
  return String(row.id ?? row.withdrawalId ?? "").trim();
}

function nonEmptyString(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

async function main() {
  const apply = hasApplyFlag();
  const firestore = firebase.firestore();
  const [withdrawals, wallets] = await Promise.all([
    readCollection(firestore, "withdrawals"),
    readCollection(firestore, "wallets"),
  ]);
  const plan = buildWithdrawalActivePointerPlan({ withdrawals, wallets });
  if (apply && plan.issues.length > 0) {
    throw new Error(
      `Refusing to apply active withdrawal pointers with ${plan.issues.length} unresolved issue(s).`
    );
  }
  if (apply) await applyPlan(firestore, plan.updates);
  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        scanned: { withdrawals: withdrawals.length, wallets: wallets.length },
        updates: plan.updates.length,
        issues: plan.issues,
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
  applyPlan,
  buildWithdrawalActivePointerPlan,
  hasApplyFlag,
};
