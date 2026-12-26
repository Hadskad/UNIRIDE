const { loadWalletSeal, ZERO_PROJECTION } = require("../src/walletSeal");
const test = require("node:test");
const assert = require("node:assert/strict");

const { Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const {
  assertValidExistingDriverWallet,
  buildDriverWalletDocument,
} = require("../src/driverWalletProvisioning");

function validWallet(overrides = {}) {
  return {
    userId: "rider_1",
    role: "rider",
    currency: "NGN",
    availableBalance: 5000,
    pendingBalance: 200,
    pendingWithdrawalBalance: 1000,
    activeWithdrawalId: "withdrawal_1",
    activeWithdrawalStartedAt: Timestamp.fromMillis(2000),
    withdrawalConcurrencyVersion: 2,
    totalDeposited: 10000,
    totalDepositFees: 0,
    totalSpent: 3000,
    totalWithdrawn: 1000,
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(2000),
    ...overrides,
  };
}

test("builds the canonical withdrawal-ready Driver wallet", () => {
  const timestamp = Timestamp.fromMillis(1000);
  const wallet = buildDriverWalletDocument({ uid: "rider_1", timestamp });
  assert.deepEqual(loadWalletSeal().readWallet("rider_1", wallet), ZERO_PROJECTION);
  assert.deepEqual(
    wallet,
    {
      ...loadWalletSeal().walletFields("rider_1"),
      role: "rider",
      currency: "NGN",
      availableBalance: 0,
      pendingBalance: 0,
      pendingWithdrawalBalance: 0,
      activeWithdrawalId: null,
      activeWithdrawalStartedAt: null,
      withdrawalConcurrencyVersion: 2,
      totalDeposited: 0,
      totalDepositFees: 0,
      totalSpent: 0,
      totalWithdrawn: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  );
});

test("accepts a valid existing wallet without changing its values", () => {
  const wallet = validWallet();
  assert.equal(
    assertValidExistingDriverWallet({ uid: "rider_1", data: wallet }),
    wallet,
  );
});

test("rejects unsafe existing wallet ownership, money, and schema", () => {
  for (const wallet of [
    validWallet({ userId: "another_user" }),
    validWallet({ availableBalance: -1 }),
    validWallet({ totalDeposited: 1.5 }),
    validWallet({ withdrawalConcurrencyVersion: 1 }),
    validWallet({ activeWithdrawalId: null }),
    validWallet({ accountDeletionPending: true }),
  ]) {
    assert.throws(
      () => assertValidExistingDriverWallet({ uid: "rider_1", data: wallet }),
      (error) => error instanceof HttpsError && error.code === "failed-precondition",
    );
  }
});
