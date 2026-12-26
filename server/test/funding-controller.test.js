const test = require("node:test");
const assert = require("node:assert/strict");

const {
  acknowledgeFundingIntent,
  checkFundingIntent,
  describeBankTransferInstructionShape,
  getFundingIntent,
  getFundingRecovery,
  initiateFunding,
  normalizeBankTransferCharge,
  parseInitiationBody,
  parseProviderExpiry,
  resolveFundingReviewNoPayment,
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
  assert.equal(
    parseInitiationBody(request({ contactEmail: "receipts@example.com" }).body)
      .contactEmail,
    "receipts@example.com"
  );
  assert.equal(parseInitiationBody(request({ contactEmail: null }).body).ok, false);
  assert.equal(
    parseInitiationBody(
      request({ contactEmail: "student-v1-secret@project.firebaseapp.com" }).body
    ).ok,
    true
  );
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

test("provider expiry strictly parses Flutterwave twelve-hour timestamps", () => {
  const options = { ambiguousOffsetMinutes: 60 };
  assert.equal(
    parseProviderExpiry("2026-11-08 6:23:56 PM", options).toISOString(),
    "2026-11-08T17:23:56.000Z"
  );
  assert.equal(
    parseProviderExpiry("2026-11-08 06:23:56 am", options).toISOString(),
    "2026-11-08T05:23:56.000Z"
  );
  assert.equal(
    parseProviderExpiry("2026-11-08 12:05:00 AM", options).toISOString(),
    "2026-11-07T23:05:00.000Z"
  );
  assert.equal(
    parseProviderExpiry("2026-11-08 12:05:00 PM", options).toISOString(),
    "2026-11-08T11:05:00.000Z"
  );
});

test("provider expiry rejects invalid twelve-hour timestamps", () => {
  const options = { ambiguousOffsetMinutes: 60 };
  for (const value of [
    "2026-02-30 6:23:56 PM",
    "2026-11-08 0:23:56 PM",
    "2026-11-08 13:23:56 PM",
    "2026-11-08 6:60:56 PM",
    "2026-11-08 6:23:60 PM",
    "2026-11-08 6:23:56 XM",
  ]) {
    assert.equal(parseProviderExpiry(value, options), null, value);
  }
  assert.equal(parseProviderExpiry("2026-11-08 6:23:56 PM"), null);
});

test("invalid instruction diagnostics describe shape without exposing values", () => {
  const response = {
    status: "success",
    meta: {
      authorization: {
        transfer_bank: "Sensitive Test Bank",
        transfer_account: "0123456789",
        transfer_amount: "102.00",
        account_expiration: "2099-10-29T10:30:00.123",
        transfer_note: "Sensitive transfer note",
      },
    },
  };

  const diagnostic = describeBankTransferInstructionShape(response, {
    FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60",
  });

  assert.deepEqual(diagnostic, {
    responseStatusType: "string",
    responseStatusRecognized: true,
    authorizationPresent: true,
    bankNameType: "string",
    bankNamePresent: true,
    accountNumberType: "string",
    accountNumberDigitCount: 10,
    accountNumberFormatValid: true,
    transferAmountType: "string",
    transferAmountFinite: true,
    transferAmountWhole: true,
    transferAmountPositive: true,
    expirationType: "string",
    expirationPresent: true,
    expirationLength: 23,
    expirationFormat: "fractional_seconds_without_timezone",
    expirationPattern: "####-##-##A##:##:##.###",
    expirationParseable: false,
    configuredOffsetPresent: true,
    configuredOffsetValid: true,
    configuredOffsetMinutes: 60,
  });
  const serialized = JSON.stringify(diagnostic);
  assert.doesNotMatch(serialized, /Sensitive Test Bank|0123456789|Sensitive transfer note/);
  assert.doesNotMatch(serialized, /2099-10-29/);
});

test("expiration pattern redacts values while preserving provider grammar", () => {
  const diagnostic = describeBankTransferInstructionShape(
    {
      status: "success",
      meta: {
        authorization: {
          account_expiration: "2099-10-29 6:23:56 PM",
        },
      },
    },
    { FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60" }
  );

  assert.equal(diagnostic.expirationLength, 21);
  assert.equal(diagnostic.expirationFormat, "twelve_hour_without_timezone");
  assert.equal(diagnostic.expirationPattern, "####-##-## #:##:## AA");
  assert.equal(diagnostic.expirationParseable, true);
  assert.doesNotMatch(JSON.stringify(diagnostic), /2099|10|29|23|56|PM/);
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

  const twelveHourValid = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: "1500.00",
          account_expiration: "2026-10-29 6:23:56 PM",
        },
      },
    },
    { FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60" },
    { now: () => Date.parse("2026-10-29T00:00:00.000Z") }
  );
  assert.equal(twelveHourValid.ok, true);
  assert.equal(twelveHourValid.expiresAt.toISOString(), "2026-10-29T17:23:56.000Z");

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

test("requested lifetime safely owns ambiguous provider expiration", () => {
  const now = Date.parse("2026-11-08T14:30:00.000Z");
  const requestedExpiresAt = new Date(now + 3_600_000);
  const normalized = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: 1500,
          // Parses as past under the configured UTC+1 assumption, but the
          // provider did not include a timezone and the request explicitly
          // asked Flutterwave for a one-hour lifetime.
          account_expiration: "2026-11-08 3:00:00 PM",
        },
      },
    },
    { FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES: "60" },
    { now: () => now, requestedExpiresAt }
  );

  assert.equal(normalized.ok, true);
  assert.equal(
    normalized.expiresAt.toISOString(),
    requestedExpiresAt.toISOString()
  );
  assert.equal(normalized.expirationSource, "requested_lifetime");
  assert.equal(
    normalized.expirationWarning,
    "PROVIDER_EXPIRATION_AMBIGUOUS_PAST"
  );
});

test("an explicit earlier provider expiration remains authoritative", () => {
  const now = Date.parse("2026-11-08T14:30:00.000Z");
  const normalized = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: 1500,
          account_expiration: "2026-11-08T15:00:00Z",
        },
      },
    },
    {},
    {
      now: () => now,
      requestedExpiresAt: new Date(now + 3_600_000),
    }
  );

  assert.equal(normalized.ok, true);
  assert.equal(normalized.expiresAt.toISOString(), "2026-11-08T15:00:00.000Z");
  assert.equal(normalized.expirationSource, "provider_explicit_earlier");
  assert.equal(normalized.expirationWarning, null);
});

test("requested lifetime safely covers an omitted provider expiration", () => {
  const now = Date.parse("2026-11-08T14:30:00.000Z");
  const requestedExpiresAt = new Date(now + 3_600_000);
  const normalized = normalizeBankTransferCharge(
    {
      status: "success",
      meta: {
        authorization: {
          transfer_bank: "Wema Bank",
          transfer_account: "1234567890",
          transfer_amount: 1500,
        },
      },
    },
    {},
    { now: () => now, requestedExpiresAt }
  );

  assert.equal(normalized.ok, true);
  assert.equal(
    normalized.expiresAt.toISOString(),
    requestedExpiresAt.toISOString()
  );
  assert.equal(normalized.expirationSource, "requested_lifetime");
  assert.equal(normalized.expirationWarning, "PROVIDER_EXPIRATION_UNUSABLE");
});

test("bank-transfer response normalization distinguishes provider rejection", () => {
  const rejected = normalizeBankTransferCharge({
    status: "error",
    message: "Bank transfer is unavailable for this customer.",
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.kind, "rejected");
  assert.equal(rejected.reason, "Bank transfer is unavailable for this customer.");
  const oversized = normalizeBankTransferCharge({
    status: "error",
    message: "x".repeat(2_000),
  });
  assert.equal(oversized.reason.length, 500);
});

test("recovery returns active and attention states independently", async () => {
  const active = intent({ status: "AWAITING_PAYMENT" });
  const attention = intent({
    intentId: "fund_review",
    status: "REVIEW_REQUIRED",
    reviewCode: "PAYMENT_UNRESOLVED",
    reviewStage: "POST_INSTRUCTIONS",
    reviewOpenedAt: new Date("2026-11-03T01:00:00Z"),
    reviewPresentationVersion: 1,
  });
  const handler = getFundingRecovery({
    funding: {
      async getRecoveryForUser(input) {
        assert.equal(input.userId, "student_1");
        return { activeIntent: active, attentionIntent: attention };
      },
    },
  });
  const res = responseCapture();

  await handler(request(), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.activeIntent.intentId, "fund_123");
  assert.equal(res.body.attentionIntent.intentId, "fund_review");
  assert.equal(res.body.attentionIntent.attentionEligible, true);
});

test("acknowledgement accepts only explicit supported actions", async () => {
  const calls = [];
  const handler = acknowledgeFundingIntent({
    funding: {
      async acknowledgeIntent(input) {
        calls.push(input);
        return intent({
          status: "REVIEW_REQUIRED",
          userAcknowledgedAt: new Date("2026-11-03T01:00:00Z"),
        });
      },
    },
  });
  const req = request({ action: "START_ANOTHER" });
  req.params = { intentId: "fund_123" };
  req.body = { action: "START_ANOTHER" };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls[0], {
    intentId: "fund_123",
    userId: "student_1",
    action: "START_ANOTHER",
  });

  const invalid = responseCapture();
  await handler(
    { ...req, body: { action: "CLOSE" } },
    invalid
  );
  assert.equal(invalid.statusCode, 400);
  assert.equal(calls.length, 1);
});

test("audited no-payment closure requires fresh provider not-found verification", async () => {
  const calls = [];
  let reviewIntent = intent({
    status: "REVIEW_REQUIRED",
    reviewOpenedAt: new Date("2026-10-30T00:00:00Z"),
    reviewPresentationVersion: 1,
  });
  const handler = resolveFundingReviewNoPayment({
    wallets: {
      async getDepositForAdmin(id) {
        assert.equal(id, "deposit_123");
        return {
          fundingIntentId: "fund_123",
          userId: "student_1",
          txRef: "DGF-test-123",
        };
      },
    },
    funding: {
      async getIntentForUser() { return reviewIntent; },
      async resolveReviewNoPayment(input) {
        calls.push(input);
        reviewIntent = {
          ...reviewIntent,
          status: "FAILED",
          reviewResolution: "NO_PAYMENT_FOUND",
        };
        return reviewIntent;
      },
    },
    flutterwave: {
      async verifyTransactionByReference(txRef) {
        assert.equal(txRef, "DGF-test-123");
        const error = new Error("Transaction not found");
        error.statusCode = 404;
        throw error;
      },
    },
  });
  const req = request();
  req.auth = { uid: "admin_1" };
  req.params = { id: "deposit_123" };
  req.body = {
    resolution: "NO_PAYMENT_FOUND",
    reason: "Provider verification returned no matching payment.",
    requestId: "review_resolution_123",
  };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.intent.reviewResolution, "NO_PAYMENT_FOUND");
  assert.deepEqual(calls[0], {
    intentId: "fund_123",
    adminId: "admin_1",
    reason: "Provider verification returned no matching payment.",
    requestId: "review_resolution_123",
    providerOutcome: "not_found",
  });

  const replay = responseCapture();
  await handler(req, replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.intent.status, "FAILED");
  assert.equal(calls.length, 2);

  const invalid = responseCapture();
  await handler(
    {
      ...req,
      body: {
        resolution: "NO_PAYMENT_FOUND",
        reason: "short",
        requestId: "bad id",
      },
    },
    invalid
  );
  assert.equal(invalid.statusCode, 400);
  assert.equal(calls.length, 2);
});

test("initiateFunding creates and returns exact-amount native instructions", async () => {
  let stored = intent();
  const calls = [];
  const infoLogs = [];
  const monotonicTimes = [1_000, 5_123.456];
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
    now: () => Date.parse("2026-11-08T14:30:00.000Z"),
    monotonicNow: () => monotonicTimes.shift(),
    logger: { info(entry) { infoLogs.push(entry); } },
  });
  const res = responseCapture();
  const req = request();
  req.requestId = "load_test_success_1";

  await handler(req, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.intent.status, "AWAITING_PAYMENT");
  assert.equal(res.body.intent.payableAmount, 1500);
  assert.equal(calls[0].amountNaira, 1500);
  assert.equal(calls[0].expiresSeconds, 3600);
  assert.equal(calls[1].paymentInstructions.accountNumber, "1234567890");
  assert.equal(
    calls[1].expiresAt.toISOString(),
    "2026-11-08T15:30:00.000Z"
  );
  assert.deepEqual(
    infoLogs.find(
      (entry) => entry.event === "funding_flutterwave_charge_request_completed"
    ),
    {
      event: "funding_flutterwave_charge_request_completed",
      requestId: "load_test_success_1",
      userId: "student_1",
      intentId: "fund_123",
      txRef: "DGF-test-123",
      providerStatus: "success",
      durationMs: 4_123.456,
    }
  );
});

test("phone-auth Users may supply a contact email or continue with their alias", async () => {
  const alias = "student-v1-opaque-identity@project.firebaseapp.com";

  async function initiate(contactEmail) {
    let providerInput;
    let stored = intent();
    const handler = initiateFunding({
      funding: {
        async createOrLoadIntent() {
          return { intent: stored, created: true, ownsCreationLease: true };
        },
        async completeInstructions(input) {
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
      },
      wallets: { async getUserProfile() { return { name: "Phone User" }; } },
      flutterwave: {
        async createBankTransferCharge(input) {
          providerInput = input;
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
    const phoneRequest = request(
      contactEmail == null ? {} : { contactEmail }
    );
    phoneRequest.user.email = alias;
    const response = responseCapture();
    await handler(phoneRequest, response);
    assert.equal(response.statusCode, 201);
    return providerInput.customerEmail;
  }

  assert.equal(await initiate("phone.user@example.com"), "phone.user@example.com");
  assert.equal(await initiate(null), alias);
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

test("invalid provider instructions fail safely without exposing or caching them", async () => {
  let stored = intent();
  const stateUpdates = [];
  const errorLogs = [];
  const funding = {
    async createOrLoadIntent() {
      return { intent: stored, created: true, ownsCreationLease: true };
    },
    async updateIntentState(update) {
      stateUpdates.push(update);
      stored = { ...stored, ...update };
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
              transfer_account: "not-an-account",
              transfer_amount: 1500,
              account_expiration: "2099-10-29T10:30:00Z",
            },
          },
        };
      },
    },
    env: { DIRECT_BANK_TRANSFER_ENABLED: "true" },
    logger: { error(entry) { errorLogs.push(entry); } },
  });
  const res = responseCapture();

  await handler(request(), res);

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.intent.status, "FAILED");
  assert.equal(res.body.intent.paymentInstructions, null);
  assert.equal(res.body.intent.reviewCode, null);
  assert.equal(res.body.intent.attentionEligible, false);
  assert.equal(
    res.body.intent.failureReason,
    "We couldn't create safe bank details. No account details were shown. Please try again."
  );
  assert.equal(stateUpdates[0].failureCode, "PROVIDER_INSTRUCTIONS_INVALID");
  assert.match(stateUpdates[0].failureReason, /transfer_account/i);
  assert.doesNotMatch(res.body.intent.failureReason, /transfer_account/i);
  assert.equal(errorLogs.length, 1);
  assert.equal(errorLogs[0].event, "funding_provider_instructions_invalid");
  assert.equal(errorLogs[0].providerResponseShape.accountNumberFormatValid, false);
  assert.equal(errorLogs[0].providerResponseShape.expirationFormat, "explicit_timezone");
  assert.doesNotMatch(JSON.stringify(errorLogs[0]), /not-an-account|Wema Bank/);
});

test("unknown initiation remains recoverable and never replays provider creation", async () => {
  let stored = intent();
  let providerCalls = 0;
  const errorLogs = [];
  const monotonicTimes = [250, 8_500.5];
  const funding = {
    async createOrLoadIntent() {
      return { intent: stored, created: true, ownsCreationLease: true };
    },
    async markInitiationUnknown({ reason }) {
      stored = {
        ...stored,
        status: "INITIATING",
        initiationState: "UNKNOWN",
        reviewReason: reason,
      };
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
        providerCalls += 1;
        const error = new Error("Provider timed out");
        error.statusCode = 504;
        throw error;
      },
    },
    env: { DIRECT_BANK_TRANSFER_ENABLED: "true" },
    monotonicNow: () => monotonicTimes.shift(),
    logger: { error(entry) { errorLogs.push(entry); } },
  });
  const res = responseCapture();
  const req = request();
  req.requestId = "load_test_failure_1";

  await handler(req, res);

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.intent.status, "INITIATING");
  assert.equal(res.body.intent.initiationState, "UNKNOWN");
  assert.equal(res.body.intent.paymentInstructions, null);
  assert.equal(res.body.intent.attentionEligible, false);
  assert.equal(providerCalls, 1);
  assert.equal(errorLogs.length, 1);
  assert.equal(errorLogs[0].event, "funding_bank_transfer_initiation_failed");
  assert.equal(errorLogs[0].requestId, "load_test_failure_1");
  assert.equal(errorLogs[0].flutterwaveChargeDurationMs, 8_250.5);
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

test("manual funding check verifies immediately and returns the credited intent", async () => {
  let stored = intent({
    status: "AWAITING_PAYMENT",
    initiationState: "COMPLETE",
    payableAmount: 1500,
  });
  let confirmations = 0;
  const funding = {
    async requestVerification(input) {
      assert.equal(input.throttleMs, 5_000);
      return { intent: stored, scheduled: true };
    },
    async repairCreditedIntent() {
      return stored;
    },
    async updateIntentState(update) {
      stored = { ...stored, ...update };
    },
  };
  const handler = checkFundingIntent({
    funding,
    wallets: {},
    flutterwave: { async verifyTransactionByReference() {} },
    async confirmDeposit(input) {
      confirmations += 1;
      assert.equal(input.txRef, "DGF-test-123");
      return {
        status: "successful",
        paidAmount: 1500,
        flutterwaveTransactionId: "flw_123",
      };
    },
  });
  const req = request();
  req.params = { intentId: "fund_123" };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.intent.status, "CREDITED");
  assert.equal(res.body.intent.creditedAmount, 1500);
  assert.equal(res.body.verificationPending, false);
  assert.equal(confirmations, 1);
});

test("manual funding check is throttled without repeating provider verification", async () => {
  const stored = intent({ status: "AWAITING_PAYMENT", initiationState: "COMPLETE" });
  let confirmations = 0;
  const handler = checkFundingIntent({
    funding: {
      async requestVerification() {
        return { intent: stored, scheduled: false };
      },
      async repairCreditedIntent() {
        return stored;
      },
    },
    wallets: {},
    flutterwave: { async verifyTransactionByReference() {} },
    async confirmDeposit() {
      confirmations += 1;
    },
  });
  const req = request();
  req.params = { intentId: "fund_123" };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.verificationPending, true);
  assert.equal(res.body.retryAfterMs, 5_000);
  assert.equal(confirmations, 0);
});

test("provider timeout preserves the durable worker fallback", async () => {
  const stored = intent({ status: "AWAITING_PAYMENT", initiationState: "COMPLETE" });
  const handler = checkFundingIntent({
    funding: {
      async requestVerification() {
        return { intent: stored, scheduled: true };
      },
      async repairCreditedIntent() {
        return stored;
      },
    },
    wallets: {},
    flutterwave: { async verifyTransactionByReference() {} },
    confirmDeposit: () => new Promise(() => {}),
    verificationTimeoutMs: 5,
  });
  const req = request();
  req.params = { intentId: "fund_123" };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.verificationScheduled, true);
  assert.equal(res.body.verificationPending, true);
  assert.equal(res.body.intent.status, "AWAITING_PAYMENT");
});

test("funding status GET returns a self-healed credited intent", async () => {
  let repairCalls = 0;
  const handler = getFundingIntent({
    funding: {
      async repairCreditedIntent(input) {
        repairCalls += 1;
        assert.deepEqual(input, {
          intentId: "fund_123",
          userId: "student_1",
        });
        return intent({ status: "CREDITED", creditedAmount: 1500 });
      },
    },
  });
  const req = request();
  req.params = { intentId: "fund_123" };
  const res = responseCapture();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.intent.status, "CREDITED");
  assert.equal(repairCalls, 1);
});
