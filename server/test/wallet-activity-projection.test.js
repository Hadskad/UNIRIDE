const assert = require("node:assert/strict");
const test = require("node:test");

const {
  buildWithdrawalActivityProjection,
  withdrawalActivityId,
  writeWithdrawalActivityProjection,
} = require("../walletActivityProjection");
const {
  projectionIsCurrent,
} = require("../services/walletActivityProjectionReconciler");
const {
  redactRows,
} = require("../scripts/audit-wallet-activity-parity");

test("withdrawal projection exposes only presentation-safe fields", () => {
  const updatedAt = new Date("2026-10-06T10:00:00.000Z");
  const projection = buildWithdrawalActivityProjection(
    {
      withdrawalId: "wd_1",
      driverId: "driver_1",
      amount: 1000,
      feeAmount: 10,
      netAmount: 990,
      currency: "NGN",
      status: "processing",
      bankName: "Test Bank",
      accountNumberLast4: "1234",
      encryptedAccountNumber: "must-not-leak",
      accountName: "must-not-leak",
      rawSafeProviderResponse: { id: "must-not-leak" },
      createdAt: updatedAt,
      updatedAt,
    },
    { projectedAt: updatedAt }
  );

  assert.equal(projection.txId, "withdrawal_activity_wd_1");
  assert.equal(projection.activityOwnerId, "driver_1");
  assert.equal(projection.activitySchemaVersion, 1);
  assert.equal(projection.status, "processing");
  assert.equal("encryptedAccountNumber" in projection, false);
  assert.equal("accountName" in projection, false);
  assert.equal("rawSafeProviderResponse" in projection, false);
});

test("withdrawal projection writes replace any older projection shape", () => {
  const writes = [];
  const firestore = {
    collection(collection) {
      return { doc: (id) => ({ path: `${collection}/${id}` }) };
    },
  };
  const writer = {
    set(...arguments_) {
      writes.push(arguments_);
    },
  };
  writeWithdrawalActivityProjection({
    firestore,
    writer,
    withdrawal: {
      withdrawalId: "wd_1",
      driverId: "driver_1",
      amount: 1000,
      status: "processing",
      createdAt: new Date("2026-10-06T10:00:00.000Z"),
      updatedAt: new Date("2026-10-06T10:00:00.000Z"),
      rawSafeProviderResponse: { secret: true },
    },
  });

  assert.equal(writes.length, 1);
  assert.equal(writes[0].length, 2);
  assert.equal(writes[0][0].path, "wallet_transactions/withdrawal_activity_wd_1");
  assert.equal("rawSafeProviderResponse" in writes[0][1], false);
});

test("withdrawal projection rejects invalid core amounts and sanitizes optional money", () => {
  assert.throws(
    () =>
      buildWithdrawalActivityProjection({
        withdrawalId: "wd_bad",
        driverId: "driver_1",
        amount: Number.NaN,
      }),
    /positive whole-naira amount/
  );
  const projection = buildWithdrawalActivityProjection({
    withdrawalId: "wd_safe",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: Number.NaN,
    netAmount: 0,
  });
  assert.equal(projection.amount, 1000);
  assert.equal(projection.feeAmount, 0);
  assert.equal(projection.netAmount, 1000);
});

test("withdrawal projection writes never block money transitions for malformed legacy rows", () => {
  let writeCount = 0;
  const result = writeWithdrawalActivityProjection({
    firestore: {},
    writer: { set: () => (writeCount += 1) },
    withdrawal: {
      withdrawalId: "wd_legacy",
      driverId: "driver_1",
      amount: null,
    },
  });
  assert.equal(result, null);
  assert.equal(writeCount, 0);
});

test("projection identity is deterministic and reconciliation detects staleness", () => {
  const sourceUpdatedAt = new Date("2026-10-06T10:00:00.000Z");
  const source = {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    status: "successful",
    createdAt: sourceUpdatedAt,
    updatedAt: sourceUpdatedAt,
  };
  const current = buildWithdrawalActivityProjection(source, {
    projectedAt: sourceUpdatedAt,
  });
  assert.equal(withdrawalActivityId("wd_1"), withdrawalActivityId("wd_1"));
  assert.equal(projectionIsCurrent(source, current), true);
  assert.equal(
    projectionIsCurrent(source, {
      ...current,
      status: "processing",
    }),
    false
  );
  assert.equal(
    projectionIsCurrent(source, {
      ...current,
      feeAmount: 11,
    }),
    false
  );
});

test("parity diagnostics never expose raw financial transaction identifiers", () => {
  const redacted = redactRows([
    {
      id: "sensitive_transaction_id",
      kind: "payment",
      amount: 1000,
      status: "successful",
      createdAt: 1,
    },
  ]);

  assert.equal(redacted[0].id, undefined);
  assert.equal(redacted[0].idHash.length, 12);
  assert.notEqual(redacted[0].idHash, "sensitive_transaction_id");
});
