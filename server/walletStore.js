const { FieldValue } = require("firebase-admin/firestore");

const firebase = require("./firebase");

const WALLET_COLLECTION = "wallets";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_LEDGER_COLLECTION = "wallet_ledger";
const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";
const WALLET_SECURITY_COLLECTION = "wallet_security";
const PAYMENT_IDEMPOTENCY_COLLECTION = "payment_idempotency";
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

function createWalletStore({ firestore = firebase.firestore() } = {}) {
  const wallets = firestore.collection(WALLET_COLLECTION);
  const transactions = firestore.collection(WALLET_TRANSACTIONS_COLLECTION);
  const ledger = firestore.collection(WALLET_LEDGER_COLLECTION);
  const driverPaymentProfiles = firestore.collection(DRIVER_PAYMENT_PROFILES_COLLECTION);
  const walletSecurity = firestore.collection(WALLET_SECURITY_COLLECTION);
  const paymentIdempotency = firestore.collection(PAYMENT_IDEMPOTENCY_COLLECTION);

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
          updatedAt: now,
          ...(snapshot.exists ? {} : { createdAt: now }),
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
    },
    walletRef,
    transactionRef,
    ledgerRef,
    driverPaymentProfileRef,
    walletSecurityRef,
    paymentIdempotencyRef,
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
    getWalletSecurity,
    setWalletPin,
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
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  DEPOSIT_COMMISSION_RATE_BPS,
  buildDriverQrPayload,
  buildWalletDocument,
  buildPendingDepositTransaction,
  calculateDepositCommission,
  createWalletStore,
};
