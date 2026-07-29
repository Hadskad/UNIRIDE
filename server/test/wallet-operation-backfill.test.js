const assert = require("node:assert/strict");
const test = require("node:test");

const {
  hasApplyFlag,
  paymentAttemptId,
  validPaymentAudit,
} = require("../scripts/backfill-wallet-operation-buckets");

test("wallet operation backfill is dry-run unless --apply is explicit", () => {
  assert.equal(hasApplyFlag([]), false);
  assert.equal(hasApplyFlag(["--apply"]), true);
});

test("wallet operation backfill creates the canonical legacy attempt id", () => {
  assert.equal(
    paymentAttemptId({
      fromUserId: "student_1",
      clientRequestId: "request_12345678",
    }),
    "student_1_request_12345678"
  );
  assert.equal(paymentAttemptId({ fromUserId: "student_1" }), null);
});

test("wallet operation backfill detects debit-credit and audit mismatches", () => {
  const payment = {
    txId: "tx_1",
    fromUserId: "student_1",
    toUserId: "driver_1",
    clientRequestId: "request_12345678",
    amount: 1000,
    driverAmount: 980,
    commissionAmount: 20,
  };
  const studentLedger = {
    transactionId: "tx_1",
    userId: "student_1",
    direction: "debit",
    amount: 1000,
  };
  const driverLedger = {
    transactionId: "tx_1",
    userId: "driver_1",
    direction: "credit",
    amount: 980,
  };
  const idempotency = {
    transactionId: "tx_1",
    userId: "student_1",
    driverId: "driver_1",
    amount: 1000,
    driverAmount: 980,
    commissionAmount: 20,
  };

  assert.equal(
    validPaymentAudit({
      payment,
      studentLedger,
      driverLedger: null,
      idempotency,
    }).bucket,
    "debit_credit_mismatch"
  );
  assert.equal(
    validPaymentAudit({
      payment,
      studentLedger,
      driverLedger,
      idempotency,
    }).bucket,
    "healthy"
  );
  assert.equal(
    validPaymentAudit({
      payment,
      studentLedger: null,
      driverLedger,
      idempotency,
    }).bucket,
    "payment_audit_mismatch"
  );
});
