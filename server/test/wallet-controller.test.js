const test = require("node:test");
const assert = require("node:assert/strict");

const walletController = require("../walletController");
const { encryptBankAccountNumber } = require("../bankAccountCrypto");
const {
  createWithdrawalDispatchFingerprint,
} = require("../withdrawalDispatchIdentity");
const { createTestLogger } = require("../test-support/helpers");

function createTestWithdrawalDispatchFingerprint({
  withdrawalId,
  attemptId,
  bankAccountId,
  bankCode,
  encryptedAccountNumber,
  amountNaira,
  reference,
  idempotencyKey,
  traceId,
}) {
  return createWithdrawalDispatchFingerprint({
    withdrawalId,
    attemptId,
    driverId: "driver_1",
    bankAccountId,
    bankCode,
    encryptedAccountNumber,
    amountNaira,
    currency: "NGN",
    callbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    narration: "UniRide Driver Withdrawal",
    reference,
    idempotencyKey,
    traceId,
  });
}

function createJsonResponseCapture() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createCapturingLogger() {
  const entries = [];
  return {
    entries,
    info(payload) {
      entries.push({ level: "info", ...payload });
    },
    debug(payload) {
      entries.push({ level: "debug", ...payload });
    },
    warn(payload) {
      entries.push({ level: "warn", ...payload });
    },
    error(payload) {
      entries.push({ level: "error", ...payload });
    },
  };
}

function withPaymentAttemptTracking(wallets) {
  return {
    async getUserProfile() {
      return { name: "Ada Student", role: "student" };
    },
    async getDriverPaymentProfile() {
      return {
        displayName: "Ada Driver",
        isActive: true,
        canReceivePayment: true,
      };
    },
    async startWalletPaymentAttempt() {
      throw new Error("payDriver must not persist a received attempt");
    },
    async markWalletPaymentAttemptAuthorized() {
      throw new Error("payDriver must not persist an authorized attempt");
    },
    async markWalletPaymentAttemptFailed() {},
    ...wallets,
  };
}

const FIXED_WITHDRAWAL_REQUEST_NOW = () =>
  Date.parse("2026-08-17T10:00:00.000Z");

async function getMissingWithdrawalStatus() {
  return {
    status: "not_found",
    terminal: false,
    withdrawal: null,
  };
}

test("getWallet requires an authenticated Firebase user", async () => {
  const handler = walletController.getWallet({
    wallets: {
      async ensureWallet() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: null }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Authentication required." });
});

test("createWithdrawalReference returns an alphanumeric Flutterwave-safe reference", () => {
  const reference = walletController.createWithdrawalReference({
    driverId: "BkbcnydAexgwYFsARKhN2KdaeNl2",
    nowMs: Date.parse("2026-06-01T10:15:00.000Z"),
    randomToken: "73913a50bb",
  });

  assert.equal(reference, "UNIRIDEWDBkbcnydA2026060173913a50bb");
  assert.match(reference, /^[A-Za-z0-9]+$/);
});

test("getDriverQrProfile returns 404 when driver has not generated a QR profile", async () => {
  const handler = walletController.getDriverQrProfile({
    wallets: {
      async getDriverPaymentProfile(userId) {
        assert.equal(userId, "driver_1");
        return null;
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: { uid: "driver_1" } }, res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, {
    error: "Driver QR code has not been generated.",
    code: "DRIVER_QR_NOT_GENERATED",
  });
});

test("getDriverQrProfile returns only safe driver QR profile fields", async () => {
  const handler = walletController.getDriverQrProfile({
    wallets: {
      async getDriverPaymentProfile(userId) {
        assert.equal(userId, "driver_1");
        return {
          driverId: "driver_1",
          paymentCode: "a1b2c",
          qrPayload: "uniride://pay/code/a1b2c",
          displayName: "Ada Driver",
          vehicleLabel: "Toyota Corolla",
          plateNumberLast4: "1234",
          photoUrl: null,
          isActive: true,
          canReceivePayment: true,
          createdAt: "server-time",
          updatedAt: "server-time",
          phone: "+2348012345678",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: { uid: "driver_1" } }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    profile: {
      driverId: "driver_1",
      paymentCode: "a1b2c",
      qrPayload: "uniride://pay/code/a1b2c",
      displayName: "Ada Driver",
      vehicleLabel: "Toyota Corolla",
      plateNumberLast4: "1234",
      photoUrl: null,
      isActive: true,
      canReceivePayment: true,
    },
  });
});

test("generateDriverQrProfile creates a rider-owned safe QR profile", async () => {
  let createdProfileInput;
  const handler = walletController.generateDriverQrProfile({
    wallets: {
      async getUserProfile(userId) {
        assert.equal(userId, "driver_1");
        return {
          name: "Ada Driver",
          role: "rider",
          plateNumber: "ABC-1234",
          vehicleLabel: "Toyota Corolla",
          photoUrl: null,
        };
      },
      async getDriverPaymentProfile(userId) {
        assert.equal(userId, "driver_1");
        return null;
      },
      async ensureDriverPaymentProfile(input) {
        createdProfileInput = input;
        return {
          driverId: input.driverId,
          paymentCode: "a1b2c",
          qrPayload: "uniride://pay/code/a1b2c",
          displayName: input.displayName,
          vehicleLabel: input.vehicleLabel,
          plateNumberLast4: "1234",
          photoUrl: input.photoUrl,
          isActive: true,
          canReceivePayment: true,
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: { uid: "driver_1", appRole: "rider" } }, res);

  assert.equal(res.statusCode, 201);
  assert.deepEqual(createdProfileInput, {
    driverId: "driver_1",
    displayName: "Ada Driver",
    vehicleLabel: "Toyota Corolla",
    plateNumber: "ABC-1234",
    photoUrl: null,
  });
  assert.deepEqual(res.body, {
    profile: {
      driverId: "driver_1",
      paymentCode: "a1b2c",
      qrPayload: "uniride://pay/code/a1b2c",
      displayName: "Ada Driver",
      vehicleLabel: "Toyota Corolla",
      plateNumberLast4: "1234",
      photoUrl: null,
      isActive: true,
      canReceivePayment: true,
    },
  });
});

test("generateDriverQrProfile rejects disabled existing payment profiles", async () => {
  const handler = walletController.generateDriverQrProfile({
    wallets: {
      async getDriverPaymentProfile(userId) {
        assert.equal(userId, "driver_1");
        return {
          driverId: "driver_1",
          paymentCode: "a1b2c",
          qrPayload: "uniride://pay/code/a1b2c",
          displayName: "Ada Driver",
          isActive: false,
          canReceivePayment: false,
        };
      },
      async getUserProfile() {
        throw new Error("should not load profile for disabled driver payment");
      },
      async ensureDriverPaymentProfile() {
        throw new Error("should not regenerate disabled driver payment");
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: { uid: "driver_1", appRole: "rider" } }, res);

  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {
    error: "Driver payment receiving is disabled.",
    code: "DRIVER_PAYMENT_DISABLED",
  });
});

test("getDriverPaymentProfile returns safe profile fields for scanned QR", async () => {
  const handler = walletController.getDriverPaymentProfile({
    wallets: {
      async getDriverPaymentProfile(driverId) {
        assert.equal(driverId, "driver_1");
        return {
          driverId: "driver_1",
          paymentCode: "a1b2c",
          qrPayload: "uniride://pay/code/a1b2c",
          displayName: "Ada Driver",
          vehicleLabel: "Toyota Corolla",
          plateNumberLast4: "1234",
          photoUrl: null,
          isActive: true,
          canReceivePayment: true,
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    { auth: { uid: "student_1" }, params: { driverId: "driver_1" } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    profile: {
      driverId: "driver_1",
      displayName: "Ada Driver",
      paymentCode: "a1b2c",
      photoUrl: null,
      vehicleLabel: "Toyota Corolla",
      plateNumberLast4: "1234",
      canReceivePayment: true,
    },
  });
});

test("parsePayDriverBody enforces one normalized recipient locator", () => {
  const common = {
    amount: 300,
    clientRequestId: "qrpay_student_123",
    pin: "1234",
  };

  assert.deepEqual(
    walletController.parsePayDriverBody({ ...common, paymentCode: " A1B2C " }),
    {
      ok: true,
      driverId: null,
      paymentCode: "a1b2c",
      amount: 300,
      clientRequestId: "qrpay_student_123",
      pin: "1234",
    }
  );
  assert.equal(
    walletController.parsePayDriverBody(common).ok,
    false
  );
  assert.equal(
    walletController.parsePayDriverBody({
      ...common,
      driverId: "driver_1",
      paymentCode: "a1b2c",
    }).ok,
    false
  );
  assert.equal(
    walletController.parsePayDriverBody({
      ...common,
      paymentCode: "a1b2c",
      recipient: "driver_1",
    }).ok,
    false
  );
});

test("wallet PIN setup stores a hash and payDriver verifies PIN before charging", async () => {
  let storedSecurity;
  const setupHandler = walletController.setupWalletPin({
    wallets: {
      async getWalletSecurity(userId) {
        assert.equal(userId, "student_1");
        return null;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failures during first PIN setup");
      },
      async setWalletPin(input) {
        storedSecurity = input;
        return input;
      },
    },
    logger: createTestLogger(),
  });
  const setupRes = createJsonResponseCapture();

  await setupHandler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: { pin: "1234" },
    },
    setupRes
  );

  assert.equal(setupRes.statusCode, 200);
  assert.equal(setupRes.body.pinSet, true);
  assert.equal(storedSecurity.userId, "student_1");
  assert.notEqual(storedSecurity.walletPinHash, "1234");
  assert.equal(storedSecurity.walletPinAlgorithm, "scrypt_v1");

  let paymentInput;
  const payLogger = createCapturingLogger();
  const payHandler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity(userId) {
        assert.equal(userId, "student_1");
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failures with correct PIN");
      },
      async payDriverWithWallet(input) {
        paymentInput = input;
        return {
          idempotent: false,
          txId: input.txId,
          driverId: input.driverId,
          driverDisplayName: "Ada Driver",
          amount: input.amount,
          driverAmount: input.amount,
          commissionAmount: 0,
          serviceChargeAmount: 10,
          walletDebitAmount: input.amount + 10,
          walletBalance: 1200,
          transactionDiagnostics: { attemptCount: 2, durationMs: 7 },
        };
      },
    }),
    logger: payLogger,
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const payRes = createJsonResponseCapture();

  await payHandler(
    {
      auth: { uid: "student_1", appRole: "student" },
      requestId: "lt-run-hot_6-0",
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_123",
        pin: "1234",
      },
    },
    payRes
  );

  assert.equal(payRes.statusCode, 200);
  assert.equal(payRes.body.success, true);
  assert.equal(payRes.body.driverId, "driver_1");
  assert.equal(payRes.body.driverDisplayName, "Ada Driver");
  assert.equal(paymentInput.studentId, "student_1");
  assert.equal(paymentInput.driverId, "driver_1");
  assert.equal(paymentInput.amount, 300);
  assert.equal(paymentInput.clientRequestId, "qrpay_student_123");
  assert.equal(paymentInput.studentDisplayName, "Ada Student");
  assert.equal("commissionAmount" in paymentInput, false);
  assert.equal("serviceChargeAmount" in paymentInput, false);
  assert.equal("walletDebitAmount" in paymentInput, false);
  assert.equal(paymentInput.pinFailureStateToClear, null);
  const successLog = payLogger.entries.find((entry) => entry.event === "wallet_pay_driver_success");
  assert.equal(successLog.requestId, "lt-run-hot_6-0");
  assert.equal(successLog.loadTestPhase, "hot_6");
  assert.equal(successLog.transactionAttemptCount, 2);
  assert.equal(successLog.transactionDurationMs, 7);
  assert.equal(successLog.preTransactionDurationMs, 0);
  assert.equal(successLog.totalDurationMs, 0);
  assert.equal(payLogger.entries.some((entry) => entry.pin === "1234"), false);
  assert.equal(JSON.stringify(payLogger.entries).includes("qrpay_student_123"), false);
});

test("payDriver resolves a payment code once and returns authoritative identity", async () => {
  const security = await walletController.createWalletPinHash("1234");
  const logger = createCapturingLogger();
  let resolutionCount = 0;
  let paymentInput = null;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async resolveDriverIdByPaymentCode(paymentCode) {
        resolutionCount += 1;
        assert.equal(paymentCode, "a1b2c");
        return "driver_1";
      },
      async getDriverPaymentProfile() {
        throw new Error("controller must not load a driver profile");
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async payDriverWithWallet(input) {
        paymentInput = input;
        return {
          idempotent: false,
          txId: input.txId,
          driverId: input.driverId,
          driverDisplayName: "Ada Driver",
          amount: input.amount,
          driverAmount: input.amount,
          commissionAmount: 0,
          serviceChargeAmount: 10,
          walletDebitAmount: input.amount + 10,
          totalPlatformFeeAmount: 10,
          walletBalance: 1200,
        };
      },
    }),
    logger,
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        paymentCode: "A1B2C",
        amount: 300,
        clientRequestId: "qrpay_student_code_123",
        pin: "1234",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(resolutionCount, 1);
  assert.equal(paymentInput.driverId, "driver_1");
  assert.equal(res.body.driverId, "driver_1");
  assert.equal(res.body.driverDisplayName, "Ada Driver");
  assert.equal(JSON.stringify(logger.entries).includes("a1b2c"), false);
});

test("payDriver logs failed transaction diagnostics without changing the public error", async () => {
  const security = await walletController.createWalletPinHash("1234");
  const logger = createCapturingLogger();
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async payDriverWithWallet(input) {
        input.transactionDiagnosticsSink.attemptCount = 3;
        input.transactionDiagnosticsSink.durationMs = 19;
        const error = new Error("Firestore transaction contention exhausted retries.");
        error.code = "ABORTED";
        throw error;
      },
    }),
    logger,
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const res = createJsonResponseCapture();

  await handler({
    auth: { uid: "student_1", appRole: "student" },
    requestId: "lt_qrload1_fault_restart_1",
    body: {
      driverId: "driver_1",
      amount: 300,
      clientRequestId: "qrpay_failed_diagnostics_123",
      pin: "1234",
    },
  }, res);

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, {
    error: "Unable to pay driver.",
    code: "PAY_DRIVER_FAILED",
  });
  const failure = logger.entries.find((entry) => entry.event === "wallet_pay_driver_failed");
  assert.equal(failure.loadTestPhase, "fault_restart");
  assert.equal(failure.storeErrorCode, "ABORTED");
  assert.equal(failure.transactionAttemptCount, 3);
  assert.equal(failure.transactionDurationMs, 19);
});

test("payDriver records a controlled spending pause as a definitive failure", async () => {
  const security = await walletController.createWalletPinHash("1234");
  let recordedFailure = null;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async markWalletPaymentAttemptFailed(input) {
        recordedFailure = input;
      },
      async payDriverWithWallet() {
        const error = new Error("Wallet spending is paused.");
        error.code = "WALLET_SPENDING_PAUSED";
        throw error;
      },
    }),
    logger: createTestLogger(),
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const res = createJsonResponseCapture();

  await handler({
    auth: { uid: "student_1", appRole: "student" },
    body: {
      driverId: "driver_1",
      amount: 300,
      clientRequestId: "qrpay_paused_123",
      pin: "1234",
    },
  }, res);

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, {
    error: "Wallet payments are temporarily paused.",
    code: "WALLET_SPENDING_PAUSED",
  });
  assert.equal(recordedFailure.failureCode, "WALLET_SPENDING_PAUSED");
  assert.equal(recordedFailure.reviewRequired, false);
});

test("payDriver preserves PIN errors when payment-code resolution finds nothing", async () => {
  const security = await walletController.createWalletPinHash("1234");
  let transferCalled = false;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async resolveDriverIdByPaymentCode() {
        return null;
      },
      async recordWalletPinFailure() {
        return { ...security, pinFailedAttempts: 1 };
      },
      async payDriverWithWallet() {
        transferCalled = true;
      },
    }),
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        paymentCode: "a1b2c",
        amount: 300,
        clientRequestId: "qrpay_student_code_456",
        pin: "9999",
      },
    },
    res
  );

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "INVALID_WALLET_PIN");
  assert.equal(transferCalled, false);
});

test("payDriver rejects an unknown payment code after PIN authorization", async () => {
  const security = await walletController.createWalletPinHash("1234");
  let transferCalled = false;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async resolveDriverIdByPaymentCode() {
        return null;
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async payDriverWithWallet() {
        transferCalled = true;
      },
    }),
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        paymentCode: "a1b2c",
        amount: 300,
        clientRequestId: "qrpay_student_code_789",
        pin: "1234",
      },
    },
    res
  );

  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, "DRIVER_PROFILE_NOT_FOUND");
  assert.equal(transferCalled, false);
});

test("payDriver delegates dirty PIN-state cleanup to the payment transaction", async () => {
  const pinLastFailedAt = new Date("2026-09-21T10:00:00.000Z");
  const security = {
    ...(await walletController.createWalletPinHash("1234")),
    pinFailedAttempts: 2,
    pinLockedUntil: null,
    pinLastFailedAt,
  };
  let paymentInput = null;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async payDriverWithWallet(input) {
        paymentInput = input;
        return {
          idempotent: false,
          txId: input.txId,
          ...input,
          driverDisplayName: "Ada Driver",
          walletBalance: 1200,
        };
      },
    }),
    logger: createTestLogger(),
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_dirty_pin_state",
        pin: "1234",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(paymentInput.pinFailureStateToClear, {
    pinFailedAttempts: 2,
    pinLockedUntil: null,
    pinLastFailedAt,
  });
});

test("tokenless payments use server-authoritative fixed pricing", async () => {
  const security = await walletController.createWalletPinHash("1234");
  let transferInput = null;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return security;
      },
      async recordWalletPinFailure() {
        throw new Error("correct PIN should not record a failure");
      },
      async resetWalletPinFailures() {
        throw new Error("clean PIN state must not be rewritten");
      },
      async payDriverWithWallet(input) {
        transferInput = input;
        return {
          idempotent: false,
          txId: input.txId,
          driverId: input.driverId,
          driverDisplayName: "Ada Driver",
          amount: input.amount,
          driverAmount: input.amount,
          commissionAmount: 0,
          serviceChargeAmount: 10,
          walletDebitAmount: input.amount + 10,
          totalPlatformFeeAmount: 10,
          pricingPolicyVersion: "qr_payment_v4",
          walletBalance: 1195,
        };
      },
    }),
    logger: createTestLogger(),
    now: () => 123456789,
    randomToken: () => "abcdef12",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_123",
        pin: "1234",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(transferInput.studentDisplayName, "Ada Student");
  assert.equal("walletDebitAmount" in transferInput, false);
  assert.equal(res.body.serviceChargeAmount, 10);
  assert.equal(res.body.walletDebitAmount, 310);
  assert.equal(res.body.driverAmount, 300);
  assert.equal(res.body.commissionAmount, 0);
});

test("payDriver rejects removed pricing-token fields before any wallet work", async () => {
  let storeCalled = false;
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        storeCalled = true;
        return null;
      },
      async recordWalletPinFailure() {},
      async payDriverWithWallet() {},
    }),
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_removed_quote",
        pin: "1234",
        pricingQuoteToken: "removed",
      },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(storeCalled, false);
});

test("payDriver rejects wrong wallet PIN before moving money", async () => {
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure(input) {
        assert.equal(input.userId, "student_1");
        assert.equal(input.maxAttempts, 5);
        assert.equal(input.lockDurationMs, 15 * 60 * 1000);
        return { ...storedSecurity, pinFailedAttempts: 1 };
      },
      async resetWalletPinFailures() {
        throw new Error("should not reset failures with wrong PIN");
      },
      async markWalletPaymentAttemptFailed() {
        throw new Error("wrong PIN must stay in wallet-security tracking");
      },
      async payDriverWithWallet() {
        throw new Error("should not move money with wrong PIN");
      },
    }),
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_123",
        pin: "9999",
      },
    },
    res
  );

  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {
    error: "Wallet PIN is incorrect.",
    code: "INVALID_WALLET_PIN",
  });
});

test("getPayDriverStatus returns an idempotent successful QR payment", async () => {
  const handler = walletController.getPayDriverStatus({
    wallets: {
      async getPayDriverPaymentStatus(input) {
        assert.deepEqual(input, {
          studentId: "student_1",
          clientRequestId: "qrpay_student_123",
          driverId: "driver_1",
          amount: 300,
        });
        return {
          status: "successful",
          txId: "wtx_qr_123",
          clientRequestId: "qrpay_student_123",
          driverId: "driver_1",
          driverDisplayName: "Ada Driver",
          amount: 300,
          driverAmount: 280,
          commissionAmount: 20,
          walletBalance: 1200,
          currency: "NGN",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      params: { clientRequestId: "qrpay_student_123" },
      query: { driverId: "driver_1", amount: "300" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    status: "successful",
    txId: "wtx_qr_123",
    clientRequestId: "qrpay_student_123",
    driverId: "driver_1",
    driverDisplayName: "Ada Driver",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    walletBalance: 1200,
    currency: "NGN",
  });
});

test("getPayDriverStatus returns pending for unresolved QR payment attempts", async () => {
  const handler = walletController.getPayDriverStatus({
    wallets: {
      async getPayDriverPaymentStatus(input) {
        assert.equal(input.studentId, "student_1");
        assert.equal(input.clientRequestId, "qrpay_student_123");
        return {
          status: "pending",
          clientRequestId: "qrpay_student_123",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      params: { clientRequestId: "qrpay_student_123" },
      query: {},
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    status: "pending",
    clientRequestId: "qrpay_student_123",
  });
});

test("setupWalletPin requires current PIN before replacing an existing PIN", async () => {
  let storedSecurity = await walletController.createWalletPinHash("1234");
  storedSecurity = {
    userId: "student_1",
    ...storedSecurity,
    pinFailedAttempts: 0,
    pinLockedUntil: null,
  };
  const handler = walletController.setupWalletPin({
    wallets: {
      async getWalletSecurity(userId) {
        assert.equal(userId, "student_1");
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failures with correct current PIN");
      },
      async setWalletPin(input) {
        storedSecurity = { ...storedSecurity, ...input };
        return storedSecurity;
      },
    },
    logger: createTestLogger(),
  });

  const overwriteRes = createJsonResponseCapture();
  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: { pin: "5678" },
    },
    overwriteRes
  );
  assert.equal(overwriteRes.statusCode, 409);
  assert.deepEqual(overwriteRes.body, {
    error: "Current PIN is required to change wallet PIN.",
    code: "WALLET_PIN_ALREADY_SET",
  });

  const changeRes = createJsonResponseCapture();
  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: { currentPin: "1234", newPin: "5678" },
    },
    changeRes
  );

  assert.equal(changeRes.statusCode, 200);
  assert.equal(changeRes.body.pinSet, true);
  assert.equal(await walletController.verifyWalletPin("5678", storedSecurity), true);
});

test("payDriver locks wallet PIN after repeated failed attempts", async () => {
  const storedSecurity = {
    userId: "student_1",
    ...(await walletController.createWalletPinHash("1234")),
    pinFailedAttempts: 4,
    pinLockedUntil: null,
  };
  const handler = walletController.payDriver({
    wallets: withPaymentAttemptTracking({
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure(input) {
        assert.equal(input.userId, "student_1");
        return {
          ...storedSecurity,
          pinFailedAttempts: 5,
          pinLockedUntil: new Date(input.nowMs + input.lockDurationMs),
        };
      },
      async resetWalletPinFailures() {
        throw new Error("should not reset failures with wrong PIN");
      },
      async payDriverWithWallet() {
        throw new Error("should not move money with wrong PIN");
      },
    }),
    logger: createTestLogger(),
    now: () => 123456789,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      body: {
        driverId: "driver_1",
        amount: 300,
        clientRequestId: "qrpay_student_123",
        pin: "9999",
      },
    },
    res
  );

  assert.equal(res.statusCode, 423);
  assert.deepEqual(res.body, {
    error: "Wallet PIN is temporarily locked. Try again later.",
    code: "WALLET_PIN_LOCKED",
  });
});

test("getWallet ensures and returns the authenticated user's wallet", async () => {
  const calls = [];
  const expectedWallet = {
    userId: "student_1",
    role: "student",
    currency: "NGN",
    availableBalance: 0,
  };
  const handler = walletController.getWallet({
    wallets: {
      async ensureWallet(input) {
        calls.push(input);
        return expectedWallet;
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [{ userId: "student_1", role: "student" }]);
  assert.deepEqual(res.body, { wallet: expectedWallet });
});

test("createDepositReference creates traceable transaction identifiers", () => {
  const reference = walletController.createDepositReference({
    userId: "student:1",
    nowMs: 1770000000000,
    randomToken: "abc123",
  });

  assert.deepEqual(reference, {
    txId: "dep_1770000000000_abc123",
    txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
  });
});

test("buildDepositResultDeepLink forwards Flutterwave redirect parameters", () => {
  const deepLink = walletController.buildDepositResultDeepLink({
    baseUrl: "uniride://deposit-result",
    status: "successful",
    txRef: "UNIRIDE_DEP_student_1_123",
    transactionId: "123456789",
  });

  assert.equal(
    deepLink,
    "uniride://deposit-result?status=successful&tx_ref=UNIRIDE_DEP_student_1_123&transaction_id=123456789"
  );
});

test("initiateDeposit creates a pending deposit for the authenticated user", async () => {
  const calls = [];
  const storedLinks = [];
  const flutterwaveCalls = [];
  const logger = createCapturingLogger();
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit(input) {
        calls.push(input);
        return {
          txId: input.txId,
          txRef: input.txRef,
          amount: input.amount,
          currency: "NGN",
          status: "pending",
          credited: false,
        };
      },
      async getUserProfile(userId) {
        assert.equal(userId, "student_1");
        return {
          name: "Student One",
          phone: "+2348012345678",
        };
      },
      async setDepositPaymentLink(input) {
        storedLinks.push(input);
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment(input) {
        flutterwaveCalls.push(input);
        return {
          paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
        };
      },
    },
    logger,
    minDepositNgn: 100,
    maxDepositNgn: 20000,
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
    now: () => 1770000000000,
    randomToken: () => "abc123",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      user: {
        email: "student@example.com",
      },
      body: {
        amount: 1500,
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.deepEqual(calls, [
    {
      txId: "dep_1770000000000_abc123",
      txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
      userId: "student_1",
      role: "student",
      amount: 1500,
      source: "wallet_screen",
    },
  ]);
  assert.deepEqual(flutterwaveCalls, [
    {
      txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
      amountNaira: 1500,
      redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
      customerEmail: "student@example.com",
      customerName: "Student One",
      customerPhone: "+2348012345678",
      meta: {
        userId: "student_1",
        purpose: "wallet_deposit",
        walletTransactionId: "dep_1770000000000_abc123",
      },
      paymentOptions: "banktransfer, card, ussd",
    },
  ]);
  assert.deepEqual(storedLinks, [
    {
      txId: "dep_1770000000000_abc123",
      userId: "student_1",
      txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
      paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
    },
  ]);
  assert.deepEqual(res.body, {
    success: true,
    txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
    paymentLink: "https://checkout.flutterwave.com/v3/hosted/pay/test",
    amount: 1500,
    commissionAmount: 0,
    creditedAmount: 1500,
    currency: "NGN",
  });
  assert.deepEqual(
    logger.entries.filter((entry) =>
      [
        "wallet_deposit_initiated",
        "wallet_deposit_checkout_created",
      ].includes(entry.event)
    ),
    [
      {
        level: "info",
        event: "wallet_deposit_initiated",
        userId: "student_1",
        txId: "dep_1770000000000_abc123",
        txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
        amount: 1500,
        grossAmount: 1500,
        commissionAmount: 0,
        creditedAmount: 1500,
        currency: "NGN",
      },
      {
        level: "info",
        event: "wallet_deposit_checkout_created",
        userId: "student_1",
        txId: "dep_1770000000000_abc123",
        txRef: "UNIRIDE_DEP_student_1_1770000000000_abc123",
        amount: 1500,
        grossAmount: 1500,
        commissionAmount: 0,
        creditedAmount: 1500,
        currency: "NGN",
        provider: "flutterwave",
      },
    ]
  );
});

test("initiateDeposit rejects unauthenticated users", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler({ auth: null, body: { amount: 1000 } }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Authentication required." });
});

test("initiateDeposit rejects users without deposit roles", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "user_1",
        appRole: null,
      },
      body: { amount: 1000 },
    },
    res
  );

  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "User is not allowed to deposit." });
});

test("initiateDeposit rejects extra request fields", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      body: {
        amount: 1000,
        currency: "NGN",
      },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { error: "Only amount and receiptEmail are accepted." });
});

test("initiateDeposit prefers a supplied contact email and otherwise uses the alias", async () => {
  const flutterwaveCalls = [];
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit(input) {
        return {
          txId: input.txId,
          txRef: input.txRef,
          amount: input.amount,
          currency: "NGN",
          status: "pending",
          credited: false,
        };
      },
      async getUserProfile() {
        return { name: "Driver One", phone: "+2348012345678" };
      },
      async setDepositPaymentLink() {},
    },
    flutterwave: {
      async initializeWalletDepositPayment(input) {
        flutterwaveCalls.push(input);
        return { paymentLink: "https://checkout.flutterwave.com/phone-driver" };
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
    now: () => 1770000000000,
    randomToken: () => "phone123",
  });
  const scenarios = [
    {
      auth: { uid: "driver_1", appRole: "rider" },
      alias: "driver-v1-secretalias@uniride-production.firebaseapp.com",
      receiptEmail: "driver.receipts@example.com",
    },
    {
      auth: { uid: "student_1", appRole: "student" },
      alias: "student-v1-secretalias@uniride-production.firebaseapp.com",
      receiptEmail: "student.receipts@example.com",
    },
    {
      auth: { uid: "student_2", appRole: "student" },
      alias: "student-v1-secondalias@uniride-production.firebaseapp.com",
      receiptEmail: null,
    },
  ];

  for (const scenario of scenarios) {
    const res = createJsonResponseCapture();
    await handler({
      auth: scenario.auth,
      user: { email: scenario.alias },
      body: {
        amount: 1000,
        ...(scenario.receiptEmail == null ? {} : { receiptEmail: scenario.receiptEmail }),
      },
    }, res);

    assert.equal(res.statusCode, 201);
    assert.equal(
      flutterwaveCalls.at(-1).customerEmail,
      scenario.receiptEmail ?? scenario.alias,
    );
  }

  assert.equal(flutterwaveCalls.length, scenarios.length);
});

test("deposit parsing accepts an omitted contact or alias but rejects malformed email", () => {
  for (const alias of [
    "driver-v1-secretalias@uniride-production.firebaseapp.com",
    "student-v1-secretalias@uniride-production.firebaseapp.com",
  ]) {
    assert.equal(walletController.parseDepositAmount({ amount: 1000 }).ok, true);
    assert.equal(
      walletController.parseDepositAmount({ amount: 1000, receiptEmail: alias }).ok,
      true
    );
  }
  assert.equal(
    walletController.parseDepositAmount({ amount: 1000, receiptEmail: "not-an-email" }).ok,
    false
  );
});

test("initiateDeposit enforces configured deposit limits", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    minDepositNgn: 500,
    maxDepositNgn: 2000,
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });

  const low = createJsonResponseCapture();
  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      body: { amount: 499 },
    },
    low
  );

  const high = createJsonResponseCapture();
  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      body: { amount: 2001 },
    },
    high
  );

  assert.equal(low.statusCode, 400);
  assert.deepEqual(low.body, { error: "Minimum deposit is 500 NGN." });
  assert.equal(high.statusCode, 400);
  assert.deepEqual(high.body, { error: "Maximum deposit is 2000 NGN." });
});

test("initiateDeposit rejects checkout creation when customer email is missing", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      user: {},
      body: { amount: 1000 },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    error: "A valid customer email is required to start a Flutterwave checkout.",
  });
});

test("initiateDeposit rejects checkout creation when payment provider is not configured", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
        appRole: "student",
      },
      user: {
        email: "student@example.com",
      },
      body: { amount: 1000 },
    },
    res
  );

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "Payment provider is not configured." });
});

test("initiateDeposit returns a stable conflict after account deletion starts", async () => {
  const handler = walletController.initiateDeposit({
    wallets: {
      async createPendingDeposit() {
        const error = new Error("Account deletion is in progress.");
        error.code = "wallet/account-deletion-pending";
        throw error;
      },
    },
    flutterwave: {
      async initializeWalletDepositPayment() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    redirectUrl: "https://api.uniride.app/payments/flutterwave/redirect",
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "student_1", appRole: "student" },
      user: { email: "student@example.com" },
      body: { amount: 1000 },
    },
    res
  );

  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, {
    error: "Account deletion is in progress.",
    code: "ACCOUNT_DELETION_PENDING",
  });
});

test("verifyDeposit confirms the authenticated user's deposit and returns wallet balance", async () => {
  const confirmCalls = [];
  const handler = walletController.verifyDeposit({
    wallets: {
      async findDepositByTxRef(txRef) {
        assert.equal(txRef, "UNIRIDE_DEP_student_1_123");
        return {
          txId: "dep_123",
          userId: "student_1",
          txRef,
        };
      },
      async getWallet() {
        throw new Error("should not be called when result includes balance");
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    async confirmDeposit(input) {
      confirmCalls.push(input);
      return {
        status: "successful",
        walletBalance: 2500,
      };
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
      },
      body: {
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].txRef, "UNIRIDE_DEP_student_1_123");
  assert.equal(confirmCalls[0].transactionId, "123456789");
  assert.deepEqual(res.body, {
    success: true,
    status: "successful",
    walletBalance: 2500,
  });
});

test("verifyDeposit returns pending without wallet balance while provider is still confirming", async () => {
  const handler = walletController.verifyDeposit({
    wallets: {
      async findDepositByTxRef(txRef) {
        return {
          txId: "dep_123",
          userId: "student_1",
          txRef,
        };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    async confirmDeposit() {
      return {
        status: "pending",
        message: "Payment is still being confirmed.",
      };
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
      },
      body: {
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: false,
    status: "pending",
    message: "Payment is still being confirmed.",
  });
});

test("verifyDeposit hides deposits owned by another user", async () => {
  const handler = walletController.verifyDeposit({
    wallets: {
      async findDepositByTxRef(txRef) {
        return {
          txId: "dep_123",
          userId: "student_2",
          txRef,
        };
      },
    },
    flutterwave: {
      async verifyTransactionById() {
        throw new Error("should not be called");
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
    async confirmDeposit() {
      throw new Error("should not be called");
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
      },
      body: {
        txRef: "UNIRIDE_DEP_student_2_123",
        transactionId: "123456789",
      },
    },
    res
  );

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: "Deposit not found." });
});

test("verifyDeposit rejects invalid request bodies", async () => {
  const handler = walletController.verifyDeposit({
    wallets: {
      async findDepositByTxRef() {
        throw new Error("should not be called");
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
      },
      body: {
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
        amount: 1500,
      },
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    error: "Only txRef and transactionId are accepted.",
  });
});

test("verifyDeposit rejects missing payment provider configuration", async () => {
  const handler = walletController.verifyDeposit({
    wallets: {
      async findDepositByTxRef() {
        throw new Error("should not be called");
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: {
        uid: "student_1",
      },
      body: {
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
      },
    },
    res
  );

  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "Payment provider is not configured." });
});

test("listAdminDeposits classifies the supported deposit issue checks", async () => {
  const base = {
    userId: "student_1",
    type: "deposit",
    provider: "flutterwave",
    amount: 1000,
    currency: "NGN",
    status: "pending",
    credited: false,
  };
  const deposits = [
    {
      ...base,
      txId: "dep_incomplete",
      txRef: "ref_incomplete",
      providerStatus: "not_found",
    },
    {
      ...base,
      txId: "dep_provider_pending",
      txRef: "ref_provider_pending",
      providerStatus: "pending",
    },
    {
      ...base,
      txId: "dep_not_credited",
      txRef: "ref_not_credited",
      providerStatus: "successful",
    },
    {
      ...base,
      txId: "dep_review",
      txRef: "ref_review",
      status: "review_required",
      providerStatus: "successful",
      failureReason: "Amount mismatch.",
    },
    {
      ...base,
      txId: "dep_healthy",
      txRef: "ref_healthy",
      status: "successful",
      credited: true,
      providerStatus: "successful",
    },
  ];
  const handler = walletController.listAdminDeposits({
    wallets: {
      async listAdminDeposits() {
        return deposits;
      },
      async getUserProfile() {
        return { name: "Ada Student", role: "student" };
      },
      async getWallet() {
        return {
          userId: "student_1",
          role: "student",
          currency: "NGN",
          availableBalance: 2000,
          totalDeposited: 2000,
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ query: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.body.deposits.map((deposit) => deposit.resolutionBucket),
    [
      "user_did_not_complete_payment",
      "paid_provider_not_confirmed",
      "provider_confirmed_not_credited",
      "unsafe_to_auto_credit",
      "healthy",
    ]
  );
  assert.equal(res.body.summary.checks.provider_confirmed_not_credited, 1);
  assert.equal(res.body.summary.checks.credited_app_stale, null);
  assert.equal(
    res.body.summary.instrumentation.credited_app_stale,
    false
  );
});

test("listAdminDeposits returns cursor metadata and global summary without row enrichment", async () => {
  let pageInput;
  const handler = walletController.listAdminDeposits({
    wallets: {
      async listAdminDepositsPage(input) {
        pageInput = input;
        return {
          records: [
            {
              txId: "dep_1",
              userId: "student_1",
              type: "deposit",
              provider: "flutterwave",
              amount: 1000,
              currency: "NGN",
              status: "successful",
              credited: true,
              txRef: "ref_1",
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
            },
          ],
          pageInfo: {
            limit: 25,
            hasMore: true,
            nextCursor: "opaque-cursor",
          },
        };
      },
      async getAdminDepositSummary() {
        return {
          total: 2500,
          checks: {
            user_did_not_complete_payment: 100,
            paid_provider_not_confirmed: 20,
            provider_confirmed_not_credited: 5,
            unsafe_to_auto_credit: 2,
            healthy: 2373,
          },
        };
      },
      async getUserProfile() {
        throw new Error("list rows must not load profiles");
      },
      async getWallet() {
        throw new Error("list rows must not load wallets");
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      query: {
        limit: "25",
        cursor: "previous-cursor",
        bucket: "healthy",
        userId: "student_1",
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.deposits.length, 1);
  assert.equal(res.body.summary.total, 2500);
  assert.equal(res.body.pageInfo.nextCursor, "opaque-cursor");
  assert.equal(pageInput.cursor, "previous-cursor");
  assert.equal(pageInput.bucket, "healthy");
  assert.equal(pageInput.userId, "student_1");
});

test("getAdminDeposit flags a credited deposit with a missing ledger row", async () => {
  const handler = walletController.getAdminDeposit({
    wallets: {
      async getDepositForAdmin() {
        return {
          txId: "dep_credited",
          userId: "student_1",
          type: "deposit",
          provider: "flutterwave",
          status: "successful",
          credited: true,
          amount: 1000,
          currency: "NGN",
        };
      },
      async getUserProfile() {
        return null;
      },
      async getWallet() {
        return null;
      },
      async getDepositLedgerForAdmin() {
        return null;
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ params: { id: "dep_credited" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.deposit.resolutionBucket, "unsafe_to_auto_credit");
  assert.equal(res.body.deposit.ledger, null);
  assert.equal(res.body.fundingReview, null);
});

test("getAdminDeposit exposes native funding diagnostics only on the admin route", async () => {
  const handler = walletController.getAdminDeposit({
    wallets: {
      async getDepositForAdmin() {
        return {
          txId: "dep_review",
          userId: "student_1",
          type: "deposit",
          provider: "flutterwave",
          status: "pending",
          credited: false,
          amount: 1500,
          currency: "NGN",
          fundingIntentId: "fund_review",
          fundingStatus: "REVIEW_REQUIRED",
        };
      },
      async getUserProfile() { return null; },
      async getWallet() { return null; },
      async getDepositLedgerForAdmin() { return null; },
    },
    funding: {
      async getIntentForUser(input) {
        assert.deepEqual(input, {
          intentId: "fund_review",
          userId: "student_1",
        });
        return {
          intentId: "fund_review",
          status: "REVIEW_REQUIRED",
          initiationState: "PROVIDER_RESPONSE_INVALID",
          reviewCode: "PROVIDER_INSTRUCTIONS_INVALID",
          reviewStage: "PRE_INSTRUCTIONS",
          reviewReason: "Internal provider diagnostic for support.",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ params: { id: "dep_review" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.fundingReview.reviewCode, "PROVIDER_INSTRUCTIONS_INVALID");
  assert.equal(
    res.body.fundingReview.diagnostic,
    "Internal provider diagnostic for support."
  );
});

test("reverifyAdminDeposit reuses confirmation and returns refreshed state", async () => {
  let confirmationInput;
  let fundingUpdate;
  let readCount = 0;
  const handler = walletController.reverifyAdminDeposit({
    wallets: {
      async getDepositForAdmin() {
        readCount += 1;
        return {
          txId: "dep_123",
          userId: "student_1",
          type: "deposit",
          provider: "flutterwave",
          status: readCount === 1 ? "pending" : "successful",
          credited: readCount > 1,
          amount: 1000,
          currency: "NGN",
          txRef: "ref_123",
          fundingIntentId: "fund_123",
          flutterwaveTransactionId: 987,
          providerStatus: "successful",
        };
      },
      async getUserProfile() {
        return null;
      },
      async getWallet() {
        return { userId: "student_1", currency: "NGN", availableBalance: 1000 };
      },
      async getDepositLedgerForAdmin() {
        return { ledgerId: "ledger_dep_123" };
      },
    },
    flutterwave: {
      verifyTransactionById() {},
      verifyTransactionByReference() {},
    },
    funding: {
      async getIntentForUser(input) {
        assert.deepEqual(input, {
          intentId: "fund_123",
          userId: "student_1",
        });
        return {
          intentId: "fund_123",
          status: "REVIEW_REQUIRED",
        };
      },
      async updateIntentState(input) {
        fundingUpdate = input;
      },
    },
    async confirmDeposit(input) {
      confirmationInput = input;
      return {
        status: "successful",
        paidAmount: 1000,
        flutterwaveTransactionId: 987,
      };
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    { params: { id: "dep_123" }, auth: { uid: "admin_1" } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(confirmationInput.txRef, "ref_123");
  assert.equal(confirmationInput.transactionId, "987");
  assert.equal(fundingUpdate.status, "CREDITED");
  assert.equal(fundingUpdate.creditedAmount, 1000);
  assert.equal(res.body.deposit.resolutionBucket, "healthy");
});

test("listAdminPayments classifies failed, unresolved, and healthy wallet payments", async () => {
  const healthyPayment = {
    txId: "wtx_qr_healthy",
    type: "permanent_qr_payment",
    status: "successful",
    source: "driver_permanent_qr",
    studentId: "student_1",
    studentName: "Student One",
    driverId: "driver_1",
    amount: 300,
    driverAmount: 280,
    commissionAmount: 20,
    currency: "NGN",
    clientRequestId: "qrpay_student_healthy",
    createdAt: new Date("2026-07-20T10:00:00.000Z"),
  };
  const historicallyFlaggedPayment = {
    ...healthyPayment,
    txId: "wtx_qr_historically_flagged",
    clientRequestId: "qrpay_student_historically_flagged",
    createdAt: new Date("2026-07-20T10:00:30.000Z"),
  };
  const attempts = [
    {
      attemptId: "student_1_qrpay_failed",
      clientRequestId: "qrpay_student_failed",
      studentId: "student_1",
      driverId: "driver_1",
      amount: 300,
      driverAmount: 280,
      commissionAmount: 20,
      currency: "NGN",
      status: "failed",
      failureCode: "INSUFFICIENT_BALANCE",
      createdAt: new Date("2026-07-20T10:02:00.000Z"),
    },
    {
      attemptId: "student_1_qrpay_unknown",
      clientRequestId: "qrpay_student_unknown",
      studentId: "student_1",
      driverId: "driver_1",
      amount: 300,
      driverAmount: 280,
      commissionAmount: 20,
      currency: "NGN",
      status: "authorized",
      createdAt: new Date("2026-07-20T10:01:00.000Z"),
    },
    {
      attemptId: "student_1_qrpay_healthy",
      clientRequestId: "qrpay_student_healthy",
      studentId: "student_1",
      driverId: "driver_1",
      amount: 300,
      driverAmount: 280,
      commissionAmount: 20,
      currency: "NGN",
      status: "successful",
      transactionId: "wtx_qr_healthy",
      createdAt: healthyPayment.createdAt,
    },
    {
      attemptId: "student_1_qrpay_historically_flagged",
      clientRequestId: "qrpay_student_historically_flagged",
      studentId: "student_1",
      driverId: "driver_1",
      amount: 300,
      driverAmount: 280,
      commissionAmount: 20,
      currency: "NGN",
      status: "successful",
      adminResolutionBucket: "possible_duplicate",
      transactionId: "wtx_qr_historically_flagged",
      createdAt: historicallyFlaggedPayment.createdAt,
    },
  ];
  const handler = walletController.listAdminPayments({
    wallets: {
      async listAdminWalletPaymentAttempts() {
        return attempts;
      },
      async listAdminQrPayments() {
        return [healthyPayment, historicallyFlaggedPayment];
      },
      async getPaymentIdempotencyForAdmin({ clientRequestId }) {
        const payment = [healthyPayment, historicallyFlaggedPayment].find(
          (candidate) => candidate.clientRequestId === clientRequestId
        );
        if (!payment) return null;
        return {
          idempotencyId: `idem_${payment.txId}`,
          userId: "student_1",
          clientRequestId,
          transactionId: payment.txId,
          driverId: "driver_1",
          amount: 300,
          driverAmount: 280,
          commissionAmount: 20,
        };
      },
      async getPaymentLedgerForAdmin(txId, side) {
        return side === "student"
          ? {
              ledgerId: `ledger_${txId}_student`,
              userId: "student_1",
              transactionId: txId,
              direction: "debit",
              type: "qr_payment_sent",
              amount: 300,
              currency: "NGN",
              balanceBefore: 1000,
              balanceAfter: 700,
              counterpartyUserId: "driver_1",
            }
          : {
              ledgerId: `ledger_${txId}_driver`,
              userId: "driver_1",
              transactionId: txId,
              direction: "credit",
              type: "qr_payment_received",
              amount: 280,
              grossAmount: 300,
              commissionAmount: 20,
              currency: "NGN",
              balanceBefore: 500,
              balanceAfter: 780,
              counterpartyUserId: "student_1",
            };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ query: { limit: "50" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.payments.length, 4);
  assert.equal(res.body.summary.checks.payment_not_completed, 1);
  assert.equal(res.body.summary.checks.payment_outcome_unknown, 1);
  assert.equal(res.body.summary.checks.healthy, 1);
  assert.equal(res.body.summary.checks.possible_duplicate, 1);
  assert.equal(
    res.body.payments.find((payment) => payment.attemptId.endsWith("healthy"))
      .resolutionBucket,
    "healthy"
  );
  assert.equal(
    res.body.payments.find((payment) =>
      payment.attemptId.endsWith("historically_flagged")
    ).resolutionBucket,
    "possible_duplicate"
  );
});

test("extractFlutterwaveWebhookDepositReference reads common webhook fields", () => {
  assert.deepEqual(
    walletController.extractFlutterwaveWebhookDepositReference({
      data: {
        id: "chg_123",
        reference: "UNIRIDE_DEP_student_1_123",
      },
    }),
    {
      txRef: "UNIRIDE_DEP_student_1_123",
      transactionId: "chg_123",
    }
  );
});

test("handleFlutterwaveDepositWebhook rejects invalid signatures", async () => {
  const logger = createCapturingLogger();
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger,
    verifyWebhookSignature: () => false,
    async confirmDeposit() {
      throw new Error("should not be called");
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        data: {
          id: 123456789,
          tx_ref: "UNIRIDE_DEP_student_1_123",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Invalid webhook signature." });
  assert.deepEqual(logger.entries, [
    {
      level: "warn",
      event: "flutterwave_webhook_rejected",
      reason: "invalid_signature",
    },
  ]);
});

test("handleFlutterwaveDepositWebhook logs a delivered permanent funding webhook", async () => {
  const logger = createCapturingLogger();
  const persisted = [];
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    permanentFunding: {
      async recordWebhookEvent(input) {
        persisted.push(input);
        return {
          eventId: "pfa_webhook_123",
          chargeId: "chg_permanent_123",
        };
      },
    },
    logger,
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      rawBody: '{"type":"charge.completed"}',
      body: {
        type: "charge.completed",
        webhook_id: "wbk_123",
        data: { id: "chg_permanent_123" },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.eventId, "pfa_webhook_123");
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].body.data.id, "chg_permanent_123");
  const received = logger.entries.find(
    (entry) => entry.event === "permanent_funding_webhook_received"
  );
  const stored = logger.entries.find(
    (entry) => entry.event === "permanent_funding_webhook_persisted"
  );
  assert.deepEqual(received, {
    level: "info",
    event: "permanent_funding_webhook_received",
    providerChargeId: "chg_permanent_123",
    discoverySource: "webhook_delivery",
  });
  assert.equal(stored.eventId, "pfa_webhook_123");
  assert.equal(stored.providerChargeId, "chg_permanent_123");
  assert.equal(stored.discoverySource, "webhook_delivery");
  assert.ok(Number.isSafeInteger(stored.persistenceDurationMs));
  assert.ok(stored.persistenceDurationMs >= 0);
});

test("handleFlutterwaveDepositWebhook verifies and confirms valid wallet deposits", async () => {
  const confirmCalls = [];
  const logger = createCapturingLogger();
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger,
    verifyWebhookSignature: () => true,
    async confirmDeposit(input) {
      confirmCalls.push(input);
      return {
        status: "successful",
        alreadyCredited: false,
      };
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        event: "charge.completed",
        data: {
          id: 123456789,
          tx_ref: "UNIRIDE_DEP_student_1_123",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(confirmCalls.length, 1);
  assert.equal(confirmCalls[0].txRef, "UNIRIDE_DEP_student_1_123");
  assert.equal(confirmCalls[0].transactionId, "123456789");
  assert.deepEqual(res.body, {
    success: true,
    status: "successful",
    alreadyCredited: false,
  });
  assert.deepEqual(
    logger.entries.filter((entry) =>
      [
        "wallet_deposit_webhook_received",
        "wallet_deposit_webhook_confirmed",
      ].includes(entry.event)
    ),
    [
      {
        level: "info",
        event: "wallet_deposit_webhook_received",
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
        provider: "flutterwave",
      },
      {
        level: "info",
        event: "wallet_deposit_webhook_confirmed",
        txRef: "UNIRIDE_DEP_student_1_123",
        transactionId: "123456789",
        status: "successful",
        alreadyCredited: false,
      },
    ]
  );
});

test("handleFlutterwaveDepositWebhook returns 200 for already credited deposits", async () => {
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
    async confirmDeposit() {
      return {
        status: "successful",
        alreadyCredited: true,
      };
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        data: {
          id: 123456789,
          tx_ref: "UNIRIDE_DEP_student_1_123",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    status: "successful",
    alreadyCredited: true,
  });
});

test("handleFlutterwaveDepositWebhook durably queues failed transfer verification", async () => {
  const calls = [];
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {
      async findWithdrawalAttemptByReference(reference) {
        assert.equal(reference, "UNIRIDE_WD_drv_20260531_a");
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDE_WD_drv_20260531_a",
          providerIdempotencyKey: "idem_1",
          traceId: "trace_1",
        };
      },
      async findWithdrawalAttemptByTransferId() {
        throw new Error("should not look up by transfer id when reference matches");
      },
      async recordWithdrawalWebhookEvent(input) {
        calls.push(["queued", input.attemptId, input.providerTransferId]);
      },
      async getWithdrawalForAdmin(id) {
        assert.equal(id, "wd_1");
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          amount: 1000,
          feeAmount: 10,
          netAmount: 990,
          currency: "NGN",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus, input.providerTransferId]);
      },
      async finalizeWithdrawal(input) {
        calls.push([
          "finalize",
          input.providerStatus,
          input.attemptId,
          input.amount,
        ]);
        return { withdrawal: { status: "failed" }, alreadyFinalized: false };
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        assert.equal(id, "trf_1");
        return {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "FAILED",
          amount: { value: 990 },
          currency: "NGN",
        };
      },
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        event: "transfer.completed",
        data: {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "FAILED",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    queued: true,
    status: "verification_queued",
  });
  assert.deepEqual(calls, [["queued", "wd_1_attempt_1", "trf_1"]]);
});

test("withdrawal webhook durably wakes verification for a pending transfer", async () => {
  const calls = [];
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {
      async findWithdrawalAttemptByReference() {
        return {
          attemptId: "wd_unknown_attempt_1",
          withdrawalId: "wd_unknown",
          providerTransferId: null,
          providerReference: "UNIRIDE_WD_drv_20260531_pending",
          providerIdempotencyKey: "idem_pending",
          traceId: "trace_pending",
        };
      },
      async findWithdrawalAttemptByTransferId() {
        throw new Error("reference lookup should resolve the attempt");
      },
      async recordWithdrawalWebhookEvent(input) {
        calls.push(input);
      },
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_unknown",
          driverId: "driver_1",
          amount: 1000,
          feeAmount: 10,
          netAmount: 990,
          currency: "NGN",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(input);
      },
      async finalizeWithdrawal() {
        throw new Error("pending transfers must not be finalized");
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        assert.equal(id, "trf_pending");
        return {
          id: "trf_pending",
          reference: "UNIRIDE_WD_drv_20260531_pending",
          status: "NEW",
          amount: { value: 990 },
          currency: "NGN",
        };
      },
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        event: "transfer.completed",
        data: {
          id: "trf_pending",
          reference: "UNIRIDE_WD_drv_20260531_pending",
          status: "NEW",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    queued: true,
    status: "verification_queued",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].attemptId, "wd_unknown_attempt_1");
  assert.equal(calls[0].providerTransferId, "trf_pending");
  assert.equal(calls[0].providerReference, "UNIRIDE_WD_drv_20260531_pending");
  assert.equal(calls[0].providerStatus, "NEW");
});

test("withdrawal webhook reports a durable candidate identity contradiction", async () => {
  const logger = createCapturingLogger();
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {
      async findWithdrawalAttemptByReference() {
        return {
          attemptId: "wd_conflict_attempt_1",
          withdrawalId: "wd_conflict",
          driverId: "driver_1",
          providerTransferId: null,
          providerReference: "UNIRIDEWDconflict123",
        };
      },
      async findWithdrawalAttemptByTransferId() {
        throw new Error("reference lookup should resolve the attempt");
      },
      async recordWithdrawalWebhookEvent() {
        return { contradiction: true };
      },
    },
    flutterwave: {},
    logger,
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler({
    headers: {},
    body: {
      event: "transfer.completed",
      data: {
        id: "trf_conflict_2",
        reference: "UNIRIDEWDconflict123",
        status: "PENDING",
      },
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    queued: false,
    reason: "provider_identity_contradiction",
  });
  assert.equal(
    logger.entries.some(
      (entry) => entry.event === "wallet_withdrawal_webhook_identity_contradiction"
    ),
    true
  );
});

test("handleFlutterwaveDepositWebhook ignores signed payloads without deposit identifiers", async () => {
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
    async confirmDeposit() {
      throw new Error("should not be called");
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        event: "transfer.completed",
        data: {},
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    ignored: true,
    reason: "missing_reference",
  });
});

test("handleFlutterwaveDepositWebhook ignores references outside UniRide deposit namespaces", async () => {
  let persisted = false;
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    funding: {
      async recordWebhookEvent() {
        persisted = true;
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      body: {
        event: "charge.completed",
        data: {
          id: 123456,
          tx_ref: "ANOTHER_PRODUCT_123",
          status: "successful",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.reason, "unrecognized_reference");
  assert.equal(persisted, false);
});

test("handleFlutterwaveDepositWebhook acknowledges only after durably queuing a native deposit", async () => {
  const persisted = [];
  const handler = walletController.handleFlutterwaveDepositWebhook({
    wallets: {},
    funding: {
      async recordWebhookEvent(input) {
        persisted.push(input);
        return { eventId: "flw_evt_123" };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    logger: createTestLogger(),
    verifyWebhookSignature: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      headers: {},
      rawBody: '{"event":"charge.completed"}',
      body: {
        event: "charge.completed",
        data: {
          id: 123456,
          tx_ref: "DGF-native-123",
          status: "successful",
        },
      },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.eventId, "flw_evt_123");
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].txRef, "DGF-native-123");
  assert.equal(persisted[0].transactionId, "123456");
});

test("retryAdminWithdrawal is permanently non-money-moving", async () => {
  const handler = walletController.retryAdminWithdrawal({
    wallets: {
      async createWithdrawalRetryAttempt() {
        throw new Error("must not be called");
      },
    },
    flutterwave: {
      async retryTransfer() {
        throw new Error("must not be called");
      },
    },
  });
  const res = createJsonResponseCapture();

  await handler({ params: { id: "wd_1" }, body: {} }, res);

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "WITHDRAWAL_RETRY_DISABLED");
});

test("reverifyAdminWithdrawal keeps a verified pending transfer reserved", async () => {
  const calls = [];
  const handler = walletController.reverifyAdminWithdrawal({
    wallets: {
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          status: "review_required",
          activeAttemptId: "wd_1_attempt_1",
          finalizedAttemptId: null,
          amount: 1000,
          feeAmount: 10,
          netAmount: 990,
          currency: "NGN",
        };
      },
      async getWithdrawalAttempt() {
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDEWDdriver120260815abc123",
          providerIdempotencyKey: "idem_123456789",
          traceId: "trace_123456",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus, input.providerTransferId]);
      },
      async finalizeWithdrawal() {
        throw new Error("pending transfers must not finalize");
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        calls.push(["retrieve", id]);
        return {
          id,
          reference: "UNIRIDEWDdriver120260815abc123",
          status: "PENDING",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      params: { id: "wd_1" },
      body: {},
      auth: { uid: "admin_1" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.resolution, "pending");
  assert.deepEqual(calls, [
    ["retrieve", "trf_1"],
    ["record", "processing", "trf_1"],
  ]);
});

test("reverifyAdminWithdrawal keeps incomplete provider responses out of review", async () => {
  const calls = [];
  const handler = walletController.reverifyAdminWithdrawal({
    wallets: {
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          status: "processing",
          activeAttemptId: "wd_1_attempt_1",
          finalizedAttemptId: null,
          amount: 1000,
          feeAmount: 10,
          netAmount: 990,
          currency: "NGN",
        };
      },
      async getWithdrawalAttempt() {
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDEWDdriver120260815abc123",
          providerIdempotencyKey: "idem_123456789",
          traceId: "trace_123456",
        };
      },
      async markWithdrawalReview() { calls.push("review"); },
      async recordWithdrawalAttemptProviderStatus() { calls.push("record"); },
      async finalizeWithdrawal() { calls.push("finalize"); },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: "trf_1",
          reference: "UNIRIDEWDdriver120260815abc123",
          status: "PENDING",
          amount: null,
          destination_currency: "NGN",
        };
      },
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    { params: { id: "wd_1" }, body: {}, auth: { uid: "admin_1" } },
    res
  );

  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, "WITHDRAWAL_PROVIDER_RESPONSE_INCOMPLETE");
  assert.deepEqual(calls, []);
});

test("reverifyAdminWithdrawal resolves the exact verified failed attempt", async () => {
  const calls = [];
  const withdrawal = {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    status: "review_required",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
    amount: 1000,
    feeAmount: 10,
    netAmount: 990,
    currency: "NGN",
  };
  const handler = walletController.reverifyAdminWithdrawal({
    wallets: {
      async getWithdrawalForAdmin() {
        return withdrawal;
      },
      async getWithdrawalAttempt() {
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDEWDdriver120260815abc123",
          providerIdempotencyKey: "idem_123456789",
          traceId: "trace_123456",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus, input.amount]);
      },
      async finalizeWithdrawal(input) {
        calls.push(["finalize", input.providerStatus, input.providerTransferId]);
        return { withdrawal: { ...withdrawal, status: "failed" } };
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        return {
          id,
          reference: "UNIRIDEWDdriver120260815abc123",
          status: "FAILED",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      params: { id: "wd_1" },
      body: {},
      auth: { uid: "admin_1" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.resolution, "failed");
  assert.deepEqual(calls, [
    ["record", "failed", 990],
    ["finalize", "failed", "trf_1"],
  ]);
});

test("reverifyAdminWithdrawal requires a provider ID for an ambiguous dispatch", async () => {
  const handler = walletController.reverifyAdminWithdrawal({
    wallets: {
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          status: "review_required",
          activeAttemptId: "wd_1_attempt_1",
          finalizedAttemptId: null,
        };
      },
      async getWithdrawalAttempt() {
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: null,
          providerReference: "UNIRIDEWDdriver120260815abc123",
        };
      },
      async recordWithdrawalAttemptProviderStatus() {},
      async finalizeWithdrawal() {},
    },
    flutterwave: {
      async retrieveTransfer() {
        throw new Error("must not be called");
      },
    },
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      params: { id: "wd_1" },
      body: {},
      auth: { uid: "admin_1" },
    },
    res
  );

  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "WITHDRAWAL_PROVIDER_ID_REQUIRED");
  assert.equal(
    res.body.providerReference,
    "UNIRIDEWDdriver120260815abc123"
  );
});

test("requestWithdrawal keeps an ambiguous dispatch processing for idempotent recovery", async () => {
  const previousCallback = process.env.FLW_TRANSFER_CALLBACK_URL;
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789");
  const calls = [];
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failure");
      },
      async resetWalletPinFailures() {},
      async lockWithdrawalRequest(input) {
        calls.push([
          "lock",
          input.amount,
          input.feeAmount,
          input.feePolicyVersion,
        ]);
        return {
          idempotent: false,
          withdrawal: {
            withdrawalId: "wd_1",
            driverId: "driver_1",
            bankAccountId: "ba_1",
            amount: 1000,
            feeAmount: 0,
            netAmount: 1000,
            currency: "NGN",
            status: "processing",
            activeAttemptId: "wd_1_attempt_1",
            flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
            idempotencyKey: "idem_1",
          },
          attempt: {
            attemptId: "wd_1_attempt_1",
            providerReference: "UNIRIDE_WD_drv_20260531_a",
            providerIdempotencyKey: "idem_1",
            traceId: "trace_1",
            dispatchPayloadFingerprint: createTestWithdrawalDispatchFingerprint({
              withdrawalId: "wd_1",
              attemptId: "wd_1_attempt_1",
              bankAccountId: "ba_1",
              bankCode: "058",
              encryptedAccountNumber,
              amountNaira: 1000,
              reference: "UNIRIDE_WD_drv_20260531_a",
              idempotencyKey: "idem_1",
              traceId: "trace_1",
            }),
          },
          bankAccount: {
            bankCode: "058",
            encryptedAccountNumber,
          },
        };
      },
      async setWithdrawalTransferDispatch() {
        throw new Error("should not store provider dispatch");
      },
      async markWithdrawalDispatchStarted(input) {
        calls.push(["dispatch_started", input.attemptId]);
      },
      async markWithdrawalAttemptDispatchFailed(input) {
        calls.push(["dispatch_failed", input.beforeProvider]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "processing",
          },
        };
      },
      async reverseWithdrawalPending() {
        throw new Error("should not reverse ambiguous dispatch");
      },
    },
    flutterwave: {
      async createDirectBankTransfer(input) {
        calls.push(["provider", input.amountNaira]);
        throw new Error("provider unavailable");
      },
    },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previousCallback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previousCallback;
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.code, "WITHDRAWAL_RECOVERY_PENDING");
  assert.equal(res.body.withdrawal.status, "processing");
  assert.deepEqual(calls, [
    ["lock", 1000, 0, "withdrawal_fee_v1"],
    ["dispatch_started", "wd_1_attempt_1"],
    ["provider", 1000],
    ["dispatch_failed", false],
  ]);
});

test("requestWithdrawal commits and returns a queued response without calling the provider", async () => {
  const previous = {
    callback: process.env.FLW_TRANSFER_CALLBACK_URL,
    async: process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED,
    enabled: process.env.WITHDRAWALS_ENABLED,
  };
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED = "true";
  process.env.WITHDRAWALS_ENABLED = "true";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const calls = [];
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      async getWithdrawalDispatcherReadiness() {
        calls.push("readiness");
        return { ready: true, reason: "ready" };
      },
      async getWalletSecurity() { return storedSecurity; },
      async recordWalletPinFailure() { throw new Error("unexpected pin failure"); },
      async resetWalletPinFailures() {},
      async lockWithdrawalRequest() {
        calls.push("lock");
        return {
          idempotent: false,
          withdrawal: {
            withdrawalId: "wd_async_1",
            driverId: "driver_1",
            status: "processing",
            activeAttemptId: "wd_async_1_attempt_1",
          },
          attempt: { attemptId: "wd_async_1_attempt_1" },
        };
      },
    },
    flutterwave: {
      providerTransport: "fly_gateway_v1",
      providerKeyVersion: "sha256_v1",
      canDispatchTransfer: () => true,
      async createDirectBankTransfer() { throw new Error("provider must run in worker"); },
    },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_async_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previous.callback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previous.callback;
    if (previous.async == null) delete process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED;
    else process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED = previous.async;
    if (previous.enabled == null) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = previous.enabled;
  }

  assert.equal(res.statusCode, 202);
  assert.equal(res.body.dispatchState, "queued");
  assert.deepEqual(calls, ["readiness", "lock"]);
});

test("requestWithdrawal returns an idempotent replay while the dispatcher is unavailable", async () => {
  const previous = {
    async: process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED,
    enabled: process.env.WITHDRAWALS_ENABLED,
  };
  process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED = "true";
  process.env.WITHDRAWALS_ENABLED = "true";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const existingWithdrawal = {
    withdrawalId: "wd_existing_1",
    driverId: "driver_1",
    clientRequestId: "withdraw_existing_123",
    bankAccountId: "ba_1",
    amount: 1000,
    status: "processing",
  };
  const handler = walletController.requestWithdrawal({
    wallets: {
      async getWalletSecurity() { return storedSecurity; },
      async recordWalletPinFailure() { throw new Error("unexpected pin failure"); },
      async resetWalletPinFailures() {},
      async getWithdrawalStatusForDriver() {
        return {
          status: "processing",
          terminal: false,
          withdrawal: existingWithdrawal,
        };
      },
      async getWithdrawalDispatcherReadiness() {
        throw new Error("readiness must not gate an existing request");
      },
      async lockWithdrawalRequest() {
        throw new Error("an existing request must not reserve funds again");
      },
    },
    flutterwave: {
      providerTransport: "unavailable",
      canDispatchTransfer: () => false,
    },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_existing_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previous.async == null) delete process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED;
    else process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED = previous.async;
    if (previous.enabled == null) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = previous.enabled;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.idempotent, true);
  assert.deepEqual(res.body.withdrawal, existingWithdrawal);
});

test("requestWithdrawal rejects clients without a supported protocol before any work", async () => {
  let called = false;
  const handler = walletController.requestWithdrawal({
    wallets: {
      async getWalletSecurity() {
        called = true;
      },
    },
    flutterwave: {
      async createDirectBankTransfer() {
        called = true;
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "driver_1", appRole: "rider" },
      headers: {},
      body: {},
    },
    res
  );

  assert.equal(res.statusCode, 426);
  assert.equal(res.body.code, "WITHDRAWAL_CLIENT_UPGRADE_REQUIRED");
  assert.equal(called, false);
});

test("requestWithdrawal requires an explicit kill-switch enable in gateway mode", async () => {
  const previousTransport = process.env.WITHDRAWAL_PROVIDER_TRANSPORT;
  const previousEnabled = process.env.WITHDRAWALS_ENABLED;
  process.env.WITHDRAWAL_PROVIDER_TRANSPORT = "fly_gateway_v1";
  delete process.env.WITHDRAWALS_ENABLED;
  let called = false;
  const unavailable = async () => {
    called = true;
  };
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      getWalletSecurity: unavailable,
      recordWalletPinFailure: unavailable,
      resetWalletPinFailures: unavailable,
      lockWithdrawalRequest: unavailable,
      markWithdrawalDispatchStarted: unavailable,
      setWithdrawalTransferDispatch: unavailable,
      markWithdrawalAttemptDispatchFailed: unavailable,
      reverseWithdrawalPending: unavailable,
    },
    flutterwave: { createDirectBankTransfer: unavailable },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {},
      },
      res
    );
  } finally {
    if (previousTransport == null) delete process.env.WITHDRAWAL_PROVIDER_TRANSPORT;
    else process.env.WITHDRAWAL_PROVIDER_TRANSPORT = previousTransport;
    if (previousEnabled == null) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = previousEnabled;
  }

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "WITHDRAWALS_DISABLED");
  assert.equal(called, false);
});

test("requestWithdrawal canary allowlist fails closed before wallet or provider work", async () => {
  const previous = {
    transport: process.env.WITHDRAWAL_PROVIDER_TRANSPORT,
    enabled: process.env.WITHDRAWALS_ENABLED,
    canary: process.env.WITHDRAWAL_CANARY_DRIVER_IDS_JSON,
  };
  process.env.WITHDRAWAL_PROVIDER_TRANSPORT = "fly_gateway_v1";
  process.env.WITHDRAWALS_ENABLED = "true";
  process.env.WITHDRAWAL_CANARY_DRIVER_IDS_JSON = JSON.stringify(["driver_canary"]);
  let called = false;
  const unavailable = async () => { called = true; };
  const handler = walletController.requestWithdrawal({
    wallets: { getWalletSecurity: unavailable },
    flutterwave: { createDirectBankTransfer: unavailable },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler({
      auth: { uid: "driver_not_allowed", appRole: "rider" },
      headers: { "x-uniride-withdrawal-protocol": "3" },
      body: {},
    }, res);
  } finally {
    if (previous.transport == null) delete process.env.WITHDRAWAL_PROVIDER_TRANSPORT;
    else process.env.WITHDRAWAL_PROVIDER_TRANSPORT = previous.transport;
    if (previous.enabled == null) delete process.env.WITHDRAWALS_ENABLED;
    else process.env.WITHDRAWALS_ENABLED = previous.enabled;
    if (previous.canary == null) delete process.env.WITHDRAWAL_CANARY_DRIVER_IDS_JSON;
    else process.env.WITHDRAWAL_CANARY_DRIVER_IDS_JSON = previous.canary;
  }

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "WITHDRAWAL_CANARY_RESTRICTED");
  assert.equal(called, false);
});

test("requestWithdrawal accepts protocol v2 without applying the new fee", async () => {
  const previousCallback = process.env.FLW_TRANSFER_CALLBACK_URL;
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  const unavailable = async () => {
    throw new Error("should not be called for an invalid body");
  };
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      getWalletSecurity: unavailable,
      recordWalletPinFailure: unavailable,
      resetWalletPinFailures: unavailable,
      lockWithdrawalRequest: unavailable,
      markWithdrawalDispatchStarted: unavailable,
      setWithdrawalTransferDispatch: unavailable,
      markWithdrawalAttemptDispatchFailed: unavailable,
      reverseWithdrawalPending: unavailable,
    },
    flutterwave: { createDirectBankTransfer: unavailable },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "2" },
        body: {},
      },
      res
    );
  } finally {
    if (previousCallback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previousCallback;
  }

  assert.equal(res.statusCode, 400);
  assert.deepEqual(
    walletController.parseWithdrawalRequestBody(
      {
        amount: 1000,
        bankAccountId: "bank_12345678",
        clientRequestId: "request_12345678",
        pin: "1234",
      },
      {
        minWithdrawalNgn: 500,
        maxWithdrawalNgn: 20000,
        serviceFeeNgn: 0,
      }
    ),
    {
      ok: true,
      amount: 1000,
      feeAmount: 0,
      netAmount: 1000,
      bankAccountId: "bank_12345678",
      clientRequestId: "request_12345678",
      pin: "1234",
    }
  );
});

test("getWithdrawalStatus returns authenticated recovery state", async () => {
  const calls = [];
  const handler = walletController.getWithdrawalStatus({
    wallets: {
      async getWithdrawalStatusForDriver(input) {
        calls.push(input);
        return {
          status: "processing",
          clientRequestId: input.clientRequestId,
          terminal: false,
          withdrawal: {
            withdrawalId: "wd_1",
            driverId: input.driverId,
            clientRequestId: input.clientRequestId,
            status: "processing",
          },
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "driver_1", appRole: "rider" },
      headers: { "x-uniride-withdrawal-protocol": "3" },
      params: { clientRequestId: "wd_12345678" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "processing");
  assert.equal(res.body.terminal, false);
  assert.equal(res.headers["Cache-Control"], "private, no-store, max-age=0");
  assert.deepEqual(calls, [
    { driverId: "driver_1", clientRequestId: "wd_12345678" },
  ]);
});

test("quoteWithdrawalRequest returns a free-window quote using Lagos time", async () => {
  const handler = walletController.quoteWithdrawalRequest({
    logger: createTestLogger(),
    now: () => Date.parse("2026-08-17T12:15:00.000Z"),
    areWithdrawalsAvailable: () => true,
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "driver_1", appRole: "rider" },
      query: { amount: "1000" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.amount, 1000);
  assert.equal(res.body.feeAmount, 0);
  assert.equal(res.body.netAmount, 1000);
  assert.equal(res.body.isFreeWithdrawalWindow, true);
  assert.equal(res.headers["Cache-Control"], "private, no-store, max-age=0");
});

test("requestWithdrawal uses the full amount during a Lagos free-withdrawal window", async () => {
  const previousCallback = process.env.FLW_TRANSFER_CALLBACK_URL;
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789");
  const calls = [];
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failure");
      },
      async resetWalletPinFailures() {},
      async lockWithdrawalRequest(input) {
        calls.push([
          "lock",
          input.amount,
          input.feeAmount,
          input.feePolicyVersion,
          input.dayKey,
        ]);
        return {
          idempotent: false,
          withdrawal: {
            withdrawalId: "wd_free_1",
            driverId: "driver_1",
            bankAccountId: "ba_1",
            amount: 1000,
            feeAmount: 0,
            netAmount: 1000,
            feePolicyVersion: "withdrawal_fee_free_window_v1",
            currency: "NGN",
            status: "processing",
            activeAttemptId: "wd_free_1_attempt_1",
            flutterwaveReference: "UNIRIDEWDFREE20260817a",
            idempotencyKey: "idem_free_1",
          },
          attempt: {
            attemptId: "wd_free_1_attempt_1",
            providerReference: "UNIRIDEWDFREE20260817a",
            providerIdempotencyKey: "idem_free_1",
            traceId: "trace_free_1",
            dispatchPayloadFingerprint: createTestWithdrawalDispatchFingerprint({
              withdrawalId: "wd_free_1",
              attemptId: "wd_free_1_attempt_1",
              bankAccountId: "ba_1",
              bankCode: "058",
              encryptedAccountNumber,
              amountNaira: 1000,
              reference: "UNIRIDEWDFREE20260817a",
              idempotencyKey: "idem_free_1",
              traceId: "trace_free_1",
            }),
          },
          bankAccount: {
            bankCode: "058",
            encryptedAccountNumber,
          },
        };
      },
      async markWithdrawalDispatchStarted(input) {
        calls.push(["dispatch_started", input.attemptId]);
      },
      async setWithdrawalTransferDispatch(input) {
        calls.push(["dispatch_saved", input.flutterwaveTransferId]);
        return { updated: true };
      },
      async markWithdrawalAttemptDispatchFailed() {
        throw new Error("should not mark dispatch failure");
      },
      async reverseWithdrawalPending() {
        throw new Error("should not reverse a successful dispatch");
      },
    },
    flutterwave: {
      async createDirectBankTransfer(input) {
        calls.push(["provider", input.amountNaira, input.reference]);
        return {
          id: "trf_free_1",
          reference: input.reference,
          status: "NEW",
          amount: { value: input.amountNaira },
          currency: "NGN",
        };
      },
    },
    logger: createTestLogger(),
    now: () => Date.parse("2026-08-17T12:15:00.000Z"),
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_free_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previousCallback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previousCallback;
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.withdrawal.feeAmount, 0);
  assert.equal(res.body.withdrawal.netAmount, 1000);
  assert.equal(res.body.withdrawal.feePolicyVersion, "withdrawal_fee_free_window_v1");
  assert.deepEqual(calls, [
    ["lock", 1000, 0, "withdrawal_fee_free_window_v1", "2026-08-17"],
    ["dispatch_started", "wd_free_1_attempt_1"],
    ["provider", 1000, "UNIRIDEWDFREE20260817a"],
    ["dispatch_saved", "trf_free_1"],
  ]);
});

test("requestWithdrawal returns funds immediately when dispatch fails before provider", async () => {
  const previousCallback = process.env.FLW_TRANSFER_CALLBACK_URL;
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789");
  const calls = [];
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failure");
      },
      async resetWalletPinFailures() {},
      async lockWithdrawalRequest() {
        return {
          idempotent: false,
          withdrawal: {
            withdrawalId: "wd_1",
            driverId: "driver_1",
            bankAccountId: "ba_1",
            amount: 1000,
            currency: "NGN",
            status: "processing",
            activeAttemptId: "wd_1_attempt_1",
            flutterwaveReference: "UNIRIDE_WD_drv_20260531_a",
            idempotencyKey: "idem_1",
          },
          attempt: {
            attemptId: "wd_1_attempt_1",
            providerReference: "UNIRIDE_WD_drv_20260531_a",
            providerIdempotencyKey: "idem_1",
            traceId: "trace_1",
            dispatchPayloadFingerprint: createTestWithdrawalDispatchFingerprint({
              withdrawalId: "wd_1",
              attemptId: "wd_1_attempt_1",
              bankAccountId: "ba_1",
              bankCode: "058",
              encryptedAccountNumber,
              amountNaira: 1000,
              reference: "UNIRIDE_WD_drv_20260531_a",
              idempotencyKey: "idem_1",
              traceId: "trace_1",
            }),
          },
          bankAccount: {
            bankCode: "058",
            encryptedAccountNumber,
          },
        };
      },
      async setWithdrawalTransferDispatch() {
        throw new Error("should not store provider dispatch");
      },
      async markWithdrawalDispatchStarted() {},
      async markWithdrawalAttemptDispatchFailed(input) {
        calls.push(["dispatch_failed", input.beforeProvider]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "review_required",
          },
        };
      },
      async reverseWithdrawalPending(input) {
        calls.push(["reverse", input.withdrawalId, input.attemptId]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "failed",
            failureReason: input.failureReason,
          },
        };
      },
    },
    flutterwave: {
      async createDirectBankTransfer() {
        throw new Error("Flutterwave transfer callback URL is not configured.");
      },
    },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previousCallback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previousCallback;
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "WITHDRAWAL_DISPATCH_FAILED_FUNDS_RETURNED");
  assert.equal(res.body.withdrawal.status, "failed");
  assert.deepEqual(calls, [
    ["dispatch_failed", true],
    ["reverse", "wd_1", "wd_1_attempt_1"],
  ]);
});

test("requestWithdrawal auto-reverses when Flutterwave rejects the request as invalid", async () => {
  const previousCallback = process.env.FLW_TRANSFER_CALLBACK_URL;
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.FLW_TRANSFER_CALLBACK_URL = "https://api.uniride.app/webhooks/flutterwave";
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const storedSecurity = await walletController.createWalletPinHash("1234");
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789");
  const calls = [];
  const handler = walletController.requestWithdrawal({
    wallets: {
      getWithdrawalStatusForDriver: getMissingWithdrawalStatus,
      async getWalletSecurity() {
        return storedSecurity;
      },
      async recordWalletPinFailure() {
        throw new Error("should not record failure");
      },
      async resetWalletPinFailures() {},
      async lockWithdrawalRequest() {
        return {
          idempotent: false,
          withdrawal: {
            withdrawalId: "wd_1",
            driverId: "driver_1",
            bankAccountId: "ba_1",
            amount: 1000,
            currency: "NGN",
            status: "processing",
            activeAttemptId: "wd_1_attempt_1",
            flutterwaveReference: "UNIRIDEWDdrv20260531a",
            idempotencyKey: "idem_1",
          },
          attempt: {
            attemptId: "wd_1_attempt_1",
            providerReference: "UNIRIDEWDdrv20260531a",
            providerIdempotencyKey: "idem_1",
            traceId: "trace_1",
            dispatchPayloadFingerprint: createTestWithdrawalDispatchFingerprint({
              withdrawalId: "wd_1",
              attemptId: "wd_1_attempt_1",
              bankAccountId: "ba_1",
              bankCode: "058",
              encryptedAccountNumber,
              amountNaira: 1000,
              reference: "UNIRIDEWDdrv20260531a",
              idempotencyKey: "idem_1",
              traceId: "trace_1",
            }),
          },
          bankAccount: {
            bankCode: "058",
            encryptedAccountNumber,
          },
        };
      },
      async setWithdrawalTransferDispatch() {
        throw new Error("should not store provider dispatch");
      },
      async markWithdrawalDispatchStarted() {},
      async markWithdrawalAttemptDispatchFailed(input) {
        calls.push(["dispatch_failed", input.beforeProvider]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "review_required",
          },
        };
      },
      async reverseWithdrawalPending(input) {
        calls.push(["reverse", input.withdrawalId, input.attemptId]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "failed",
            failureReason: input.failureReason,
          },
        };
      },
    },
    flutterwave: {
      async createDirectBankTransfer() {
        const error = new Error("Request is not valid");
        error.statusCode = 400;
        error.responseBody = {
          status: "failed",
          error: {
            type: "REQUEST_NOT_VALID",
            code: "10400",
            message: "Request is not valid",
            validation_errors: [
              {
                field_name: "reference",
                message: "must be an alphanumeric string",
              },
            ],
          },
        };
        throw error;
      },
    },
    logger: createTestLogger(),
    now: FIXED_WITHDRAWAL_REQUEST_NOW,
  });
  const res = createJsonResponseCapture();

  try {
    await handler(
      {
        auth: { uid: "driver_1", appRole: "rider" },
        headers: { "x-uniride-withdrawal-protocol": "3" },
        body: {
          amount: 1000,
          bankAccountId: "ba_1",
          clientRequestId: "withdraw_123",
          pin: "1234",
        },
      },
      res
    );
  } finally {
    if (previousCallback == null) delete process.env.FLW_TRANSFER_CALLBACK_URL;
    else process.env.FLW_TRANSFER_CALLBACK_URL = previousCallback;
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "WITHDRAWAL_DISPATCH_FAILED_FUNDS_RETURNED");
  assert.equal(res.body.withdrawal.status, "failed");
  assert.deepEqual(calls, [
    ["dispatch_failed", true],
    ["reverse", "wd_1", "wd_1_attempt_1"],
  ]);
});

test("returnAdminWithdrawalFunds verifies provider failure before returning funds", async () => {
  const calls = [];
  const handler = walletController.returnAdminWithdrawalFunds({
    wallets: {
      async getWithdrawalForAdmin(id) {
        assert.equal(id, "wd_1");
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          amount: 1000,
          currency: "NGN",
          status: "review_required",
          activeAttemptId: "wd_1_attempt_1",
          finalizedAttemptId: null,
        };
      },
      async getWithdrawalAttempt(id) {
        assert.equal(id, "wd_1_attempt_1");
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDE_WD_drv_20260531_a",
          providerIdempotencyKey: "idem_1",
          traceId: "trace_1",
          status: "failed",
          dispatchStatus: "sent",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus, input.providerTransferId]);
      },
      async reverseWithdrawalPending(input) {
        calls.push(["reverse", input.adminId, input.providerStatus]);
        return {
          withdrawal: {
            withdrawalId: input.withdrawalId,
            status: "failed",
            reversedAt: "now",
          },
        };
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        assert.equal(id, "trf_1");
        return {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "FAILED",
          amount: { value: 1000 },
          currency: "NGN",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler(
    {
      auth: { uid: "admin_1" },
      params: { id: "wd_1" },
      body: { reason: "Provider confirmed failed." },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.withdrawal.status, "failed");
  assert.deepEqual(calls, [
    ["record", "failed", "trf_1"],
    ["reverse", "admin_1", "failed"],
  ]);
});

test("returnAdminWithdrawalFunds blocks pending provider transfers without forcing review", async () => {
  const calls = [];
  const handler = walletController.returnAdminWithdrawalFunds({
    wallets: {
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          amount: 1000,
          currency: "NGN",
          status: "review_required",
          activeAttemptId: "wd_1_attempt_1",
          finalizedAttemptId: null,
        };
      },
      async getWithdrawalAttempt() {
        return {
          attemptId: "wd_1_attempt_1",
          withdrawalId: "wd_1",
          providerTransferId: "trf_1",
          providerReference: "UNIRIDE_WD_drv_20260531_a",
          providerIdempotencyKey: "idem_1",
          traceId: "trace_1",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus]);
      },
      async markWithdrawalReview() { calls.push(["review"]); },
      async reverseWithdrawalPending() {
        throw new Error("should not reverse pending provider transfer");
      },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "NEW",
          amount: { value: 1000 },
          currency: "NGN",
        };
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({ auth: { uid: "admin_1" }, params: { id: "wd_1" }, body: {} }, res);

  assert.equal(res.statusCode, 409);
  assert.deepEqual(calls, [["record", "processing"]]);
});

test("admin withdrawal list and detail include safe attempt context", async () => {
  const withdrawal = {
    withdrawalId: "wd_1",
    driverId: "driver_1",
    amount: 1000,
    currency: "NGN",
    status: "review_required",
    activeAttemptId: "wd_1_attempt_1",
    finalizedAttemptId: null,
  };
  const attempt = {
    attemptId: "wd_1_attempt_1",
    withdrawalId: "wd_1",
    attemptNumber: 1,
    provider: "flutterwave",
    providerTransferId: "trf_1",
    providerReference: "UNIRIDE_WD_drv_20260531_a",
    providerIdempotencyKey: "idem_secret",
    providerStatus: "failed",
    status: "failed",
    dispatchStatus: "sent",
    verifiedAt: "verified",
    rawSafeProviderResponse: {
      status: "failed",
      idempotency_key: "idem_secret",
      data: {
        account_number: "1234567890",
        message: "Transfer failed for account 1234567890.",
      },
    },
  };
  const wallets = {
    async listAdminWithdrawals() {
      return [withdrawal];
    },
    async getWithdrawalForAdmin(id) {
      assert.equal(id, "wd_1");
      return withdrawal;
    },
    async getWithdrawalAttempt(id) {
      assert.equal(id, "wd_1_attempt_1");
      return attempt;
    },
    async listWithdrawalAttemptsForWithdrawal(input) {
      assert.equal(input.withdrawalId, "wd_1");
      return [attempt];
    },
  };

  const listHandler = walletController.listAdminWithdrawals({
    wallets,
    logger: createTestLogger(),
  });
  const listRes = createJsonResponseCapture();
  await listHandler({ query: {} }, listRes);

  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.withdrawals[0].activeAttempt.attemptId, "wd_1_attempt_1");
  assert.deepEqual(listRes.body.withdrawals[0].retryEligibility, {
    canRetry: false,
    reason: "retry_disabled",
  });
  assert.deepEqual(listRes.body.withdrawals[0].reverifyEligibility, {
    canReverify: true,
    reason: "provider_transfer_available",
  });
  assert.equal(
    Object.hasOwn(listRes.body.withdrawals[0].activeAttempt, "providerIdempotencyKey"),
    false
  );

  const detailHandler = walletController.getAdminWithdrawal({
    wallets,
    logger: createTestLogger(),
  });
  const detailRes = createJsonResponseCapture();
  await detailHandler({ params: { id: "wd_1" } }, detailRes);

  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.body.withdrawal.attempts.length, 1);
  assert.equal(detailRes.body.withdrawal.attempts[0].providerTransferId, "trf_1");
  assert.equal(
    Object.hasOwn(detailRes.body.withdrawal.attempts[0], "providerIdempotencyKey"),
    false
  );
  assert.equal(
    detailRes.body.withdrawal.attempts[0].rawSafeProviderResponse.idempotency_key,
    "[redacted]"
  );
  assert.equal(
    detailRes.body.withdrawal.attempts[0].rawSafeProviderResponse.data.account_number,
    "[redacted]"
  );
  assert.equal(
    detailRes.body.withdrawal.attempts[0].rawSafeProviderResponse.data.message,
    "Transfer failed for account [redacted]."
  );
});







test("getAdminWalletFinancialSummary returns a no-store financial snapshot", async () => {
  const summary = {
    currency: "NGN",
    userWalletBalance: 1500,
    driverWalletBalance: 750,
    totalLiability: 2250,
    userWalletCount: 2,
    driverWalletCount: 1,
    excludedWalletCount: 0,
    complete: true,
    calculatedAt: 1785405600000,
  };
  const handler = walletController.getAdminWalletFinancialSummary({
    wallets: {
      async getAdminWalletFinancialSummary() {
        return summary;
      },
    },
    logger: createTestLogger(),
  });
  const res = createJsonResponseCapture();

  await handler({}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { summary });
  assert.equal(res.headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(res.headers.Pragma, "no-cache");
});

test("getAdminWalletFinancialSummary fails without returning misleading zeros", async () => {
  const logger = createCapturingLogger();
  const handler = walletController.getAdminWalletFinancialSummary({
    wallets: {
      async getAdminWalletFinancialSummary() {
        const error = new Error("invalid aggregate");
        error.code = "wallet/summary-data-invalid";
        throw error;
      },
    },
    logger,
  });
  const res = createJsonResponseCapture();

  await handler({}, res);

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: "Unable to load wallet summary." });
  assert.equal(logger.entries.at(-1).event, "wallet_admin_summary_failed");
});

test("getAdminWithdrawalHealth returns an uncached operational snapshot", async () => {
  const health = {
    status: "ok",
    dispatcher: { ready: true },
    jobs: { ready: 0, leased: 0, expiredLeases: 0 },
    withdrawals: { processing: 0, reviewRequired: 0 },
  };
  const handler = walletController.getAdminWithdrawalHealth({
    wallets: {
      async getWithdrawalOperationalHealth({ nowMs }) {
        assert.equal(nowMs, 1785405600000);
        return health;
      },
    },
    logger: createTestLogger(),
    now: () => 1785405600000,
  });
  const res = createJsonResponseCapture();

  await handler({}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { health });
  assert.equal(res.headers["Cache-Control"], "private, no-store, max-age=0");
});

test("verification response preserves a zero spendable credit and exact carried receipt", async () => {
  const handler = walletController.verifyDeposit({
    wallets: { findDepositByTxRef: async () => ({ txId: "fractional", userId: "student_1" }) },
    flutterwave: { verifyTransactionById() {}, verifyTransactionByReference() {} },
    logger: createTestLogger(),
    confirmDeposit: async () => ({ status: "successful", walletBalance: 1500, creditedAmount: 0,
      grossAmountKobo: 50, digiCampFeeKobo: 0, netDepositKobo: 50, remainderBeforeKobo: 0, remainderAfterKobo: 50 }),
  });
  const res = createJsonResponseCapture();
  await handler({ auth: { uid: "student_1" }, body: { txRef: "DGF-fractional", transactionId: "123" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.creditedAmount, 0);
  assert.equal(res.body.grossAmountKobo, 50);
  assert.equal(res.body.remainderAfterKobo, 50);
});
