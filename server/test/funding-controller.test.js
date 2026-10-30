const test = require("node:test");
const assert = require("node:assert/strict");

const {
  initiateFunding,
  normalizeBankTransferCharge,
  parseInitiationBody,
  parseProviderExpiry,
} = require("../fundingController");

function responseCapture() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function intent(overrides = {}) {
  return {
    intentId: "fund_123",
    depositId: "deposit_123",
    clientRequestId: "fund_request_123",
    userId: "student_1",
    txRef: "DGF-test-123",
    method: "bank_transfer",
    status: "INITIATING",
    initiationState: "CREATING",
    requestedAmount: 1500,
    payableAmount: null,
    creditedAmount: null,
    currency: "NGN",
    paymentInstructions: null,
    ...overrides,
  };
}

function request(body = {}) {
  return {
    auth: { uid: "student_1" },
    user: { email: "student@example.com", name: "Student One" },
    body: {
      amount: 1500,
      currency: "NGN",
      method: "bank_transfer",
      clientRequestId: "fund_request_123",
      ...body,
    },
  };
}

test("funding request parser rejects extra fields and non-whole amounts", () => {
  assert.equal(parseInitiationBody(request({ extra: true }).body).ok, false);
  assert.equal(parseInitiationBody(request({ amount: 1500.5 }).body).ok, false);
  assert.equal(parseInitiationBody(request().body).ok, true);
});

test("provider expiry requires a timezone or an explicitly configured offset", () => {
  assert.equal(
    parseProviderExpiry("2026-10-29T10:30:00Z").toISOString(),
    "2026-10-29T10:30:00.000Z"
  );
  assert.equal(parseProviderExpiry("2026-10-29 10:30:00"), null);
  assert.equal(
    parseProviderExpiry("2026-10-29 10:30:00", {
      ambiguousOffsetMinutes: 60,
    }).toISOString(),
    "2026-10-29T09:30:00.000Z"
  );
});

test("bank-transfer response normalization rejects incomplete instructions", () => {
  const invalid = normalizeBankTransferCharge(
    { status: "success", meta: { authorization: {} } },
    { FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60" }
  );
  assert.equal(invalid.ok, false);
  assert.equal(
    invalid.reason,
    "Flutterwave transfer instructions cannot be used: transfer_bank is missing; " +
      "transfer_account is missing or invalid; transfer_amount is missing or is not a " +
      "positive whole NGN amount; account_expiration is missing, invalid, or has no " +
      "configured timezone offset."
  );

  const valid = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: "1500.00",
          account_expiration: "2026-10-29 10:30:00",
        },
      },
    },
    { FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60" },
    { now: () => Date.parse("2026-10-29T00:00:00.000Z") }
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.payableAmount, 1500);

  const expired = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: 1500,
          account_expiration: "2026-10-29T10:30:00Z",
        },
      },
    },
    {},
    { now: () => Date.parse("2026-10-29T10:30:01.000Z") }
  );
  assert.equal(expired.ok, false);
  assert.equal(
    expired.reason,
    "Flutterwave transfer instructions cannot be used: account_expiration has already passed."
  );
});

test("initiateFunding creates and returns exact-amount native instructions", async () => {
  let stored = intent();
  const calls = [];
  const funding = {
    async createOrLoadIntent() {
      return { intent: stored, created: true, ownsCreationLease: true };
    },
    async completeInstructions(input) {
      calls.push(input);
      stored = intent({
        status: "AWAITING_PAYMENT",
        initiationState: "COMPLETE",
        payableAmount: input.payableAmount,
        paymentInstructions: input.paymentInstructions,
        expiresAt: input.expiresAt,
      });
    },
    async getIntentForUser() {
      return stored;
    },
  };
  const handler = initiateFunding({
    funding,
    wallets: { async getUserProfile() { return { name: "Student One" }; } },
    flutterwave: {
      async createBankTransferCharge(input) {
        calls.push(input);
        return {
          status: "success",
          meta: {
            authorization: {
              transfer_bank: "Wema Bank",
              transfer_account: "1234567890",
              transfer_amount: 1500,
              account_expiration: "2099-10-29T10:30:00Z",
            },
          },
        };
      },
    },
    env: { DIRECT_BANK_TRANSFER_ENABLED: "true" },
  });
  const res = responseCapture();

  await handler(request(), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.intent.status, "AWAITING_PAYMENT");
  assert.equal(res.body.intent.payableAmount, 1500);
  assert.equal(calls[0].amountNaira, 1500);
  assert.equal(calls[1].paymentInstructions.accountNumber, "1234567890");
});

test("provider fee-adjusted payable amount creates usable instructions", async () => {
  let stored = intent();
  const calls = [];
  const funding = {
    async createOrLoadIntent() {
      return { intent: stored, created: true, ownsCreationLease: true };
    },
    async completeInstructions(input) {
      calls.push(input);
      stored = intent({
        status: "AWAITING_PAYMENT",
        initiationState: "COMPLETE",
        payableAmount: input.payableAmount,
        paymentInstructions: input.paymentInstructions,
        expiresAt: input.expiresAt,
      });
    },
    async getIntentForUser() {
      return stored;
    },
  };
  const handler = initiateFunding({
    funding,
    wallets: { async getUserProfile() { return {}; } },
    flutterwave: {
      async createBankTransferCharge() {
        return {
          status: "success",
          meta: {
            authorization: {
              transfer_bank: "Wema Bank",
              transfer_account: "1234567890",
              transfer_amount: 1550,
              account_expiration: "2099-10-29T10:30:00Z",
            },
          },
        };
      },
    },
    env: { DIRECT_BANK_TRANSFER_ENABLED: "true" },
  });
  const res = responseCapture();

  await handler(request(), res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.intent.status, "AWAITING_PAYMENT");
  assert.equal(res.body.intent.initiationState, "COMPLETE");
  assert.equal(res.body.intent.requestedAmount, 1500);
  assert.equal(res.body.intent.payableAmount, 1550);
  assert.equal(res.body.intent.paymentInstructions.accountNumber, "1234567890");
  assert.equal(calls[0].payableAmount, 1550);
});

test("feature flag fails closed without reserving a funding intent", async () => {
  let called = false;
  const handler = initiateFunding({
    funding: {
      async createOrLoadIntent() {
        called = true;
      },
    },
    wallets: {},
    flutterwave: { async createBankTransferCharge() {} },
    env: { DIRECT_BANK_TRANSFER_ENABLED: "false" },
  });
  const res = responseCapture();

  await handler(request(), res);

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "FUNDING_METHOD_UNAVAILABLE");
  assert.equal(called, false);
});
