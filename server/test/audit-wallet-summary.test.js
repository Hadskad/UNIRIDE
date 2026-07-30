const assert = require("node:assert/strict");
const test = require("node:test");

const {
  financialValidationReasons,
  identityValidationReasons,
} = require("../scripts/audit-wallet-summary");

test("wallet summary audit accepts the same financial wallet shape as the aggregate", () => {
  assert.deepEqual(
    financialValidationReasons({
      role: "student",
      currency: "NGN",
      availableBalance: 1250,
    }),
    []
  );
  assert.deepEqual(
    financialValidationReasons({
      role: "rider",
      currency: "NGN",
      availableBalance: 0,
    }),
    []
  );
});

test("wallet identity mismatch is reported separately from financial eligibility", () => {
  const wallet = {
    userId: "different_user",
    role: "student",
    currency: "NGN",
    availableBalance: 1250,
  };

  assert.deepEqual(financialValidationReasons(wallet), []);
  assert.deepEqual(identityValidationReasons("student_1", wallet), [
    "userId does not match document ID",
  ]);
});

test("wallet summary audit rejects malformed financial fields", () => {
  assert.deepEqual(
    financialValidationReasons({
      role: "unknown",
      currency: "USD",
      availableBalance: 1.5,
    }),
    [
      "unsupported role",
      "unsupported or missing currency",
      "availableBalance is not a non-negative safe integer",
    ]
  );
  assert.deepEqual(
    financialValidationReasons({
      role: "student",
      currency: "NGN",
      availableBalance: "100",
    }),
    ["availableBalance is not a non-negative safe integer"]
  );
  assert.deepEqual(
    financialValidationReasons({
      role: "rider",
      currency: "NGN",
      availableBalance: -1,
    }),
    ["availableBalance is not a non-negative safe integer"]
  );
});