const test = require("node:test");
const assert = require("node:assert/strict");

const {
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  buildPendingDepositTransaction,
  buildWalletDocument,
  createWalletStore,
} = require("../walletStore");

function createFakeFirestore() {
  const documents = new Map();

  function snapshotFor(path) {
    return {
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
    };
  }

  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          return refFor(`${name}/${id}`);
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
    totalDeposited: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: "server-time",
    updatedAt: "server-time",
  });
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
  assert.equal(result.balanceAfter, 1000);
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.equal(deposit.status, "successful");
  assert.equal(deposit.credited, true);
  assert.equal(deposit.flutterwaveTransactionId, 123456789);
  assert.equal(ledger.userId, "student_1");
  assert.equal(ledger.walletTransactionId, "dep_123");
  assert.equal(ledger.balanceBefore, 0);
  assert.equal(ledger.balanceAfter, 1000);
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
  assert.equal(wallet.availableBalance, 1000);
  assert.equal(wallet.totalDeposited, 1000);
  assert.deepEqual(ledgerRows, ["wallet_ledger/ledger_dep_123"]);
});
