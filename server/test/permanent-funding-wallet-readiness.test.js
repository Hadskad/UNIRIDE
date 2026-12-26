const test = require("node:test");
const assert = require("node:assert/strict");

const {
  assertPermanentFundingWalletReady,
} = require("../permanentFundingAccountStore");

function snapshot(data) {
  return {
    exists: data != null,
    data: () => data,
  };
}

function wallet(uid, overrides = {}) {
  return {
    userId: uid,
    currency: "NGN",
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    totalDeposited: 0,
    totalSpent: 0,
    ...overrides,
  };
}

test("permanent funding activation requires an existing wallet", () => {
  assert.throws(
    () => assertPermanentFundingWalletReady(snapshot(null), "student_1"),
    (error) =>
      error.code === "PFA_WALLET_NOT_READY" &&
      error.statusCode === 409 &&
      error.reason === "wallet_missing",
  );
});

test("permanent funding activation rejects a wallet owned by another user", () => {
  assert.throws(
    () =>
      assertPermanentFundingWalletReady(
        snapshot(wallet("different_user")),
        "student_1",
      ),
    (error) =>
      error.code === "PFA_WALLET_NOT_READY" &&
      error.reason === "wallet_owner_mismatch",
  );
});

test("permanent funding activation accepts a canonical zero-balance wallet", () => {
  const value = wallet("student_1");
  assert.equal(
    assertPermanentFundingWalletReady(snapshot(value), "student_1"),
    value,
  );
});
