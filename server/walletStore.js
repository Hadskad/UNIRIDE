const { FieldValue } = require("firebase-admin/firestore");

const firebase = require("./firebase");

const WALLET_COLLECTION = "wallets";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_LEDGER_COLLECTION = "wallet_ledger";
const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";
const WALLET_SECURITY_COLLECTION = "wallet_security";
const PAYMENT_IDEMPOTENCY_COLLECTION = "payment_idempotency";
const DRIVER_BANK_ACCOUNTS_COLLECTION = "driver_bank_accounts";
const WITHDRAWALS_COLLECTION = "withdrawals";
const WITHDRAWAL_IDEMPOTENCY_COLLECTION = "withdrawal_idempotency";
const WITHDRAWAL_DAILY_LIMITS_COLLECTION = "withdrawal_daily_limits";
const WALLET_CURRENCY = "NGN";
const WALLET_PROVIDER_FLUTTERWAVE = "flutterwave";
const DEPOSIT_COMMISSION_RATE_BPS = 1000;
const BASIS_POINTS = 10000;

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

function normalizeClientRequestId(value) {
  const normalized = requireNonEmptyString(value, "clientRequestId");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(normalized)) {
    throw new Error(
      "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens."
    );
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

function normalizeCommissionRateBps(value, fieldName = "commissionRateBps") {
  const rate = Number(value);
  if (!Number.isInteger(rate) || rate < 0 || rate > BASIS_POINTS) {
    throw new Error(`${fieldName} must be an integer between 0 and ${BASIS_POINTS}.`);
  }
  return rate;
}

function calculateDepositCommission(
  amount,
  { commissionRateBps = DEPOSIT_COMMISSION_RATE_BPS } = {}
) {
  const grossAmount = normalizeMoneyAmount(amount, "amount");
  const normalizedRate = normalizeCommissionRateBps(commissionRateBps);
  const commissionAmount = Math.floor((grossAmount * normalizedRate) / BASIS_POINTS);
  const creditedAmount = grossAmount - commissionAmount;

  if (creditedAmount <= 0) {
    throw new Error("creditedAmount must be positive.");
  }

  return {
    grossAmount,
    commissionRateBps: normalizedRate,
    commissionAmount,
    creditedAmount,
    commissionCurrency: WALLET_CURRENCY,
  };
}

function resolveDepositCommission(deposit) {
  const amount = normalizeMoneyAmount(deposit?.amount);
  if (deposit?.commissionRateBps == null) {
    return calculateDepositCommission(amount, { commissionRateBps: 0 });
  }

  return calculateDepositCommission(amount, {
    commissionRateBps: deposit.commissionRateBps,
  });
}

function omitUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined)
  );
}

function buildDriverQrPayload(driverId) {
  return `uniride://pay/driver/${requireNonEmptyString(driverId, "driverId")}`;
}

function getPlateNumberLast4(plateNumber) {
  const normalized = asNonEmptyString(plateNumber);
  if (normalized == null) return null;

  const compact = normalized.replace(/[^A-Za-z0-9]/g, "");
  const safeValue = compact.length > 0 ? compact : normalized.replace(/\s+/g, "");
  if (safeValue.length === 0) return null;

  return safeValue.slice(-4).toUpperCase();
}

function serializeDriverPaymentProfile(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    driverId: data.driverId ?? snapshot.id,
    qrPayload: data.qrPayload ?? buildDriverQrPayload(snapshot.id),
    displayName: data.displayName ?? null,
    vehicleLabel: data.vehicleLabel ?? null,
    plateNumberLast4: data.plateNumberLast4 ?? null,
    photoUrl: data.photoUrl ?? null,
    isActive: data.isActive === true,
    canReceivePayment: data.canReceivePayment === true,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializeWalletSecurity(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    userId: data.userId ?? snapshot.id,
    walletPinHash: data.walletPinHash ?? null,
    walletPinSalt: data.walletPinSalt ?? null,
    walletPinAlgorithm: data.walletPinAlgorithm ?? null,
    walletPinUpdatedAt: data.walletPinUpdatedAt ?? null,
    pinFailedAttempts: Number(data.pinFailedAttempts ?? 0),
    pinLockedUntil: data.pinLockedUntil ?? null,
    pinLastFailedAt: data.pinLastFailedAt ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function buildWalletDocument({ userId, role, timestamp = FieldValue.serverTimestamp() } = {}) {
  const normalizedUserId = requireNonEmptyString(userId, "userId");

  return {
    userId: normalizedUserId,
    role: normalizeUserRole(role),
    currency: WALLET_CURRENCY,
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    totalDeposited: 0,
    totalDepositFees: 0,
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
  const commission = calculateDepositCommission(amount);

  return omitUndefined({
    txId: normalizedTxId,
    userId: normalizedUserId,
    type: "deposit",
    direction: "credit",
    amount: commission.grossAmount,
    grossAmount: commission.grossAmount,
    commissionRateBps: commission.commissionRateBps,
    commissionAmount: commission.commissionAmount,
    creditedAmount: commission.creditedAmount,
    commissionCurrency: commission.commissionCurrency,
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
    pendingWithdrawalBalance: Number(data.pendingWithdrawalBalance ?? 0),
    totalDeposited: Number(data.totalDeposited ?? 0),
    totalDepositFees: Number(data.totalDepositFees ?? 0),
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
    grossAmount: Number(data.grossAmount ?? data.amount ?? 0),
    commissionRateBps:
      data.commissionRateBps == null ? null : Number(data.commissionRateBps),
    commissionAmount:
      data.commissionAmount == null ? null : Number(data.commissionAmount),
    creditedAmount:
      data.creditedAmount == null ? null : Number(data.creditedAmount),
    commissionCurrency: data.commissionCurrency ?? null,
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
    abandonedAt: data.abandonedAt ?? null,
  };
}

function serializeDriverBankAccount(snapshot, { includeSecret = false } = {}) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return omitUndefined({
    bankAccountId: data.bankAccountId ?? snapshot.id,
    userId: data.userId,
    bankName: data.bankName,
    bankCode: data.bankCode,
    accountNumberLast4: data.accountNumberLast4,
    encryptedAccountNumber: includeSecret ? data.encryptedAccountNumber : undefined,
    accountName: data.accountName,
    isVerified: data.isVerified === true,
    isDefault: data.isDefault === true,
    isDeleted: data.isDeleted === true,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    deletedAt: data.deletedAt ?? null,
  });
}

function serializeWithdrawal(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    withdrawalId: data.withdrawalId ?? snapshot.id,
    driverId: data.driverId,
    bankAccountId: data.bankAccountId ?? null,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? WALLET_CURRENCY,
    feeAmount: Number(data.feeAmount ?? 0),
    netAmount: Number(data.netAmount ?? data.amount ?? 0),
    status: data.status,
    bankCode: data.bankCode ?? null,
    bankName: data.bankName ?? null,
    accountNumberLast4: data.accountNumberLast4 ?? null,
    accountName: data.accountName ?? null,
    flutterwaveTransferId: data.flutterwaveTransferId ?? null,
    flutterwaveReference: data.flutterwaveReference ?? null,
    flutterwaveStatus: data.flutterwaveStatus ?? null,
    idempotencyKey: data.idempotencyKey ?? null,
    clientRequestId: data.clientRequestId ?? null,
    failureReason: data.failureReason ?? null,
    reviewReason: data.reviewReason ?? null,
    retryCount: Number(data.retryCount ?? 0),
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    sentToFlutterwaveAt: data.sentToFlutterwaveAt ?? null,
    completedAt: data.completedAt ?? null,
    reversedAt: data.reversedAt ?? null,
  };
}

function createWalletStore({ firestore = firebase.firestore() } = {}) {
  const wallets = firestore.collection(WALLET_COLLECTION);
  const transactions = firestore.collection(WALLET_TRANSACTIONS_COLLECTION);
  const ledger = firestore.collection(WALLET_LEDGER_COLLECTION);
  const driverPaymentProfiles = firestore.collection(DRIVER_PAYMENT_PROFILES_COLLECTION);
  const walletSecurity = firestore.collection(WALLET_SECURITY_COLLECTION);
  const paymentIdempotency = firestore.collection(PAYMENT_IDEMPOTENCY_COLLECTION);
  const driverBankAccounts = firestore.collection(DRIVER_BANK_ACCOUNTS_COLLECTION);
  const withdrawals = firestore.collection(WITHDRAWALS_COLLECTION);
  const withdrawalIdempotency = firestore.collection(WITHDRAWAL_IDEMPOTENCY_COLLECTION);
  const withdrawalDailyLimits = firestore.collection(WITHDRAWAL_DAILY_LIMITS_COLLECTION);

  function walletRef(userId) {
    return wallets.doc(requireNonEmptyString(userId, "userId"));
  }

  function transactionRef(txId) {
    return transactions.doc(requireNonEmptyString(txId, "txId"));
  }

  function ledgerRef(ledgerId) {
    return ledger.doc(requireNonEmptyString(ledgerId, "ledgerId"));
  }

  function driverPaymentProfileRef(driverId) {
    return driverPaymentProfiles.doc(requireNonEmptyString(driverId, "driverId"));
  }

  function walletSecurityRef(userId) {
    return walletSecurity.doc(requireNonEmptyString(userId, "userId"));
  }

  function paymentIdempotencyRef({ userId, clientRequestId } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    return paymentIdempotency.doc(`${normalizedUserId}_${normalizedClientRequestId}`);
  }

  function driverBankAccountRef(bankAccountId) {
    return driverBankAccounts.doc(requireNonEmptyString(bankAccountId, "bankAccountId"));
  }

  function withdrawalRef(withdrawalId) {
    return withdrawals.doc(requireNonEmptyString(withdrawalId, "withdrawalId"));
  }

  function withdrawalIdempotencyRef({ driverId, clientRequestId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    return withdrawalIdempotency.doc(`${normalizedDriverId}_${normalizedClientRequestId}`);
  }

  function withdrawalDailyLimitRef({ driverId, dayKey } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedDayKey = requireNonEmptyString(dayKey, "dayKey");
    return withdrawalDailyLimits.doc(`${normalizedDriverId}_${normalizedDayKey}`);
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

  async function listPendingDepositsForReconciliation({ olderThan, limit = 25 } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }

    const snapshot = await transactions
      .where("type", "==", "deposit")
      .where("provider", "==", WALLET_PROVIDER_FLUTTERWAVE)
      .where("status", "==", "pending")
      .where("credited", "==", false)
      .where("createdAt", "<=", cutoff)
      .orderBy("createdAt", "asc")
      .limit(safeLimit)
      .get();

    return snapshot.docs.map((doc) => serializeDeposit(doc)).filter(Boolean);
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

  async function markDepositAbandoned({ txId, failureReason } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const reason =
      asNonEmptyString(failureReason) ??
      "Deposit remained pending past the reconciliation window.";
    const depositRef = transactionRef(normalizedTxId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(depositRef);
      if (!snapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const deposit = snapshot.data() ?? {};
      if (deposit.type !== "deposit" || deposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit transaction.");
      }

      const currentStatus = deposit.status ?? null;
      const credited = deposit.credited === true;
      if (credited || currentStatus === "successful") {
        return {
          abandoned: false,
          txId: normalizedTxId,
          status: currentStatus,
          credited,
          reason: "already_finalized",
        };
      }

      if (currentStatus !== "pending") {
        return {
          abandoned: false,
          txId: normalizedTxId,
          status: currentStatus,
          credited,
          reason: "not_pending",
        };
      }

      const now = FieldValue.serverTimestamp();
      transaction.update(depositRef, {
        status: "abandoned",
        credited: false,
        failureReason: reason,
        failedAt: now,
        abandonedAt: now,
        updatedAt: now,
      });

      return {
        abandoned: true,
        txId: normalizedTxId,
        status: "abandoned",
        credited: false,
      };
    });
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
      const commission = resolveDepositCommission(freshDeposit);
      const {
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
      } = commission;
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
      const totalDepositFeesBefore = Number(walletData.totalDepositFees ?? 0);
      const balanceAfter = balanceBefore + creditedAmount;
      const totalDepositedAfter = totalDepositedBefore + grossAmount;
      const totalDepositFeesAfter = totalDepositFeesBefore + commissionAmount;
      const now = FieldValue.serverTimestamp();

      if (walletSnapshot.exists) {
        transaction.set(
          walletDocumentRef,
          {
            availableBalance: balanceAfter,
            totalDeposited: totalDepositedAfter,
            totalDepositFees: totalDepositFeesAfter,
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
          totalDepositFees: totalDepositFeesAfter,
        });
      }

      transaction.update(depositRef, {
        status: "successful",
        credited: true,
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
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
        amount: creditedAmount,
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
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
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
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
      plateNumber: asNonEmptyString(data.plateNumber),
      vehicleLabel: asNonEmptyString(data.vehicleLabel),
      photoUrl: asNonEmptyString(data.photoUrl),
    };
  }

  async function getDriverPaymentProfile(driverId) {
    const snapshot = await driverPaymentProfileRef(driverId).get();
    return serializeDriverPaymentProfile(snapshot);
  }

  async function ensureDriverPaymentProfile({
    driverId,
    displayName,
    vehicleLabel = null,
    plateNumber = null,
    photoUrl = null,
  } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedDisplayName = requireNonEmptyString(displayName, "displayName");
    const ref = driverPaymentProfileRef(normalizedDriverId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const now = FieldValue.serverTimestamp();
      const baseProfile = omitUndefined({
        driverId: normalizedDriverId,
        qrPayload: buildDriverQrPayload(normalizedDriverId),
        displayName: normalizedDisplayName,
        vehicleLabel: asNonEmptyString(vehicleLabel),
        plateNumberLast4: getPlateNumberLast4(plateNumber),
        photoUrl: asNonEmptyString(photoUrl),
        updatedAt: now,
      });

      if (snapshot.exists) {
        transaction.set(ref, baseProfile, { merge: true });
        return;
      }

      transaction.create(ref, {
        ...baseProfile,
        isActive: true,
        canReceivePayment: true,
        createdAt: now,
      });
    });

    return getDriverPaymentProfile(normalizedDriverId);
  }

  async function createDriverBankAccount({
    bankAccountId,
    driverId,
    bankName,
    bankCode,
    encryptedAccountNumber,
    accountNumberLast4,
    accountName,
    isDefault = true,
  } = {}) {
    const normalizedBankAccountId = requireNonEmptyString(bankAccountId, "bankAccountId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedBankName = requireNonEmptyString(bankName, "bankName");
    const normalizedBankCode = requireNonEmptyString(bankCode, "bankCode");
    const normalizedEncryptedAccountNumber = requireNonEmptyString(
      encryptedAccountNumber,
      "encryptedAccountNumber"
    );
    const normalizedLast4 = requireNonEmptyString(accountNumberLast4, "accountNumberLast4");
    const normalizedAccountName = requireNonEmptyString(accountName, "accountName");
    const ref = driverBankAccountRef(normalizedBankAccountId);

    await firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (existing.exists) {
        const error = new Error("Driver bank account already exists.");
        error.code = "wallet/bank-account-exists";
        throw error;
      }

      const now = FieldValue.serverTimestamp();
      transaction.create(ref, {
        bankAccountId: normalizedBankAccountId,
        userId: normalizedDriverId,
        bankName: normalizedBankName,
        bankCode: normalizedBankCode,
        encryptedAccountNumber: normalizedEncryptedAccountNumber,
        accountNumberLast4: normalizedLast4,
        accountName: normalizedAccountName,
        isVerified: true,
        isDefault: isDefault === true,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    });

    return getDriverBankAccount({
      driverId: normalizedDriverId,
      bankAccountId: normalizedBankAccountId,
    });
  }

  async function getDriverBankAccount({
    driverId,
    bankAccountId,
    includeSecret = false,
  } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await driverBankAccountRef(bankAccountId).get();
    const account = serializeDriverBankAccount(snapshot, { includeSecret });
    if (!account || account.userId !== normalizedDriverId || account.isDeleted) {
      return null;
    }
    return account;
  }

  async function listDriverBankAccounts(driverId) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await driverBankAccounts
      .where("userId", "==", normalizedDriverId)
      .where("isDeleted", "==", false)
      .get();
    return snapshot.docs
      .map((doc) => serializeDriverBankAccount(doc))
      .filter((account) => account && account.userId === normalizedDriverId);
  }

  async function deleteDriverBankAccount({ driverId, bankAccountId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const ref = driverBankAccountRef(bankAccountId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const account = serializeDriverBankAccount(snapshot);
      if (!account || account.userId !== normalizedDriverId || account.isDeleted) {
        const error = new Error("Driver bank account not found.");
        error.code = "wallet/bank-account-not-found";
        throw error;
      }

      transaction.set(
        ref,
        {
          isDeleted: true,
          isVerified: false,
          isDefault: false,
          deletedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return { deleted: true, bankAccountId: account.bankAccountId };
    });
  }

  async function findWithdrawalByReference(flutterwaveReference) {
    const reference = requireNonEmptyString(flutterwaveReference, "flutterwaveReference");
    const snapshot = await withdrawals
      .where("flutterwaveReference", "==", reference)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    return serializeWithdrawal(snapshot.docs[0]);
  }

  async function listWithdrawalsForDriver({ driverId, limit = 25 } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const snapshot = await withdrawals
      .where("driverId", "==", normalizedDriverId)
      .orderBy("createdAt", "desc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function listAdminWithdrawals({ limit = 50, status = null } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 50;
    let query = withdrawals;
    const normalizedStatus = asNonEmptyString(status);
    if (normalizedStatus != null) {
      query = query.where("status", "==", normalizedStatus);
    }
    const snapshot = await query.orderBy("createdAt", "desc").limit(safeLimit).get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function getWithdrawalForDriver({ driverId, withdrawalId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await withdrawalRef(withdrawalId).get();
    const withdrawal = serializeWithdrawal(snapshot);
    if (!withdrawal || withdrawal.driverId !== normalizedDriverId) return null;
    return withdrawal;
  }

  async function getWithdrawalForAdmin(withdrawalId) {
    const snapshot = await withdrawalRef(withdrawalId).get();
    return serializeWithdrawal(snapshot);
  }

  async function lockWithdrawalRequest({
    withdrawalId,
    driverId,
    bankAccountId,
    amount,
    clientRequestId,
    flutterwaveReference,
    idempotencyKey,
    dayKey,
    dailyLimitAmount,
    feeAmount = 0,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedBankAccountId = requireNonEmptyString(bankAccountId, "bankAccountId");
    const normalizedAmount = normalizeMoneyAmount(amount);
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const normalizedFlutterwaveReference = requireNonEmptyString(
      flutterwaveReference,
      "flutterwaveReference"
    );
    const normalizedIdempotencyKey = requireNonEmptyString(
      idempotencyKey,
      "idempotencyKey"
    );
    const normalizedDayKey = requireNonEmptyString(dayKey, "dayKey");
    const normalizedFeeAmount = Number(feeAmount);
    if (
      !Number.isInteger(normalizedFeeAmount) ||
      normalizedFeeAmount < 0 ||
      normalizedFeeAmount >= normalizedAmount
    ) {
      throw new Error("feeAmount must be a non-negative integer below amount.");
    }
    const dailyLimit = normalizeMoneyAmount(dailyLimitAmount, "dailyLimitAmount");
    const netAmount = normalizedAmount - normalizedFeeAmount;
    const walletDocumentRef = walletRef(normalizedDriverId);
    const bankRef = driverBankAccountRef(normalizedBankAccountId);
    const profileRef = driverPaymentProfileRef(normalizedDriverId);
    const withdrawalDocumentRef = withdrawalRef(normalizedWithdrawalId);
    const ledgerDocumentRef = ledgerRef(`ledger_${normalizedWithdrawalId}_lock`);
    const idempotencyRef = withdrawalIdempotencyRef({
      driverId: normalizedDriverId,
      clientRequestId: normalizedClientRequestId,
    });
    const dailyRef = withdrawalDailyLimitRef({
      driverId: normalizedDriverId,
      dayKey: normalizedDayKey,
    });

    return firestore.runTransaction(async (transaction) => {
      const idempotencySnapshot = await transaction.get(idempotencyRef);
      if (idempotencySnapshot.exists) {
        const idem = idempotencySnapshot.data() ?? {};
        if (
          idem.driverId !== normalizedDriverId ||
          idem.bankAccountId !== normalizedBankAccountId ||
          Number(idem.amount) !== normalizedAmount
        ) {
          const error = new Error("Withdrawal request conflicts with a previous request.");
          error.code = "wallet/withdrawal-idempotency-conflict";
          throw error;
        }
        const existingWithdrawal = await transaction.get(
          withdrawalRef(idem.withdrawalId)
        );
        return {
          idempotent: true,
          withdrawal: serializeWithdrawal(existingWithdrawal),
          bankAccount: null,
        };
      }

      const [walletSnapshot, bankSnapshot, profileSnapshot, dailySnapshot] =
        await Promise.all([
          transaction.get(walletDocumentRef),
          transaction.get(bankRef),
          transaction.get(profileRef),
          transaction.get(dailyRef),
        ]);

      const bankAccount = serializeDriverBankAccount(bankSnapshot, {
        includeSecret: true,
      });
      if (
        !bankAccount ||
        bankAccount.userId !== normalizedDriverId ||
        bankAccount.isVerified !== true ||
        bankAccount.isDeleted === true
      ) {
        const error = new Error("Verified bank account not found.");
        error.code = "wallet/bank-account-not-verified";
        throw error;
      }

      const driverProfile = serializeDriverPaymentProfile(profileSnapshot);
      if (
        !driverProfile ||
        driverProfile.isActive !== true ||
        driverProfile.canReceivePayment !== true
      ) {
        const error = new Error("Driver account is not active for withdrawals.");
        error.code = "wallet/driver-withdrawal-disabled";
        throw error;
      }

      if (!walletSnapshot.exists) {
        const error = new Error("Driver wallet not found.");
        error.code = "wallet/driver-wallet-not-found";
        throw error;
      }

      const walletData = walletSnapshot.data() ?? {};
      const availableBefore = Number(walletData.availableBalance ?? 0);
      const pendingBefore = Number(walletData.pendingWithdrawalBalance ?? 0);
      if (
        !Number.isFinite(availableBefore) ||
        !Number.isFinite(pendingBefore) ||
        availableBefore < 0 ||
        pendingBefore < 0
      ) {
        const error = new Error("Driver wallet balance requires review.");
        error.code = "wallet/negative-balance";
        throw error;
      }
      if (availableBefore < normalizedAmount) {
        const error = new Error("Insufficient wallet balance.");
        error.code = "wallet/insufficient-balance";
        throw error;
      }

      const dailyData = dailySnapshot.exists ? dailySnapshot.data() ?? {} : {};
      const dailyTotalBefore = Number(dailyData.amount ?? 0);
      if (!Number.isFinite(dailyTotalBefore) || dailyTotalBefore < 0) {
        const error = new Error("Withdrawal daily limit record requires review.");
        error.code = "wallet/daily-limit-invalid";
        throw error;
      }
      if (dailyTotalBefore + normalizedAmount > dailyLimit) {
        const error = new Error("Daily withdrawal limit exceeded.");
        error.code = "wallet/daily-withdrawal-limit";
        throw error;
      }

      const now = FieldValue.serverTimestamp();
      const availableAfter = availableBefore - normalizedAmount;
      const pendingAfter = pendingBefore + normalizedAmount;

      transaction.set(
        walletDocumentRef,
        {
          availableBalance: availableAfter,
          pendingWithdrawalBalance: pendingAfter,
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );

      const withdrawalDocument = {
        withdrawalId: normalizedWithdrawalId,
        driverId: normalizedDriverId,
        bankAccountId: normalizedBankAccountId,
        amount: normalizedAmount,
        currency: WALLET_CURRENCY,
        feeAmount: normalizedFeeAmount,
        netAmount,
        status: "processing",
        bankCode: bankAccount.bankCode,
        bankName: bankAccount.bankName,
        accountNumberLast4: bankAccount.accountNumberLast4,
        accountName: bankAccount.accountName,
        flutterwaveTransferId: null,
        flutterwaveReference: normalizedFlutterwaveReference,
        flutterwaveStatus: null,
        idempotencyKey: normalizedIdempotencyKey,
        clientRequestId: normalizedClientRequestId,
        failureReason: null,
        reviewReason: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
        sentToFlutterwaveAt: null,
        completedAt: null,
        reversedAt: null,
      };
      transaction.create(withdrawalDocumentRef, withdrawalDocument);

      transaction.create(ledgerDocumentRef, {
        ledgerId: ledgerDocumentRef.path.split("/").pop(),
        userId: normalizedDriverId,
        withdrawalId: normalizedWithdrawalId,
        type: "withdrawal_lock",
        direction: "debit_available",
        amount: normalizedAmount,
        currency: WALLET_CURRENCY,
        balanceBefore: availableBefore,
        balanceAfter: availableAfter,
        pendingWithdrawalBefore: pendingBefore,
        pendingWithdrawalAfter: pendingAfter,
        createdAt: now,
      });

      transaction.create(idempotencyRef, {
        driverId: normalizedDriverId,
        clientRequestId: normalizedClientRequestId,
        withdrawalId: normalizedWithdrawalId,
        bankAccountId: normalizedBankAccountId,
        amount: normalizedAmount,
        createdAt: now,
      });

      transaction.set(
        dailyRef,
        {
          driverId: normalizedDriverId,
          dayKey: normalizedDayKey,
          amount: dailyTotalBefore + normalizedAmount,
          updatedAt: now,
          createdAt: dailySnapshot.exists ? dailyData.createdAt ?? now : now,
        },
        { merge: true }
      );

      return {
        idempotent: false,
        withdrawal: serializeWithdrawal({
          id: normalizedWithdrawalId,
          exists: true,
          data: () => withdrawalDocument,
        }),
        bankAccount,
      };
    });
  }

  async function setWithdrawalTransferDispatch({
    withdrawalId,
    driverId,
    flutterwaveTransferId = null,
    flutterwaveStatus = null,
    providerResponse = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const ref = withdrawalRef(normalizedWithdrawalId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal || withdrawal.driverId !== normalizedDriverId) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      if (withdrawal.status !== "processing") {
        return { updated: false, withdrawal };
      }

      transaction.set(
        ref,
        omitUndefined({
          flutterwaveTransferId: asNonEmptyString(flutterwaveTransferId),
          flutterwaveStatus: asNonEmptyString(flutterwaveStatus),
          flutterwaveDispatchResponse: providerResponse ?? undefined,
          sentToFlutterwaveAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return { updated: true, withdrawal };
    });
  }

  async function markWithdrawalReview({
    withdrawalId,
    reason,
    status = "review_required",
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const ref = withdrawalRef(normalizedWithdrawalId);
    await ref.update({
      status,
      reviewReason: asNonEmptyString(reason) ?? "Withdrawal requires review.",
      updatedAt: FieldValue.serverTimestamp(),
    });
    const snapshot = await ref.get();
    return serializeWithdrawal(snapshot);
  }

  async function finalizeWithdrawal({
    withdrawalId,
    flutterwaveReference,
    providerStatus,
    providerTransferId = null,
    amount,
    currency,
    failureReason = null,
  } = {}) {
    const normalizedWithdrawalId =
      asNonEmptyString(withdrawalId) ??
      (await findWithdrawalByReference(flutterwaveReference))?.withdrawalId;
    if (normalizedWithdrawalId == null) {
      const error = new Error("Withdrawal not found.");
      error.code = "wallet/withdrawal-not-found";
      throw error;
    }
    const normalizedProviderStatus = requireNonEmptyString(
      providerStatus,
      "providerStatus"
    ).toLowerCase();
    const successful = ["successful", "success", "completed", "complete"].includes(
      normalizedProviderStatus
    );
    const failed = ["failed", "failure", "cancelled", "canceled", "reversed"].includes(
      normalizedProviderStatus
    );
    if (!successful && !failed) {
      return markWithdrawalReview({
        withdrawalId: normalizedWithdrawalId,
        reason: `Unsupported provider transfer status: ${providerStatus}.`,
      });
    }

    const ref = withdrawalRef(normalizedWithdrawalId);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      if (["successful", "failed", "reversed"].includes(withdrawal.status)) {
        return {
          alreadyFinalized: true,
          withdrawal,
        };
      }

      const providerAmount = amount == null ? withdrawal.amount : Number(amount);
      const providerCurrency = asNonEmptyString(currency) ?? withdrawal.currency;
      if (
        Number(providerAmount) !== withdrawal.amount ||
        providerCurrency !== WALLET_CURRENCY ||
        (flutterwaveReference &&
          withdrawal.flutterwaveReference !== asNonEmptyString(flutterwaveReference))
      ) {
        transaction.set(
          ref,
          {
            status: "review_required",
            reviewReason: "Provider transfer details did not match withdrawal.",
            flutterwaveStatus: providerStatus,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return {
          alreadyFinalized: false,
          withdrawal: { ...withdrawal, status: "review_required" },
        };
      }

      const walletDocumentRef = walletRef(withdrawal.driverId);
      const walletSnapshot = await transaction.get(walletDocumentRef);
      if (!walletSnapshot.exists) {
        const error = new Error("Driver wallet not found.");
        error.code = "wallet/driver-wallet-not-found";
        throw error;
      }
      const walletData = walletSnapshot.data() ?? {};
      const availableBefore = Number(walletData.availableBalance ?? 0);
      const pendingBefore = Number(walletData.pendingWithdrawalBalance ?? 0);
      if (!Number.isFinite(pendingBefore) || pendingBefore < withdrawal.amount) {
        transaction.set(
          ref,
          {
            status: "review_required",
            reviewReason: "Pending withdrawal balance is below withdrawal amount.",
            flutterwaveStatus: providerStatus,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return {
          alreadyFinalized: false,
          withdrawal: { ...withdrawal, status: "review_required" },
        };
      }

      const now = FieldValue.serverTimestamp();
      const nextStatus = successful ? "successful" : "failed";
      const pendingAfter = pendingBefore - withdrawal.amount;
      const availableAfter = successful ? availableBefore : availableBefore + withdrawal.amount;
      const ledgerType = successful ? "withdrawal_success" : "withdrawal_reversal";
      const ledgerDirection = successful ? "release_pending" : "credit_available";
      const ledgerDocumentRef = ledgerRef(`ledger_${normalizedWithdrawalId}_${ledgerType}`);

      transaction.set(
        walletDocumentRef,
        {
          availableBalance: availableAfter,
          pendingWithdrawalBalance: pendingAfter,
          totalWithdrawn: successful
            ? Number(walletData.totalWithdrawn ?? 0) + withdrawal.netAmount
            : Number(walletData.totalWithdrawn ?? 0),
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );

      transaction.set(
        ref,
        omitUndefined({
          status: nextStatus,
          flutterwaveStatus: providerStatus,
          flutterwaveTransferId:
            asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
          failureReason: successful
            ? null
            : asNonEmptyString(failureReason) ?? "Flutterwave transfer failed.",
          completedAt: now,
          reversedAt: successful ? null : now,
          updatedAt: now,
        }),
        { merge: true }
      );

      transaction.create(ledgerDocumentRef, {
        ledgerId: ledgerDocumentRef.path.split("/").pop(),
        userId: withdrawal.driverId,
        withdrawalId: normalizedWithdrawalId,
        type: ledgerType,
        direction: ledgerDirection,
        amount: withdrawal.amount,
        currency: WALLET_CURRENCY,
        availableBalanceBefore: availableBefore,
        availableBalanceAfter: availableAfter,
        pendingWithdrawalBefore: pendingBefore,
        pendingWithdrawalAfter: pendingAfter,
        createdAt: now,
      });

      return {
        alreadyFinalized: false,
        withdrawal: { ...withdrawal, status: nextStatus },
      };
    });
  }

  async function listProcessingWithdrawalsForReconciliation({
    olderThan,
    limit = 25,
  } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }
    const snapshot = await withdrawals
      .where("status", "==", "processing")
      .where("createdAt", "<=", cutoff)
      .orderBy("createdAt", "asc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function prepareWithdrawalRetry({
    withdrawalId,
    flutterwaveReference,
    idempotencyKey,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedReference = requireNonEmptyString(
      flutterwaveReference,
      "flutterwaveReference"
    );
    const normalizedIdempotencyKey = requireNonEmptyString(
      idempotencyKey,
      "idempotencyKey"
    );
    const ref = withdrawalRef(normalizedWithdrawalId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      if (!["processing", "review_required"].includes(withdrawal.status)) {
        const error = new Error("Withdrawal cannot be retried.");
        error.code = "wallet/withdrawal-not-retryable";
        throw error;
      }
      transaction.set(
        ref,
        {
          status: "processing",
          flutterwaveReference: normalizedReference,
          idempotencyKey: normalizedIdempotencyKey,
          flutterwaveTransferId: null,
          flutterwaveStatus: null,
          failureReason: null,
          reviewReason: null,
          retryCount: withdrawal.retryCount + 1,
          sentToFlutterwaveAt: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { ...withdrawal, flutterwaveReference: normalizedReference };
    });
  }

  async function getWalletSecurity(userId) {
    const snapshot = await walletSecurityRef(userId).get();
    return serializeWalletSecurity(snapshot);
  }

  async function setWalletPin({
    userId,
    walletPinHash,
    walletPinSalt,
    walletPinAlgorithm,
  } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedHash = requireNonEmptyString(walletPinHash, "walletPinHash");
    const normalizedSalt = requireNonEmptyString(walletPinSalt, "walletPinSalt");
    const normalizedAlgorithm = requireNonEmptyString(
      walletPinAlgorithm,
      "walletPinAlgorithm"
    );
    const ref = walletSecurityRef(normalizedUserId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          userId: normalizedUserId,
          walletPinHash: normalizedHash,
          walletPinSalt: normalizedSalt,
          walletPinAlgorithm: normalizedAlgorithm,
          walletPinUpdatedAt: now,
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          pinLastFailedAt: null,
          updatedAt: now,
          ...(snapshot.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      );
    });

    return getWalletSecurity(normalizedUserId);
  }

  async function recordWalletPinFailure({
    userId,
    maxAttempts,
    lockDurationMs,
    nowMs = Date.now(),
  } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedMaxAttempts = Number(maxAttempts);
    const normalizedLockDurationMs = Number(lockDurationMs);
    if (!Number.isInteger(normalizedMaxAttempts) || normalizedMaxAttempts <= 0) {
      throw new Error("maxAttempts must be a positive integer.");
    }
    if (
      !Number.isFinite(normalizedLockDurationMs) ||
      normalizedLockDurationMs <= 0
    ) {
      throw new Error("lockDurationMs must be a positive number.");
    }

    const ref = walletSecurityRef(normalizedUserId);
    let nextSecurity = null;
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) {
        const error = new Error("Wallet PIN security record not found.");
        error.code = "wallet/security-not-found";
        throw error;
      }

      const data = snapshot.data() ?? {};
      const failedAttempts = Math.max(0, Number(data.pinFailedAttempts ?? 0)) + 1;
      const locked = failedAttempts >= normalizedMaxAttempts;
      const lockUntil = locked
        ? new Date(Number(nowMs) + normalizedLockDurationMs)
        : null;
      const update = {
        pinFailedAttempts: failedAttempts,
        pinLastFailedAt: FieldValue.serverTimestamp(),
        pinLockedUntil: lockUntil,
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.set(ref, update, { merge: true });
      nextSecurity = serializeWalletSecurity({
        id: normalizedUserId,
        exists: true,
        data() {
          return { ...data, ...update };
        },
      });
    });

    return nextSecurity;
  }

  async function resetWalletPinFailures(userId) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const ref = walletSecurityRef(normalizedUserId);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      transaction.set(
        ref,
        {
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          pinLastFailedAt: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });

    return getWalletSecurity(normalizedUserId);
  }

  async function payDriverWithWallet({
    txId,
    studentId,
    driverId,
    amount,
    clientRequestId,
    commissionAmount = 0,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const normalizedAmount = normalizeMoneyAmount(amount);
    const normalizedCommissionAmount = Number(commissionAmount);
    if (
      !Number.isInteger(normalizedCommissionAmount) ||
      normalizedCommissionAmount < 0 ||
      normalizedCommissionAmount >= normalizedAmount
    ) {
      throw new Error("commissionAmount must be a non-negative integer below amount.");
    }

    if (normalizedStudentId === normalizedDriverId) {
      const error = new Error("Student cannot pay self.");
      error.code = "wallet/self-payment";
      throw error;
    }

    const driverAmount = normalizedAmount - normalizedCommissionAmount;
    const studentWalletRef = walletRef(normalizedStudentId);
    const driverWalletRef = walletRef(normalizedDriverId);
    const driverProfileRef = driverPaymentProfileRef(normalizedDriverId);
    const transactionDocumentRef = transactionRef(normalizedTxId);
    const studentLedgerRef = ledgerRef(`ledger_${normalizedTxId}_student`);
    const driverLedgerRef = ledgerRef(`ledger_${normalizedTxId}_driver`);
    const idempotencyRef = paymentIdempotencyRef({
      userId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });

    return firestore.runTransaction(async (transaction) => {
      const idempotencySnapshot = await transaction.get(idempotencyRef);
      if (idempotencySnapshot.exists) {
        const idempotency = idempotencySnapshot.data() ?? {};
        if (
          idempotency.userId !== normalizedStudentId ||
          idempotency.driverId !== normalizedDriverId ||
          Number(idempotency.amount) !== normalizedAmount
        ) {
          const error = new Error("Payment request conflicts with a previous request.");
          error.code = "wallet/idempotency-conflict";
          throw error;
        }

        return {
          idempotent: true,
          txId: idempotency.transactionId,
          amount: Number(idempotency.amount),
          driverAmount: Number(idempotency.driverAmount ?? idempotency.amount),
          commissionAmount: Number(idempotency.commissionAmount ?? 0),
          walletBalance: Number(idempotency.walletBalanceAfter ?? 0),
        };
      }

      const [
        studentWalletSnapshot,
        driverWalletSnapshot,
        driverProfileSnapshot,
      ] = await Promise.all([
        transaction.get(studentWalletRef),
        transaction.get(driverWalletRef),
        transaction.get(driverProfileRef),
      ]);

      if (!studentWalletSnapshot.exists) {
        const error = new Error("Student wallet not found.");
        error.code = "wallet/student-wallet-not-found";
        throw error;
      }

      if (!driverProfileSnapshot.exists) {
        const error = new Error("Driver payment profile not found.");
        error.code = "wallet/driver-not-found";
        throw error;
      }

      const driverProfile = serializeDriverPaymentProfile(driverProfileSnapshot);
      if (
        !driverProfile ||
        driverProfile.isActive !== true ||
        driverProfile.canReceivePayment !== true
      ) {
        const error = new Error("Driver cannot receive payment.");
        error.code = "wallet/driver-payment-disabled";
        throw error;
      }

      const studentWallet = studentWalletSnapshot.data() ?? {};
      const studentBalanceBefore = Number(studentWallet.availableBalance ?? 0);
      if (!Number.isFinite(studentBalanceBefore) || studentBalanceBefore < normalizedAmount) {
        const error = new Error("Insufficient wallet balance.");
        error.code = "wallet/insufficient-balance";
        throw error;
      }

      const driverWallet = driverWalletSnapshot.exists
        ? driverWalletSnapshot.data() ?? {}
        : {};
      const driverBalanceBefore = Number(driverWallet.availableBalance ?? 0);
      const studentBalanceAfter = studentBalanceBefore - normalizedAmount;
      const driverBalanceAfter = driverBalanceBefore + driverAmount;
      const now = FieldValue.serverTimestamp();

      transaction.create(transactionDocumentRef, {
        txId: normalizedTxId,
        userId: normalizedStudentId,
        type: "permanent_qr_payment",
        direction: "debit",
        fromUserId: normalizedStudentId,
        toUserId: normalizedDriverId,
        amount: normalizedAmount,
        currency: WALLET_CURRENCY,
        commissionAmount: normalizedCommissionAmount,
        driverAmount,
        status: "successful",
        source: "driver_permanent_qr",
        clientRequestId: normalizedClientRequestId,
        createdAt: now,
        updatedAt: now,
      });

      transaction.set(
        studentWalletRef,
        {
          availableBalance: studentBalanceAfter,
          totalSpent: Number(studentWallet.totalSpent ?? 0) + normalizedAmount,
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );

      if (driverWalletSnapshot.exists) {
        transaction.set(
          driverWalletRef,
          {
            availableBalance: driverBalanceAfter,
            totalReceived: Number(driverWallet.totalReceived ?? 0) + driverAmount,
            currency: WALLET_CURRENCY,
            updatedAt: now,
          },
          { merge: true }
        );
      } else {
        transaction.create(driverWalletRef, {
          ...buildWalletDocument({
            userId: normalizedDriverId,
            role: "rider",
            timestamp: now,
          }),
          availableBalance: driverBalanceAfter,
          totalReceived: driverAmount,
        });
      }

      transaction.create(studentLedgerRef, {
        ledgerId: studentLedgerRef.path.split("/").pop(),
        userId: normalizedStudentId,
        walletTransactionId: normalizedTxId,
        transactionId: normalizedTxId,
        direction: "debit",
        type: "qr_payment_sent",
        amount: normalizedAmount,
        currency: WALLET_CURRENCY,
        balanceBefore: studentBalanceBefore,
        balanceAfter: studentBalanceAfter,
        counterpartyUserId: normalizedDriverId,
        source: "driver_permanent_qr",
        createdAt: now,
      });

      transaction.create(driverLedgerRef, {
        ledgerId: driverLedgerRef.path.split("/").pop(),
        userId: normalizedDriverId,
        walletTransactionId: normalizedTxId,
        transactionId: normalizedTxId,
        direction: "credit",
        type: "qr_payment_received",
        amount: driverAmount,
        grossAmount: normalizedAmount,
        commissionAmount: normalizedCommissionAmount,
        currency: WALLET_CURRENCY,
        balanceBefore: driverBalanceBefore,
        balanceAfter: driverBalanceAfter,
        counterpartyUserId: normalizedStudentId,
        source: "driver_permanent_qr",
        createdAt: now,
      });

      transaction.create(idempotencyRef, {
        userId: normalizedStudentId,
        clientRequestId: normalizedClientRequestId,
        transactionId: normalizedTxId,
        driverId: normalizedDriverId,
        amount: normalizedAmount,
        driverAmount,
        commissionAmount: normalizedCommissionAmount,
        walletBalanceAfter: studentBalanceAfter,
        createdAt: now,
      });

      return {
        idempotent: false,
        txId: normalizedTxId,
        amount: normalizedAmount,
        driverAmount,
        commissionAmount: normalizedCommissionAmount,
        walletBalance: studentBalanceAfter,
      };
    });
  }

  return {
    collectionNames: {
      wallets: WALLET_COLLECTION,
      transactions: WALLET_TRANSACTIONS_COLLECTION,
      ledger: WALLET_LEDGER_COLLECTION,
      driverPaymentProfiles: DRIVER_PAYMENT_PROFILES_COLLECTION,
      walletSecurity: WALLET_SECURITY_COLLECTION,
      paymentIdempotency: PAYMENT_IDEMPOTENCY_COLLECTION,
      driverBankAccounts: DRIVER_BANK_ACCOUNTS_COLLECTION,
      withdrawals: WITHDRAWALS_COLLECTION,
      withdrawalIdempotency: WITHDRAWAL_IDEMPOTENCY_COLLECTION,
      withdrawalDailyLimits: WITHDRAWAL_DAILY_LIMITS_COLLECTION,
    },
    walletRef,
    transactionRef,
    ledgerRef,
    driverPaymentProfileRef,
    walletSecurityRef,
    paymentIdempotencyRef,
    driverBankAccountRef,
    withdrawalRef,
    withdrawalIdempotencyRef,
    withdrawalDailyLimitRef,
    getWallet,
    ensureWallet,
    createPendingDeposit,
    setDepositPaymentLink,
    findDepositByTxRef,
    listPendingDepositsForReconciliation,
    updateDepositConfirmationStatus,
    markDepositAbandoned,
    creditVerifiedDeposit,
    getUserProfile,
    getDriverPaymentProfile,
    ensureDriverPaymentProfile,
    createDriverBankAccount,
    getDriverBankAccount,
    listDriverBankAccounts,
    deleteDriverBankAccount,
    findWithdrawalByReference,
    listWithdrawalsForDriver,
    listAdminWithdrawals,
    getWithdrawalForDriver,
    getWithdrawalForAdmin,
    lockWithdrawalRequest,
    setWithdrawalTransferDispatch,
    markWithdrawalReview,
    finalizeWithdrawal,
    listProcessingWithdrawalsForReconciliation,
    prepareWithdrawalRetry,
    getWalletSecurity,
    setWalletPin,
    recordWalletPinFailure,
    resetWalletPinFailures,
    payDriverWithWallet,
    buildWalletDocument,
    buildPendingDepositTransaction,
    calculateDepositCommission,
  };
}

module.exports = {
  WALLET_COLLECTION,
  WALLET_TRANSACTIONS_COLLECTION,
  WALLET_LEDGER_COLLECTION,
  DRIVER_PAYMENT_PROFILES_COLLECTION,
  WALLET_SECURITY_COLLECTION,
  PAYMENT_IDEMPOTENCY_COLLECTION,
  DRIVER_BANK_ACCOUNTS_COLLECTION,
  WITHDRAWALS_COLLECTION,
  WITHDRAWAL_IDEMPOTENCY_COLLECTION,
  WITHDRAWAL_DAILY_LIMITS_COLLECTION,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  DEPOSIT_COMMISSION_RATE_BPS,
  buildDriverQrPayload,
  buildWalletDocument,
  buildPendingDepositTransaction,
  serializeDriverBankAccount,
  serializeWithdrawal,
  calculateDepositCommission,
  createWalletStore,
};
