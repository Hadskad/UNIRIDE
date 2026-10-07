const test = require("node:test");
const assert = require("node:assert/strict");

const { createManualPayoutStore } = require("../manualPayoutStore");

function createFakeFirestore() {
  const documents = new Map();
  const snapshot = (path) => ({
    id: path.split("/").pop(),
    exists: documents.has(path),
    data: () => documents.get(path),
  });
  const ref = (path) => ({ path, get: async () => snapshot(path) });
  return {
    documents,
    collection(name) {
      return { doc: (id) => ref(`${name}/${id}`) };
    },
    async runTransaction(callback) {
      const transaction = {
        get: async (documentRef) => snapshot(documentRef.path),
        create(documentRef, data) {
          if (documents.has(documentRef.path)) {
            throw new Error(`Document already exists: ${documentRef.path}`);
          }
          documents.set(documentRef.path, data);
        },
        set(documentRef, data, options) {
          const current = documents.get(documentRef.path) ?? {};
          documents.set(
            documentRef.path,
            options?.merge ? { ...current, ...data } : data
          );
        },
      };
      return callback(transaction);
    },
  };
}

function seedEligibleDriver(firestore, driverId, balance = 2500) {
  firestore.documents.set(`wallets/${driverId}`, {
    userId: driverId,
    role: "rider",
    currency: "NGN",
    availableBalance: balance,
    pendingWithdrawalBalance: 0,
    totalWithdrawn: 0,
  });
  firestore.documents.set(`driver_payment_profiles/${driverId}`, {
    driverId,
    isActive: true,
    canReceivePayment: true,
  });
  firestore.documents.set(`driver_bank_accounts/bank_${driverId}`, {
    bankAccountId: `bank_${driverId}`,
    userId: driverId,
    bankName: "Example Bank",
    bankCode: "001",
    encryptedAccountNumber: "encrypted-value",
    accountNumberLast4: "1234",
    accountName: "Driver One",
    isVerified: true,
    isDefault: true,
    isDeleted: false,
  });
}

async function start(store, driverId, suffix = "12345678") {
  return store.startIntent({
    intentId: `intent_${driverId}_${suffix}`,
    adminId: "admin_1",
    driverId,
    bankAccountId: `bank_${driverId}`,
    clientRequestId: `request_${driverId}_${suffix}`,
  });
}

test("manual payout captures the full available balance without deducting it", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 2500);
  const store = createManualPayoutStore({ firestore });

  const result = await start(store, "driver_1");

  assert.equal(result.intent.amount, 2500);
  assert.equal(result.intent.status, "pending");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2500);
  assert.equal(
    firestore.documents.get("manual_payout_locks/driver_1").active,
    true
  );
});

test("manual payout confirmation deducts once and preserves later credits", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 2500);
  const store = createManualPayoutStore({ firestore });
  const started = await start(store, "driver_1");
  firestore.documents.set("wallets/driver_1", {
    ...firestore.documents.get("wallets/driver_1"),
    availableBalance: 3100,
  });

  const result = await store.confirmIntent({
    intentId: started.intent.intentId,
    adminId: "admin_2",
    transferReference: "BANK-REF-100",
  });
  const repeated = await store.confirmIntent({
    intentId: started.intent.intentId,
    adminId: "admin_2",
    transferReference: "bank-ref-100",
  });

  assert.equal(result.withdrawal.status, "successful");
  assert.equal(
    firestore.documents.get(
      `wallet_transactions/withdrawal_activity_manual_${started.intent.intentId}`
    ).status,
    "successful"
  );
  assert.equal(repeated.idempotent, true);
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 600);
  assert.equal(firestore.documents.get("wallets/driver_1").totalWithdrawn, 2500);
  assert.equal(
    firestore.documents.get(`withdrawals/manual_${started.intent.intentId}`).channel,
    "manual"
  );
  assert.equal(
    firestore.documents.get("manual_payout_locks/driver_1").active,
    false
  );
});

test("manual payout reference is globally unique and case insensitive", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 1000);
  seedEligibleDriver(firestore, "driver_2", 1200);
  const store = createManualPayoutStore({ firestore });
  const first = await start(store, "driver_1", "abcdefgh");
  const second = await start(store, "driver_2", "ijklmnop");
  await store.confirmIntent({
    intentId: first.intent.intentId,
    adminId: "admin_1",
    transferReference: "UNIQUE-REF",
  });

  await assert.rejects(
    store.confirmIntent({
      intentId: second.intent.intentId,
      adminId: "admin_1",
      transferReference: "unique-ref",
    }),
    (error) => error.code === "wallet/manual-payout-reference-used"
  );
  assert.equal(firestore.documents.get("wallets/driver_2").availableBalance, 1200);
});

test("insufficient confirmation balance enters review and retains the lock", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 2000);
  const store = createManualPayoutStore({ firestore });
  const started = await start(store, "driver_1");
  firestore.documents.set("wallets/driver_1", {
    ...firestore.documents.get("wallets/driver_1"),
    availableBalance: 1500,
  });

  const result = await store.confirmIntent({
    intentId: started.intent.intentId,
    adminId: "admin_1",
    transferReference: "REVIEW-REF",
  });

  assert.equal(result.reviewRequired, true);
  assert.equal(result.intent.status, "review_required");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 1500);
  assert.equal(firestore.documents.get("manual_payout_locks/driver_1").active, true);
});

test("confirmation enters review when a pending withdrawal appears", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 2000);
  const store = createManualPayoutStore({ firestore });
  const started = await start(store, "driver_1", "pendingx");
  firestore.documents.set("wallets/driver_1", {
    ...firestore.documents.get("wallets/driver_1"),
    availableBalance: 2000,
    pendingWithdrawalBalance: 500,
  });

  const result = await store.confirmIntent({
    intentId: started.intent.intentId,
    adminId: "admin_2",
    transferReference: "PENDING-REF",
  });
  const storedIntent = firestore.documents.get(
    `manual_payout_intents/${started.intent.intentId}`
  );

  assert.equal(result.reviewRequired, true);
  assert.equal(result.intent.reviewReason, "Driver wallet has another pending withdrawal.");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2000);
  assert.equal(storedIntent.confirmedByAdminId, null);
  assert.equal(storedIntent.lastConfirmationAttemptByAdminId, "admin_2");
  assert.equal(firestore.documents.get("manual_payout_locks/driver_1").active, true);
});

test("confirmation rejects malformed intent and wallet totals without a debit", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 2000);
  const store = createManualPayoutStore({ firestore });
  const started = await start(store, "driver_1", "invalidx");
  const intentPath = `manual_payout_intents/${started.intent.intentId}`;
  firestore.documents.set(intentPath, {
    ...firestore.documents.get(intentPath),
    amount: 0,
  });

  await assert.rejects(
    store.confirmIntent({
      intentId: started.intent.intentId,
      adminId: "admin_1",
      transferReference: "INVALID-REF",
    }),
    (error) => error.code === "wallet/manual-payout-invalid"
  );
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2000);

  firestore.documents.set(intentPath, {
    ...firestore.documents.get(intentPath),
    amount: 2000,
  });
  firestore.documents.set("wallets/driver_1", {
    ...firestore.documents.get("wallets/driver_1"),
    totalWithdrawn: Number.MAX_SAFE_INTEGER,
  });
  await assert.rejects(
    store.confirmIntent({
      intentId: started.intent.intentId,
      adminId: "admin_1",
      transferReference: "TOTAL-REF",
    }),
    (error) => error.code === "wallet/negative-balance"
  );
  assert.equal(firestore.documents.has(`withdrawals/manual_${started.intent.intentId}`), false);
});

test("manual payout reference uniqueness normalizes Unicode equivalents", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 1000);
  seedEligibleDriver(firestore, "driver_2", 1000);
  const store = createManualPayoutStore({ firestore });
  const first = await start(store, "driver_1", "unicode1");
  const second = await start(store, "driver_2", "unicode2");
  await store.confirmIntent({
    intentId: first.intent.intentId,
    adminId: "admin_1",
    transferReference: "ABC-REF",
  });

  await assert.rejects(
    store.confirmIntent({
      intentId: second.intent.intentId,
      adminId: "admin_1",
      transferReference: "\uFF21BC-REF",
    }),
    (error) => error.code === "wallet/manual-payout-reference-used"
  );
});
test("cancelling a pending manual payout releases the lock without a debit", async () => {
  const firestore = createFakeFirestore();
  seedEligibleDriver(firestore, "driver_1", 1800);
  const store = createManualPayoutStore({ firestore });
  const started = await start(store, "driver_1");

  const result = await store.cancelIntent({
    intentId: started.intent.intentId,
    adminId: "admin_1",
    reason: "No transfer was made.",
  });

  assert.equal(result.intent.status, "cancelled");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 1800);
  assert.equal(firestore.documents.get("manual_payout_locks/driver_1").active, false);
});
