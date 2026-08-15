const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createWalletDepositReconciler,
  isProviderTransactionNotFoundError,
  shouldAbandonPendingDeposit,
} = require("../services/walletDepositReconciler");
const {
  createWalletWithdrawalReconciler,
} = require("../services/walletWithdrawalReconciler");
const { encryptBankAccountNumber } = require("../bankAccountCrypto");

function createDeposit(overrides = {}) {
  return {
    txId: "dep_123",
    userId: "student_1",
    txRef: "UNIRIDE_DEP_student_1_123",
    status: "pending",
    credited: false,
    createdAt: new Date(0),
    ...overrides,
  };
}

function createLogger() {
  const entries = [];
  return {
    entries,
    info(payload) {
      entries.push({ level: "info", ...payload });
    },
    warn(payload) {
      entries.push({ level: "warn", ...payload });
    },
    error(payload) {
      entries.push({ level: "error", ...payload });
    },
  };
}

test("wallet reconciler credits successful stale pending deposits through confirmDeposit", async () => {
  const deposit = createDeposit();
  const calls = [];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation(input) {
        calls.push(["list", input.limit, input.olderThan.getTime()]);
        return [deposit];
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    batchSize: 25,
    pendingAgeMs: 120_000,
    confirmDeposit: async (input) => {
      calls.push(["confirm", input.txRef]);
      return { status: "successful" };
    },
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 180_000,
  });

  assert.deepEqual(calls, [
    ["list", 25, 60_000],
    ["confirm", deposit.txRef],
  ]);
  assert.equal(summary.scanned, 1);
  assert.equal(summary.successful, 1);
});

test("wallet reconciler leaves still-pending deposits pending before abandon threshold", async () => {
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ createdAt: new Date(0) })];
      },
      async markDepositAbandoned() {
        throw new Error("should not abandon yet");
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => ({ status: "pending" }),
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 10 * 60 * 1000,
  });

  assert.equal(summary.pending, 1);
  assert.equal(summary.abandoned, 0);
});

test("wallet reconciler keeps provider-not-found deposits pending before abandon threshold", async () => {
  const abandoned = [];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ createdAt: new Date(0) })];
      },
      async markDepositAbandoned(input) {
        abandoned.push(input);
        return { abandoned: true, status: "abandoned" };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => {
      const error = new Error("No transaction was found for this id");
      error.statusCode = 404;
      throw error;
    },
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 10 * 60 * 1000,
  });

  assert.equal(summary.pending, 1);
  assert.equal(summary.abandoned, 0);
  assert.equal(summary.errored, 0);
  assert.deepEqual(abandoned, []);
});

test("wallet reconciler marks old unresolved pending deposits abandoned", async () => {
  const abandoned = [];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ txId: "old_dep", createdAt: new Date(0) })];
      },
      async markDepositAbandoned(input) {
        abandoned.push(input);
        return { abandoned: true, status: "abandoned" };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => ({ status: "pending" }),
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 86_400_001,
  });

  assert.equal(summary.abandoned, 1);
  assert.deepEqual(abandoned, [
    {
      txId: "old_dep",
      failureReason: "Deposit remained pending past the reconciliation window.",
    },
  ]);
});

test("wallet reconciler abandons provider-not-found deposits after abandon threshold", async () => {
  const abandoned = [];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ txId: "old_dep", createdAt: new Date(0) })];
      },
      async markDepositAbandoned(input) {
        abandoned.push(input);
        return { abandoned: true, status: "abandoned" };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => {
      const error = new Error("No transaction was found for this id");
      error.statusCode = 404;
      throw error;
    },
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 86_400_001,
  });

  assert.equal(summary.pending, 0);
  assert.equal(summary.abandoned, 1);
  assert.equal(summary.errored, 0);
  assert.deepEqual(abandoned, [
    {
      txId: "old_dep",
      failureReason: "Deposit remained pending past the reconciliation window.",
    },
  ]);
});

test("wallet reconciler retries temporary provider failures instead of abandoning", async () => {
  const abandoned = [];
  const logger = createLogger();
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ txId: "old_dep", createdAt: new Date(0) })];
      },
      async markDepositAbandoned(input) {
        abandoned.push(input);
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => {
      const error = new Error("Flutterwave request failed with 500.");
      error.statusCode = 500;
      throw error;
    },
  });

  const summary = await reconciler({
    logger,
    now: () => 86_400_001,
  });

  assert.equal(summary.pending, 0);
  assert.equal(summary.abandoned, 0);
  assert.equal(summary.errored, 1);
  assert.deepEqual(abandoned, []);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_reconcile_item_failed"),
    true
  );
});

test("wallet reconciler does not count skipped abandonment as abandoned", async () => {
  const logger = createLogger();
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ txId: "dep_credited", createdAt: new Date(0) })];
      },
      async markDepositAbandoned() {
        return {
          abandoned: false,
          status: "successful",
          credited: true,
          reason: "already_finalized",
        };
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => ({ status: "pending" }),
  });

  const summary = await reconciler({
    logger,
    now: () => 86_400_001,
  });

  assert.equal(summary.abandoned, 0);
  assert.equal(summary.successful, 1);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_abandon_skipped"),
    true
  );
});

test("wallet reconciler keeps provider-not-found deposits pending when createdAt is missing", async () => {
  const abandoned = [];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [createDeposit({ createdAt: null })];
      },
      async markDepositAbandoned(input) {
        abandoned.push(input);
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    abandonAfterMs: 86_400_000,
    confirmDeposit: async () => {
      const error = new Error("No transaction was found for this id");
      error.statusCode = 404;
      throw error;
    },
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 86_400_001,
  });

  assert.equal(summary.pending, 1);
  assert.equal(summary.abandoned, 0);
  assert.equal(summary.errored, 0);
  assert.deepEqual(abandoned, []);
});

test("wallet reconciler records failed and review-required outcomes distinctly", async () => {
  const deposits = [
    createDeposit({ txId: "dep_failed", txRef: "ref_failed" }),
    createDeposit({ txId: "dep_review", txRef: "ref_review" }),
  ];
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return deposits;
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    confirmDeposit: async ({ txRef }) =>
      txRef === "ref_failed"
        ? { status: "failed" }
        : { status: "review_required" },
  });

  const summary = await reconciler({
    logger: createLogger(),
    now: () => 180_000,
  });

  assert.equal(summary.failed, 1);
  assert.equal(summary.reviewRequired, 1);
});

test("wallet reconciler logs item errors without stopping the batch", async () => {
  const logger = createLogger();
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return [
          createDeposit({ txRef: "bad" }),
          createDeposit({ txRef: "good" }),
        ];
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    confirmDeposit: async ({ txRef }) => {
      if (txRef === "bad") throw new Error("temporary provider failure");
      return { status: "successful" };
    },
  });

  const summary = await reconciler({ logger, now: () => 180_000 });

  assert.equal(summary.errored, 1);
  assert.equal(summary.successful, 1);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_reconcile_item_failed"),
    true
  );
});

test("wallet reconciler respects configured concurrency", async () => {
  let active = 0;
  let maxActive = 0;
  const release = [];
  const deposits = Array.from({ length: 5 }, (_, index) =>
    createDeposit({ txId: `dep_${index}`, txRef: `ref_${index}` })
  );
  const reconciler = createWalletDepositReconciler({
    wallets: {
      async listPendingDepositsForReconciliation() {
        return deposits;
      },
    },
    flutterwave: {
      async verifyTransactionById() {},
      async verifyTransactionByReference() {},
    },
    concurrency: 2,
    confirmDeposit: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => release.push(resolve));
      active -= 1;
      return { status: "successful" };
    },
  });

  const run = reconciler({ logger: createLogger(), now: () => 180_000 });
  while (release.length < 2) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(maxActive, 2);
  while (release.length > 0) {
    release.shift()();
    await new Promise((resolve) => setImmediate(resolve));
  }

  const summary = await run;
  assert.equal(summary.successful, 5);
});

test("wallet reconciler identifies Flutterwave transaction-not-found errors", () => {
  const notFound = new Error("No transaction was found for this id");
  notFound.statusCode = 404;
  assert.equal(isProviderTransactionNotFoundError(notFound), true);

  const noTx = new Error("Flutterwave request failed");
  noTx.responseBody = {
    status: "error",
    message: "No transaction found",
    data: { code: "NO TX" },
  };
  assert.equal(isProviderTransactionNotFoundError(noTx), true);

  const serverError = new Error("Application error");
  serverError.statusCode = 500;
  assert.equal(isProviderTransactionNotFoundError(serverError), false);
});

test("wallet reconciler abandonment helper requires a provable age", () => {
  assert.equal(
    shouldAbandonPendingDeposit(
      createDeposit({ createdAt: new Date(0) }),
      86_400_001,
      86_400_000
    ),
    true
  );
  assert.equal(
    shouldAbandonPendingDeposit(
      createDeposit({ createdAt: new Date(0) }),
      10 * 60 * 1000,
      86_400_000
    ),
    false
  );
  assert.equal(
    shouldAbandonPendingDeposit(createDeposit({ createdAt: null }), 86_400_001, 86_400_000),
    false
  );
});

test("withdrawal reconciler verifies active attempts and finalizes successful transfers", async () => {
  const calls = [];
  const reconciler = createWalletWithdrawalReconciler({
    wallets: {
      async listProcessingWithdrawalAttemptsForReconciliation(input) {
        calls.push(["list", input.limit, input.olderThan.getTime()]);
        return [
          {
            attemptId: "wd_1_attempt_1",
            withdrawalId: "wd_1",
            driverId: "driver_1",
            providerTransferId: "trf_1",
            providerReference: "UNIRIDE_WD_drv_20260531_a",
            providerIdempotencyKey: "idem_1",
            traceId: "trace_1",
            createdAt: new Date(0),
          },
        ];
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
        calls.push(["record", input.attemptId, input.providerStatus]);
      },
      async finalizeWithdrawal(input) {
        calls.push([
          "finalize",
          input.withdrawalId,
          input.attemptId,
          input.amount,
        ]);
        return { withdrawal: { status: "successful" } };
      },
    },
    flutterwave: {
      async retrieveTransfer(id) {
        assert.equal(id, "trf_1");
        return {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "SUCCESSFUL",
          amount: { value: 990 },
          currency: "NGN",
        };
      },
    },
    pendingAgeMs: 120000,
  });

  const summary = await reconciler({ logger: createLogger(), now: () => 180000 });

  assert.equal(summary.successful, 1);
  assert.deepEqual(calls, [
    ["list", 25, 60000],
    ["record", "wd_1_attempt_1", "successful"],
    ["finalize", "wd_1", "wd_1_attempt_1", 990],
  ]);
});

test("withdrawal reconciler auto-reverses verified failed transfers", async () => {
  const calls = [];
  const reconciler = createWalletWithdrawalReconciler({
    wallets: {
      async listProcessingWithdrawalAttemptsForReconciliation() {
        return [
          {
            attemptId: "wd_1_attempt_1",
            withdrawalId: "wd_1",
            driverId: "driver_1",
            providerTransferId: "trf_1",
            providerReference: "UNIRIDE_WD_drv_20260531_a",
            providerIdempotencyKey: "idem_1",
            traceId: "trace_1",
            createdAt: new Date(0),
          },
        ];
      },
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_1",
          driverId: "driver_1",
          amount: 1000,
          currency: "NGN",
        };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.attemptId, input.providerStatus]);
      },
      async finalizeWithdrawal(input) {
        calls.push(["finalize", input.withdrawalId, input.attemptId, input.providerStatus]);
        return { withdrawal: { status: "failed" } };
      },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: "trf_1",
          reference: "UNIRIDE_WD_drv_20260531_a",
          status: "FAILED",
          amount: { value: 1000 },
          currency: "NGN",
        };
      },
    },
  });

  const summary = await reconciler({ logger: createLogger(), now: () => 180000 });

  assert.equal(summary.failed, 1);
  assert.deepEqual(calls, [
    ["record", "wd_1_attempt_1", "failed"],
    ["finalize", "wd_1", "wd_1_attempt_1", "failed"],
  ]);
});

test("withdrawal reconciler recovers one ambiguous gateway dispatch with the original key", async () => {
  const previousKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const encryptedAccountNumber = encryptBankAccountNumber("0123456789");
  const calls = [];
  const reconciler = createWalletWithdrawalReconciler({
    wallets: {
      async listProcessingWithdrawalAttemptsForReconciliation() {
        return [
          {
            attemptId: "wd_recover_attempt_1",
            withdrawalId: "wd_recover",
            driverId: "driver_1",
            providerTransferId: null,
            providerReference: "UNIRIDEWDdriver120260815abc123",
            providerIdempotencyKey: "UNIRIDEWD1234567890abcdef",
            providerTransport: "fly_gateway_v1",
            traceId: "UNIRIDEWDdriver120260815abc123",
            status: "processing",
            dispatchStatus: "dispatch_unknown",
            dispatchRecoveryCount: 0,
            createdAt: new Date(0),
          },
        ];
      },
      async getWithdrawalForAdmin() {
        return {
          withdrawalId: "wd_recover",
          driverId: "driver_1",
          bankAccountId: "ba_1",
          amount: 1000,
          feeAmount: 10,
          netAmount: 990,
          currency: "NGN",
        };
      },
      async claimWithdrawalDispatchRecovery(input) {
        calls.push(["claim", input.attemptId]);
        return { claimed: true };
      },
      async getDriverBankAccount(input) {
        calls.push(["bank", input.bankAccountId, input.includeSecret]);
        return { bankCode: "058", encryptedAccountNumber };
      },
      async setWithdrawalTransferDispatch(input) {
        calls.push([
          "dispatch",
          input.attemptId,
          input.flutterwaveTransferId,
          input.allowClaimedRecovery,
        ]);
        return { updated: true, recoveryApplied: true };
      },
      async recordWithdrawalAttemptProviderStatus(input) {
        calls.push(["record", input.providerStatus, input.amount]);
      },
      async finalizeWithdrawal(input) {
        calls.push(["finalize", input.providerTransferId, input.amount]);
        return { withdrawal: { status: "successful" } };
      },
    },
    flutterwave: {
      async createDirectBankTransfer(input) {
        calls.push([
          "replay",
          input.accountNumber,
          input.amountNaira,
          input.idempotencyKey,
          input.traceId,
        ]);
        return {
          id: "trf_recovered",
          reference: input.reference,
          status: "NEW",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
      async retrieveTransfer(id, headers) {
        calls.push(["retrieve", id, headers.idempotencyKey, headers.traceId]);
        return {
          id,
          reference: "UNIRIDEWDdriver120260815abc123",
          status: "SUCCESSFUL",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
    },
  });

  try {
    const summary = await reconciler({ logger: createLogger(), now: () => 180000 });
    assert.equal(summary.successful, 1);
  } finally {
    if (previousKey == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previousKey;
  }

  assert.deepEqual(calls, [
    ["claim", "wd_recover_attempt_1"],
    ["bank", "ba_1", true],
    [
      "replay",
      "0123456789",
      990,
      "UNIRIDEWD1234567890abcdef",
      "UNIRIDEWDdriver120260815abc123",
    ],
    ["dispatch", "wd_recover_attempt_1", "trf_recovered", true],
    [
      "retrieve",
      "trf_recovered",
      "UNIRIDEWD1234567890abcdef",
      "UNIRIDEWDdriver120260815abc123",
    ],
    ["record", "successful", 990],
    ["finalize", "trf_recovered", 990],
  ]);
});

test("withdrawal reconciler logs stale review-required withdrawals", async () => {
  const logger = createLogger();
  const reconciler = createWalletWithdrawalReconciler({
    wallets: {
      async listProcessingWithdrawalAttemptsForReconciliation() {
        return [];
      },
      async listReviewRequiredWithdrawalsForAlert(input) {
        assert.equal(input.limit, 25);
        return [
          {
            withdrawalId: "wd_review",
            driverId: "driver_1",
            status: "review_required",
            activeAttemptId: "wd_review_attempt_1",
            reviewReason: "Provider state unknown.",
            updatedAt: new Date(0),
          },
        ];
      },
    },
    flutterwave: {
      async retrieveTransfer() {
        throw new Error("should not verify review-only alert");
      },
    },
    reviewAlertAgeMs: 60000,
  });

  const summary = await reconciler({ logger, now: () => 120000 });

  assert.equal(summary.reviewAlerts, 1);
  assert.equal(
    logger.entries.some(
      (entry) => entry.event === "wallet_withdrawal_review_required_sla_breached"
    ),
    true
  );
});
