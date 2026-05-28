const { FieldValue } = require("firebase-admin/firestore");

const firebase = require("./firebase");

const WALLET_COLLECTION = "wallets";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_LEDGER_COLLECTION = "wallet_ledger";
const WALLET_CURRENCY = "NGN";
const WALLET_PROVIDER_FLUTTERWAVE = "flutterwave";

const VALID_USER_ROLES = new Set(["student", "rider"]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function requireNonEmptyString(value, fieldName) {
  const normalized = asNonEmptyString(value);
  if (normalized == null) {
    throw new Error(`${fieldName} is required.`);
  }
  return normalized;
}

function normalizeUserRole(value) {
  const normalized = asNonEmptyString(value)?.toLowerCase() ?? null;
  return normalized != null && VALID_USER_ROLES.has(normalized) ? normalized : null;
}

function normalizeMoneyAmount(value, fieldName = "amount") {
  const amount = Number(value);
  if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
    throw new Error(`${fieldName} must be a positive integer.`);
  }
  return amount;
}

function omitUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined)
  );
}

function buildWalletDocument({ userId, role, timestamp = FieldValue.serverTimestamp() } = {}) {
  const normalizedUserId = requireNonEmptyString(userId, "userId");

  return {
    userId: normalizedUserId,
    role: normalizeUserRole(role),
    currency: WALLET_CURRENCY,
    availableBalance: 0,
    pendingBalance: 0,
    totalDeposited: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function buildPendingDepositTransaction({
  txId,
  userId,
  amount,
  txRef,
  paymentLink = null,
  source = null,
  timestamp = FieldValue.serverTimestamp(),
} = {}) {
  const normalizedTxId = requireNonEmptyString(txId, "txId");
  const normalizedUserId = requireNonEmptyString(userId, "userId");
  const normalizedTxRef = requireNonEmptyString(txRef, "txRef");

  return omitUndefined({
    txId: normalizedTxId,
    userId: normalizedUserId,
    type: "deposit",
    direction: "credit",
    amount: normalizeMoneyAmount(amount),
    currency: WALLET_CURRENCY,
    status: "pending",
    credited: false,
    provider: WALLET_PROVIDER_FLUTTERWAVE,
    txRef: normalizedTxRef,
    flutterwaveTransactionId: null,
    paymentLink,
    source,
    createdAt: timestamp,
    updatedAt: timestamp,
    verifiedAt: null,
    creditedAt: null,
    failedAt: null,
    failureReason: null,
  });
}

function serializeWallet(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    userId: data.userId,
    role: data.role ?? null,
    currency: data.currency ?? WALLET_CURRENCY,
    availableBalance: Number(data.availableBalance ?? 0),
    pendingBalance: Number(data.pendingBalance ?? 0),
    totalDeposited: Number(data.totalDeposited ?? 0),
    totalSpent: Number(data.totalSpent ?? 0),
    totalWithdrawn: Number(data.totalWithdrawn ?? 0),
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializeDeposit(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    txId: data.txId ?? snapshot.id,
    userId: data.userId,
    type: data.type,
    direction: data.direction,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? WALLET_CURRENCY,
    status: data.status,
    credited: data.credited === true,
    provider: data.provider,
    txRef: data.txRef,
    flutterwaveTransactionId: data.flutterwaveTransactionId ?? null,
    paymentLink: data.paymentLink ?? null,
    source: data.source ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    verifiedAt: data.verifiedAt ?? null,
    creditedAt: data.creditedAt ?? null,
    failedAt: data.failedAt ?? null,
    failureReason: data.failureReason ?? null,
  };
}

function createWalletStore({ firestore = firebase.firestore() } = {}) {
  const wallets = firestore.collection(WALLET_COLLECTION);
  const transactions = firestore.collection(WALLET_TRANSACTIONS_COLLECTION);
  const ledger = firestore.collection(WALLET_LEDGER_COLLECTION);

  function walletRef(userId) {
    return wallets.doc(requireNonEmptyString(userId, "userId"));
  }

  function transactionRef(txId) {
    return transactions.doc(requireNonEmptyString(txId, "txId"));
  }

  function ledgerRef(ledgerId) {
    return ledger.doc(requireNonEmptyString(ledgerId, "ledgerId"));
  }

  async function getWallet(userId) {
    const snapshot = await walletRef(userId).get();
    return serializeWallet(snapshot);
  }

  async function ensureWallet({ userId, role } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const ref = walletRef(normalizedUserId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const nextRole = normalizeUserRole(role);
        if (nextRole != null && snapshot.data()?.role !== nextRole) {
          transaction.set(
            ref,
            {
              role: nextRole,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
        return;
      }

      transaction.create(ref, buildWalletDocument({ userId: normalizedUserId, role }));
    });

    return getWallet(normalizedUserId);
  }

  async function createPendingDeposit({
    txId,
    userId,
    role,
    amount,
    txRef,
    paymentLink = null,
    source = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const walletDocumentRef = walletRef(normalizedUserId);
    const depositRef = transactionRef(normalizedTxId);
    const deposit = buildPendingDepositTransaction({
      txId: normalizedTxId,
      userId: normalizedUserId,
      amount,
      txRef,
      paymentLink,
      source,
    });

    await firestore.runTransaction(async (transaction) => {
      const existingDeposit = await transaction.get(depositRef);
      if (existingDeposit.exists) {
        const error = new Error("Deposit transaction already exists.");
        error.code = "wallet/deposit-exists";
        throw error;
      }

      const walletSnapshot = await transaction.get(walletDocumentRef);
      if (!walletSnapshot.exists) {
        transaction.create(
          walletDocumentRef,
          buildWalletDocument({ userId: normalizedUserId, role })
        );
      } else {
        const nextRole = normalizeUserRole(role);
        if (nextRole != null && walletSnapshot.data()?.role !== nextRole) {
          transaction.set(
            walletDocumentRef,
            {
              role: nextRole,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      }

      transaction.create(depositRef, deposit);
    });

    return deposit;
  }

  async function setDepositPaymentLink({ txId, userId, txRef, paymentLink } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedTxRef = requireNonEmptyString(txRef, "txRef");
    const normalizedPaymentLink = requireNonEmptyString(paymentLink, "paymentLink");
    const depositRef = transactionRef(normalizedTxId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(depositRef);
      if (!snapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const deposit = snapshot.data() ?? {};
      if (deposit.userId !== normalizedUserId || deposit.txRef !== normalizedTxRef) {
        throw new Error("Deposit transaction mismatch.");
      }
      if (deposit.type !== "deposit" || deposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit transaction.");
      }
      if (deposit.credited === true || deposit.status !== "pending") {
        throw new Error("Deposit transaction is not pending.");
      }

      transaction.update(depositRef, {
        paymentLink: normalizedPaymentLink,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  }

  async function findDepositByTxRef(txRef) {
    const normalizedTxRef = requireNonEmptyString(txRef, "txRef");
    const snapshot = await transactions.where("txRef", "==", normalizedTxRef).limit(1).get();
    if (snapshot.empty) return null;
    return serializeDeposit(snapshot.docs[0]);
  }

  async function updateDepositConfirmationStatus({
    txId,
    status,
    flutterwaveTransactionId = null,
    failureReason = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedStatus = requireNonEmptyString(status, "status");
    const depositRef = transactionRef(normalizedTxId);
    const now = FieldValue.serverTimestamp();
    const update = {
      status: normalizedStatus,
      flutterwaveTransactionId,
      failureReason,
      updatedAt: now,
    };

    if (normalizedStatus === "verified") {
      update.verifiedAt = now;
      update.failedAt = null;
    } else if (normalizedStatus === "failed" || normalizedStatus === "review_required") {
      update.failedAt = now;
    }

    await depositRef.update(update);
  }

  async function creditVerifiedDeposit({ txId, flutterwaveTransactionId = null } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const depositRef = transactionRef(normalizedTxId);
    const ledgerId = `ledger_${normalizedTxId}`;
    const ledgerDocumentRef = ledgerRef(ledgerId);

    return firestore.runTransaction(async (transaction) => {
      const depositSnapshot = await transaction.get(depositRef);
      if (!depositSnapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const freshDeposit = depositSnapshot.data() ?? {};
      if (freshDeposit.type !== "deposit" || freshDeposit.direction !== "credit") {
        throw new Error("Invalid deposit transaction.");
      }
      if (freshDeposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit provider.");
      }
      if (freshDeposit.currency !== WALLET_CURRENCY) {
        throw new Error("Invalid deposit currency.");
      }

      const userId = requireNonEmptyString(freshDeposit.userId, "deposit.userId");
      const amount = normalizeMoneyAmount(freshDeposit.amount);
      const walletDocumentRef = walletRef(userId);
      const walletSnapshot = await transaction.get(walletDocumentRef);

      if (freshDeposit.credited === true) {
        const currentBalance = Number(walletSnapshot.data()?.availableBalance ?? 0);
        return {
          alreadyCredited: true,
          walletBalance: currentBalance,
          balanceBefore: currentBalance,
          balanceAfter: currentBalance,
          ledgerId,
        };
      }

      const walletData = walletSnapshot.exists ? walletSnapshot.data() ?? {} : {};
      const balanceBefore = Number(walletData.availableBalance ?? 0);
      const totalDepositedBefore = Number(walletData.totalDeposited ?? 0);
      const balanceAfter = balanceBefore + amount;
      const totalDepositedAfter = totalDepositedBefore + amount;
      const now = FieldValue.serverTimestamp();

      if (walletSnapshot.exists) {
        transaction.set(
          walletDocumentRef,
          {
            availableBalance: balanceAfter,
            totalDeposited: totalDepositedAfter,
            currency: WALLET_CURRENCY,
            updatedAt: now,
          },
          { merge: true }
        );
      } else {
        transaction.create(walletDocumentRef, {
          ...buildWalletDocument({ userId, role: freshDeposit.role ?? null, timestamp: now }),
          availableBalance: balanceAfter,
          totalDeposited: totalDepositedAfter,
        });
      }

      transaction.update(depositRef, {
        status: "successful",
        credited: true,
        flutterwaveTransactionId,
        verifiedAt: now,
        creditedAt: now,
        updatedAt: now,
        failedAt: null,
        failureReason: null,
      });

      transaction.create(ledgerDocumentRef, {
        ledgerId,
        userId,
        walletTransactionId: normalizedTxId,
        type: "deposit",
        amount,
        currency: WALLET_CURRENCY,
        balanceBefore,
        balanceAfter,
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        flutterwaveTransactionId,
        createdAt: now,
      });

      return {
        alreadyCredited: false,
        walletBalance: balanceAfter,
        balanceBefore,
        balanceAfter,
        ledgerId,
      };
    });
  }

  async function getUserProfile(userId) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const snapshot = await firestore.collection("users").doc(normalizedUserId).get();
    if (!snapshot.exists) return null;

    const data = snapshot.data() ?? {};
    return {
      name: asNonEmptyString(data.name),
      phone: asNonEmptyString(data.phone),
      role: normalizeUserRole(data.role),
    };
  }

  return {
    collectionNames: {
      wallets: WALLET_COLLECTION,
      transactions: WALLET_TRANSACTIONS_COLLECTION,
      ledger: WALLET_LEDGER_COLLECTION,
    },
    walletRef,
    transactionRef,
    ledgerRef,
    getWallet,
    ensureWallet,
    createPendingDeposit,
    setDepositPaymentLink,
    findDepositByTxRef,
    updateDepositConfirmationStatus,
    creditVerifiedDeposit,
    getUserProfile,
    buildWalletDocument,
    buildPendingDepositTransaction,
  };
}

module.exports = {
  WALLET_COLLECTION,
  WALLET_TRANSACTIONS_COLLECTION,
  WALLET_LEDGER_COLLECTION,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  buildWalletDocument,
  buildPendingDepositTransaction,
  createWalletStore,
};
