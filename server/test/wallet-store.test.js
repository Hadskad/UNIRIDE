const test = require("node:test");
const assert = require("node:assert/strict");

const {
  DEPOSIT_COMMISSION_RATE_BPS,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  buildPendingDepositTransaction,
  buildWalletDocument,
  calculateDepositCommission,
  createWalletStore,
} = require("../walletStore");

function createFakeFirestore() {
  const documents = new Map();

  function snapshotFor(path) {
    return {
      id: path.split("/").pop(),
      exists: documents.has(path),
      data() {
        return documents.get(path);
      },
    };
  }

  function refFor(path) {
    return {
      path,
      async get() {
        return snapshotFor(path);
      },
      async update(data) {
        if (!documents.has(path)) {
          throw new Error(`Document does not exist: ${path}`);
        }
        documents.set(path, { ...documents.get(path), ...data });
      },
    };
  }

  function comparable(value) {
    if (value instanceof Date) return value.getTime();
    if (typeof value?.toMillis === "function") return value.toMillis();
    return value;
  }

  function queryFor(collectionName, filters = [], order = null, rowLimit = null) {
    return {
      where(field, op, value) {
        return queryFor(collectionName, [...filters, { field, op, value }], order, rowLimit);
      },
      orderBy(field, direction = "asc") {
        return queryFor(collectionName, filters, { field, direction }, rowLimit);
      },
      limit(limit) {
        return queryFor(collectionName, filters, order, limit);
      },
      async get() {
        let docs = Array.from(documents.entries())
          .filter(([path]) => path.startsWith(`${collectionName}/`))
          .map(([path]) => snapshotFor(path));

        for (const filter of filters) {
          docs = docs.filter((doc) => {
            const data = doc.data() ?? {};
            const left = comparable(data[filter.field]);
            const right = comparable(filter.value);
            if (filter.op === "==") return left === right;
            if (filter.op === "<=") return left <= right;
            throw new Error(`Unsupported fake query operator: ${filter.op}`);
          });
        }

        if (order != null) {
          docs.sort((a, b) => {
            const left = comparable(a.data()?.[order.field]);
            const right = comparable(b.data()?.[order.field]);
            const comparison = left < right ? -1 : left > right ? 1 : 0;
            return order.direction === "desc" ? -comparison : comparison;
          });
        }

        if (rowLimit != null) docs = docs.slice(0, rowLimit);

        return {
          empty: docs.length === 0,
          docs,
        };
      },
    };
  }

  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          return refFor(`${name}/${id}`);
        },
        where(field, op, value) {
          return queryFor(name).where(field, op, value);
        },
      };
    },
    async runTransaction(callback) {
      const transaction = {
        async get(ref) {
          return snapshotFor(ref.path);
        },
        create(ref, data) {
          if (documents.has(ref.path)) {
            throw new Error(`Document already exists: ${ref.path}`);
          }
          documents.set(ref.path, data);
        },
        set(ref, data, options) {
          const existing = documents.get(ref.path) ?? {};
          documents.set(ref.path, options?.merge ? { ...existing, ...data } : data);
        },
        update(ref, data) {
          if (!documents.has(ref.path)) {
            throw new Error(`Document does not exist: ${ref.path}`);
          }
          documents.set(ref.path, { ...documents.get(ref.path), ...data });
        },
      };

      return callback(transaction);
    },
  };
}

test("buildWalletDocument creates the default backend-owned wallet shape", () => {
  const wallet = buildWalletDocument({
    userId: "student_1",
    role: "student",
    timestamp: "server-time",
  });

  assert.deepEqual(wallet, {
    userId: "student_1",
    role: "student",
    currency: WALLET_CURRENCY,
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    totalDeposited: 0,
    totalDepositFees: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: "server-time",
    updatedAt: "server-time",
  });
});

test("calculateDepositCommission charges 10 percent rounded down to whole naira", () => {
  assert.deepEqual(calculateDepositCommission(100), {
    grossAmount: 100,
    commissionRateBps: DEPOSIT_COMMISSION_RATE_BPS,
    commissionAmount: 10,
    creditedAmount: 90,
    commissionCurrency: WALLET_CURRENCY,
  });
  assert.equal(calculateDepositCommission(155).commissionAmount, 15);
  assert.equal(calculateDepositCommission(155).creditedAmount, 140);
  assert.equal(calculateDepositCommission(999).commissionAmount, 99);
  assert.equal(calculateDepositCommission(999).creditedAmount, 900);
});

test("buildPendingDepositTransaction creates the pending Flutterwave deposit shape", () => {
  const deposit = buildPendingDepositTransaction({
    txId: "dep_123",
    userId: "student_1",
    amount: "1500",
    txRef: "UNIRIDE_DEP_student_1_123",
    paymentLink: "https://checkout.flutterwave.com/pay/test",
    source: "wallet_screen",
    timestamp: "server-time",
  });

  assert.deepEqual(deposit, {
    txId: "dep_123",
    userId: "student_1",
    type: "deposit",
    direction: "credit",
    amount: 1500,
    grossAmount: 1500,
    commissionRateBps: 1000,
    commissionAmount: 150,
    creditedAmount: 1350,
    commissionCurrency: WALLET_CURRENCY,
    currency: WALLET_CURRENCY,
    status: "pending",
    credited: false,
    provider: WALLET_PROVIDER_FLUTTERWAVE,
    txRef: "UNIRIDE_DEP_student_1_123",
    flutterwaveTransactionId: null,
    paymentLink: "https://checkout.flutterwave.com/pay/test",
    source: "wallet_screen",
    createdAt: "server-time",
    updatedAt: "server-time",
    verifiedAt: null,
    creditedAt: null,
    failedAt: null,
    failureReason: null,
  });
});

test("buildPendingDepositTransaction rejects invalid money amounts", () => {
  assert.throws(
    () =>
      buildPendingDepositTransaction({
        txId: "dep_123",
        userId: "student_1",
        amount: 0,
        txRef: "UNIRIDE_DEP_student_1_123",
      }),
    /amount must be a positive integer/
  );
});

test("createPendingDeposit creates the wallet and pending deposit atomically", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const deposit = await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const storedDeposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.equal(wallet.userId, "student_1");
  assert.equal(wallet.role, "student");
  assert.equal(wallet.availableBalance, 0);
  assert.equal(deposit.status, "pending");
  assert.equal(deposit.credited, false);
  assert.deepEqual(storedDeposit, deposit);
});

test("setDepositPaymentLink stores the checkout link on the matching pending deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  await store.setDepositPaymentLink({
    txId: "dep_123",
    userId: "student_1",
    txRef: "UNIRIDE_DEP_student_1_123",
    paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
  });

  const storedDeposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.equal(
    storedDeposit.paymentLink,
    "https://checkout.flutterwave.com/v3/hosted/pay/test"
  );
  assert.equal(storedDeposit.txRef, "UNIRIDE_DEP_student_1_123");
  assert.equal(storedDeposit.status, "pending");
});

test("listPendingDepositsForReconciliation returns only stale pending Flutterwave deposits", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const staleCreatedAt = new Date(1_000);
  const freshCreatedAt = new Date(20_000);
  const cutoff = new Date(10_000);

  firestore.documents.set(
    "wallet_transactions/stale",
    buildPendingDepositTransaction({
      txId: "stale",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_stale",
      timestamp: staleCreatedAt,
    })
  );
  firestore.documents.set(
    "wallet_transactions/fresh",
    buildPendingDepositTransaction({
      txId: "fresh",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_fresh",
      timestamp: freshCreatedAt,
    })
  );
  firestore.documents.set("wallet_transactions/successful", {
    ...buildPendingDepositTransaction({
      txId: "successful",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_successful",
      timestamp: staleCreatedAt,
    }),
    status: "successful",
  });
  firestore.documents.set("wallet_transactions/credited", {
    ...buildPendingDepositTransaction({
      txId: "credited",
      userId: "student_1",
      amount: 1000,
      txRef: "UNIRIDE_DEP_student_1_credited",
      timestamp: staleCreatedAt,
    }),
    credited: true,
  });

  const deposits = await store.listPendingDepositsForReconciliation({
    olderThan: cutoff,
    limit: 25,
  });

  assert.deepEqual(
    deposits.map((deposit) => deposit.txId),
    ["stale"]
  );
});

test("markDepositAbandoned keeps the record and moves it to abandoned", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });

  const deposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.deepEqual(result, {
    abandoned: true,
    txId: "dep_123",
    status: "abandoned",
    credited: false,
  });
  assert.equal(deposit.status, "abandoned");
  assert.equal(deposit.credited, false);
  assert.equal(
    deposit.failureReason,
    "Deposit remained pending past the reconciliation window."
  );
  assert.equal(firestore.documents.has("wallet_transactions/dep_123"), true);
});

test("markDepositAbandoned does not overwrite a credited successful deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });
  await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });
  const deposit = firestore.documents.get("wallet_transactions/dep_123");
  const wallet = firestore.documents.get("wallets/student_1");
  const ledgerRows = Array.from(firestore.documents.keys()).filter((key) =>
    key.startsWith("wallet_ledger/")
  );

  assert.deepEqual(result, {
    abandoned: false,
    txId: "dep_123",
    status: "successful",
    credited: true,
    reason: "already_finalized",
  });
  assert.equal(deposit.status, "successful");
  assert.equal(deposit.credited, true);
  assert.equal(wallet.availableBalance, 900);
  assert.deepEqual(ledgerRows, ["wallet_ledger/ledger_dep_123"]);
});

test("markDepositAbandoned does not overwrite a pending credited deposit", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });
  firestore.documents.set("wallet_transactions/dep_123", {
    ...firestore.documents.get("wallet_transactions/dep_123"),
    credited: true,
  });

  const result = await store.markDepositAbandoned({
    txId: "dep_123",
    failureReason: "Deposit remained pending past the reconciliation window.",
  });
  const deposit = firestore.documents.get("wallet_transactions/dep_123");

  assert.deepEqual(result, {
    abandoned: false,
    txId: "dep_123",
    status: "pending",
    credited: true,
    reason: "already_finalized",
  });
  assert.equal(deposit.status, "pending");
  assert.equal(deposit.credited, true);
  assert.equal(deposit.abandonedAt, undefined);
});

test("markDepositAbandoned leaves non-pending deposits unchanged", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  for (const status of ["failed", "review_required", "abandoned"]) {
    firestore.documents.set(`wallet_transactions/${status}`, {
      ...buildPendingDepositTransaction({
        txId: status,
        userId: "student_1",
        amount: 1000,
        txRef: `UNIRIDE_DEP_student_1_${status}`,
        timestamp: "server-time",
      }),
      status,
      failureReason: "existing reason",
    });

    const result = await store.markDepositAbandoned({
      txId: status,
      failureReason: "new reason",
    });
    const deposit = firestore.documents.get(`wallet_transactions/${status}`);

    assert.deepEqual(result, {
      abandoned: false,
      txId: status,
      status,
      credited: false,
      reason: "not_pending",
    });
    assert.equal(deposit.status, status);
    assert.equal(deposit.failureReason, "existing reason");
    assert.equal(deposit.abandonedAt, undefined);
  }
});

test("markDepositAbandoned rejects missing or invalid deposit records", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await assert.rejects(
    () =>
      store.markDepositAbandoned({
        txId: "missing",
        failureReason: "Deposit remained pending past the reconciliation window.",
      }),
    /Deposit transaction not found/
  );

  firestore.documents.set("wallet_transactions/not_a_deposit", {
    txId: "not_a_deposit",
    type: "ride_payment",
    provider: "internal",
    status: "pending",
    credited: false,
  });

  await assert.rejects(
    () =>
      store.markDepositAbandoned({
        txId: "not_a_deposit",
        failureReason: "Deposit remained pending past the reconciliation window.",
      }),
    /Invalid deposit transaction/
  );
});

test("creditVerifiedDeposit updates wallet, marks deposit credited, and creates ledger atomically", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  const result = await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const deposit = firestore.documents.get("wallet_transactions/dep_123");
  const ledger = firestore.documents.get("wallet_ledger/ledger_dep_123");

  assert.equal(result.alreadyCredited, false);
  assert.equal(result.balanceBefore, 0);
  assert.equal(result.balanceAfter, 900);
  assert.equal(result.grossAmount, 1000);
  assert.equal(result.commissionAmount, 100);
  assert.equal(result.creditedAmount, 900);
  assert.equal(wallet.availableBalance, 900);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 100);
  assert.equal(deposit.status, "successful");
  assert.equal(deposit.credited, true);
  assert.equal(deposit.grossAmount, 1000);
  assert.equal(deposit.commissionRateBps, 1000);
  assert.equal(deposit.commissionAmount, 100);
  assert.equal(deposit.creditedAmount, 900);
  assert.equal(deposit.flutterwaveTransactionId, 123456789);
  assert.equal(ledger.userId, "student_1");
  assert.equal(ledger.walletTransactionId, "dep_123");
  assert.equal(ledger.amount, 900);
  assert.equal(ledger.grossAmount, 1000);
  assert.equal(ledger.commissionAmount, 100);
  assert.equal(ledger.creditedAmount, 900);
  assert.equal(ledger.balanceBefore, 0);
  assert.equal(ledger.balanceAfter, 900);
});

test("creditVerifiedDeposit is idempotent for duplicate confirmation calls", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  await store.createPendingDeposit({
    txId: "dep_123",
    userId: "student_1",
    role: "student",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_123",
    source: "wallet_screen",
  });

  await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });
  const second = await store.creditVerifiedDeposit({
    txId: "dep_123",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const ledgerRows = Array.from(firestore.documents.keys()).filter((key) =>
    key.startsWith("wallet_ledger/")
  );

  assert.equal(second.alreadyCredited, true);
  assert.equal(wallet.availableBalance, 900);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 100);
  assert.deepEqual(ledgerRows, ["wallet_ledger/ledger_dep_123"]);
});

test("creditVerifiedDeposit credits legacy pending deposits without retroactive commission", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });
  const legacyDeposit = buildPendingDepositTransaction({
    txId: "dep_legacy",
    userId: "student_1",
    amount: 1000,
    txRef: "UNIRIDE_DEP_student_1_legacy",
    timestamp: "server-time",
  });
  delete legacyDeposit.grossAmount;
  delete legacyDeposit.commissionRateBps;
  delete legacyDeposit.commissionAmount;
  delete legacyDeposit.creditedAmount;
  delete legacyDeposit.commissionCurrency;

  firestore.documents.set("wallet_transactions/dep_legacy", legacyDeposit);

  const result = await store.creditVerifiedDeposit({
    txId: "dep_legacy",
    flutterwaveTransactionId: 123456789,
  });

  const wallet = firestore.documents.get("wallets/student_1");
  const deposit = firestore.documents.get("wallet_transactions/dep_legacy");
  const ledger = firestore.documents.get("wallet_ledger/ledger_dep_legacy");

  assert.equal(result.walletBalance, 1000);
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(wallet.totalDepositFees, 0);
  assert.equal(deposit.commissionRateBps, 0);
  assert.equal(deposit.commissionAmount, 0);
  assert.equal(deposit.creditedAmount, 1000);
  assert.equal(ledger.amount, 1000);
});

test("ensureDriverPaymentProfile stores only safe QR profile metadata", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const profile = await store.ensureDriverPaymentProfile({
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });

  const document = firestore.documents.get("driver_payment_profiles/driver_1");

  assert.equal(profile.driverId, "driver_1");
  assert.equal(profile.qrPayload, "uniride://pay/driver/driver_1");
  assert.equal(profile.displayName, "Ada Driver");
  assert.equal(profile.vehicleLabel, "Toyota Corolla");
  assert.equal(profile.plateNumberLast4, "1234");
  assert.equal(profile.isActive, true);
  assert.equal(profile.canReceivePayment, true);
  assert.equal(document.driverId, "driver_1");
  assert.equal(document.qrPayload, "uniride://pay/driver/driver_1");
  assert.equal(document.plateNumberLast4, "1234");
  assert.equal(Object.hasOwn(document, "phone"), false);
  assert.equal(Object.hasOwn(document, "plateNumber"), false);
  assert.equal(Object.hasOwn(document, "availableBalance"), false);
});

test("ensureDriverPaymentProfile preserves disabled eligibility on existing profiles", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Old Driver",
    vehicleLabel: "Old Car",
    plateNumberLast4: "9999",
    photoUrl: null,
    isActive: false,
    canReceivePayment: false,
    createdAt: "created-time",
    updatedAt: "old-time",
  });

  const profile = await store.ensureDriverPaymentProfile({
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });

  const document = firestore.documents.get("driver_payment_profiles/driver_1");

  assert.equal(profile.displayName, "Ada Driver");
  assert.equal(profile.vehicleLabel, "Toyota Corolla");
  assert.equal(profile.plateNumberLast4, "1234");
  assert.equal(profile.isActive, false);
  assert.equal(profile.canReceivePayment, false);
  assert.equal(document.isActive, false);
  assert.equal(document.canReceivePayment, false);
});

test("wallet PIN security tracks failures, lockout, and reset state", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  const firstSecurity = await store.setWalletPin({
    userId: "student_1",
    walletPinHash: "hash_1",
    walletPinSalt: "salt_1",
    walletPinAlgorithm: "scrypt_v1",
  });
  assert.equal(firstSecurity.pinFailedAttempts, 0);
  assert.equal(firstSecurity.pinLockedUntil, null);

  const failedSecurity = await store.recordWalletPinFailure({
    userId: "student_1",
    maxAttempts: 5,
    lockDurationMs: 15 * 60 * 1000,
    nowMs: 1000,
  });
  assert.equal(failedSecurity.pinFailedAttempts, 1);
  assert.equal(failedSecurity.pinLockedUntil, null);

  firestore.documents.set("wallet_security/student_1", {
    ...firestore.documents.get("wallet_security/student_1"),
    pinFailedAttempts: 4,
  });
  const lockedSecurity = await store.recordWalletPinFailure({
    userId: "student_1",
    maxAttempts: 5,
    lockDurationMs: 15 * 60 * 1000,
    nowMs: 1000,
  });
  assert.equal(lockedSecurity.pinFailedAttempts, 5);
  assert.equal(lockedSecurity.pinLockedUntil.getTime(), 901000);

  const resetSecurity = await store.resetWalletPinFailures("student_1");
  assert.equal(resetSecurity.pinFailedAttempts, 0);
  assert.equal(resetSecurity.pinLockedUntil, null);

  const changedSecurity = await store.setWalletPin({
    userId: "student_1",
    walletPinHash: "hash_2",
    walletPinSalt: "salt_2",
    walletPinAlgorithm: "scrypt_v1",
  });
  assert.equal(changedSecurity.walletPinHash, "hash_2");
  assert.equal(changedSecurity.pinFailedAttempts, 0);
  assert.equal(changedSecurity.pinLockedUntil, null);
});

test("payDriverWithWallet moves QR payment money atomically and records audit rows", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("wallets/student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 1500,
  });
  firestore.documents.set("wallets/driver_1", {
    ...buildWalletDocument({ userId: "driver_1", role: "rider" }),
    availableBalance: 500,
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });

  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_123",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
  });

  const studentWallet = firestore.documents.get("wallets/student_1");
  const driverWallet = firestore.documents.get("wallets/driver_1");
  const payment = firestore.documents.get("wallet_transactions/wtx_qr_123");
  const studentLedger = firestore.documents.get("wallet_ledger/ledger_wtx_qr_123_student");
  const driverLedger = firestore.documents.get("wallet_ledger/ledger_wtx_qr_123_driver");
  const idempotency = firestore.documents.get(
    "payment_idempotency/student_1_qrpay_student_123"
  );

  assert.equal(result.walletBalance, 1200);
  assert.equal(result.driverAmount, 300);
  assert.equal(studentWallet.availableBalance, 1200);
  assert.equal(studentWallet.totalSpent, 300);
  assert.equal(driverWallet.availableBalance, 800);
  assert.equal(driverWallet.totalReceived, 300);
  assert.equal(payment.type, "permanent_qr_payment");
  assert.equal(payment.source, "driver_permanent_qr");
  assert.equal(payment.fromUserId, "student_1");
  assert.equal(payment.toUserId, "driver_1");
  assert.equal(payment.amount, 300);
  assert.equal(payment.driverAmount, 300);
  assert.equal(payment.commissionAmount, 0);
  assert.equal(studentLedger.direction, "debit");
  assert.equal(studentLedger.type, "qr_payment_sent");
  assert.equal(driverLedger.direction, "credit");
  assert.equal(driverLedger.type, "qr_payment_received");
  assert.equal(idempotency.transactionId, "wtx_qr_123");
  assert.equal(idempotency.walletBalanceAfter, 1200);
});

test("payDriverWithWallet returns prior QR payment for idempotent retry", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("payment_idempotency/student_1_qrpay_student_123", {
    userId: "student_1",
    clientRequestId: "qrpay_student_123",
    transactionId: "wtx_qr_existing",
    driverId: "driver_1",
    amount: 300,
    driverAmount: 300,
    commissionAmount: 0,
    walletBalanceAfter: 1200,
  });

  const result = await store.payDriverWithWallet({
    txId: "wtx_qr_new",
    studentId: "student_1",
    driverId: "driver_1",
    amount: 300,
    clientRequestId: "qrpay_student_123",
  });

  assert.equal(result.idempotent, true);
  assert.equal(result.txId, "wtx_qr_existing");
  assert.equal(firestore.documents.has("wallet_transactions/wtx_qr_new"), false);
});

test("payDriverWithWallet rejects disabled drivers and insufficient balance", async () => {
  const firestore = createFakeFirestore();
  const store = createWalletStore({ firestore });

  firestore.documents.set("wallets/student_1", {
    ...buildWalletDocument({ userId: "student_1", role: "student" }),
    availableBalance: 100,
  });
  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: false,
    canReceivePayment: false,
  });

  await assert.rejects(
    () =>
      store.payDriverWithWallet({
        txId: "wtx_qr_disabled",
        studentId: "student_1",
        driverId: "driver_1",
        amount: 50,
        clientRequestId: "qrpay_disabled",
      }),
    /Driver cannot receive payment/
  );

  firestore.documents.set("driver_payment_profiles/driver_1", {
    driverId: "driver_1",
    qrPayload: "uniride://pay/driver/driver_1",
    displayName: "Ada Driver",
    isActive: true,
    canReceivePayment: true,
  });

  await assert.rejects(
    () =>
      store.payDriverWithWallet({
        txId: "wtx_qr_insufficient",
        studentId: "student_1",
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_insufficient",
      }),
    /Insufficient wallet balance/
  );
});
