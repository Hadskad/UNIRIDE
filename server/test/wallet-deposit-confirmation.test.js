const { normalizeFunding } = require("../money");
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  confirmDeposit,
  validateSuccessfulFlutterwaveTransaction,
} = require("../walletDepositConfirmation");

function createDeposit(overrides = {}) {
  return {
    txId: "dep_123",
    userId: "student_1",
    type: "deposit",
    direction: "credit",
    amount: 1500,
    currency: "NGN",
    status: "pending",
    credited: false,
    provider: "flutterwave",
    txRef: "UNIRIDE_DEP_student_1_123",
    ...overrides,
  };
}

function createWallets(deposit) {
  const updates = [];
  const credits = [];
  return {
    updates,
    credits,
    async findDepositByTxRef(txRef) {
      return txRef === deposit?.txRef ? deposit : null;
    },
    async updateDepositConfirmationStatus(update) {
      updates.push(update);
    },
    async creditVerifiedDeposit(input) {
      credits.push(input);
      return {
        alreadyCredited: false,
        walletBalance: 2500,
        balanceBefore: 1000,
        balanceAfter: 2500,
        ledgerId: `ledger_${input.txId}`,
      };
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
    warn(payload) {
      entries.push({ level: "warn", ...payload });
    },
    error(payload) {
      entries.push({ level: "error", ...payload });
    },
  };
}

test("validateSuccessfulFlutterwaveTransaction accepts matching successful payment data", () => {
  const result = validateSuccessfulFlutterwaveTransaction({
    deposit: createDeposit(),
    transaction: {
      id: 123456789,
      status: "successful",
      tx_ref: "UNIRIDE_DEP_student_1_123",
      amount: 1500,
      charged_amount: 1500,
      currency: "NGN",
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.paidAmount, 1500);
  assert.equal(result.flutterwaveTransactionId, 123456789);
});

test("verified principal is checked against raw checkout and funding boundaries before rounding", () => {
  const deposit = createDeposit();
  const transaction = { id: 123456789, status: "successful", tx_ref: deposit.txRef,
    currency: "NGN", amount: "1500.005", charged_amount: "1600.00", app_fee: "0.005" };
  const verify = (amount, overrides = {}, fundingDeposit = deposit) =>
    validateSuccessfulFlutterwaveTransaction({ deposit: fundingDeposit,
      transaction: { ...transaction, amount, ...overrides }, maxDirectFundingAmount: 20000 });
  const overpayment = verify("1500.005");
  assert.equal(overpayment.ok, true);
  assert.equal(overpayment.normalization.principal.amountKobo, 150001);
  assert.equal(overpayment.normalization.providerFees.amountKobo, 1);
  assert.equal(verify("1499.9999").ok, false);
  assert.equal(verify("20000").ok, true);
  assert.equal(verify("20000.0001").ok, false);
  assert.equal(verify("1499.9999", {}, { ...deposit, fundingIntentId: "native" }).ok, true);
  assert.equal(verify("1500", { app_fee: "1500.0001" }).ok, false);
  for (const amount of ["-1", "0.004", "90071992547409.915", {}]) {
    assert.equal(verify(amount).ok, false);
  }
});

test("confirmDeposit verifies by transaction id and credits valid deposits", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const calls = [];
  const logger = createCapturingLogger();

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById(transactionId) {
        calls.push(["id", transactionId]);
        return {
          id: 123456789,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1500,
          charged_amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
    logger,
  });

  assert.equal(result.status, "successful");
  assert.equal(result.walletBalance, 2500);
  assert.equal(result.balanceBefore, 1000);
  assert.equal(result.balanceAfter, 2500);
  assert.equal(result.ledgerId, "ledger_dep_123");
  assert.deepEqual(calls, [["id", "123456789"]]);
  assert.deepEqual(wallets.credits, [
    {
      txId: "dep_123",
      flutterwaveTransactionId: 123456789,
      normalization: normalizeFunding("1500"),
    },
  ]);
  assert.deepEqual(wallets.updates, []);
  assert.deepEqual(
    logger.entries.filter((entry) =>
      [
        "wallet_deposit_verification_started",
        "wallet_deposit_credited",
        "wallet_deposit_verification_succeeded",
      ].includes(entry.event)
    ),
    [
      {
        level: "info",
        event: "wallet_deposit_verification_started",
        txRef: deposit.txRef,
        transactionId: "123456789",
        provider: "flutterwave",
      },
      {
        level: "info",
        event: "wallet_deposit_credited",
        userId: "student_1",
        txId: "dep_123",
        txRef: deposit.txRef,
        amount: 1500,
        grossAmount: 1500,
        commissionAmount: null,
        creditedAmount: null,
        currency: "NGN",
        walletBalance: 2500,
        balanceBefore: 1000,
        balanceAfter: 2500,
        ledgerId: "ledger_dep_123",
        flutterwaveTransactionId: 123456789,
      },
      {
        level: "info",
        event: "wallet_deposit_verification_succeeded",
        userId: "student_1",
        txId: "dep_123",
        txRef: deposit.txRef,
        status: "successful",
        alreadyCredited: false,
        flutterwaveTransactionId: 123456789,
      },
    ]
  );
});

test("confirmDeposit verifies by transaction reference when transaction id is absent", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const calls = [];

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        throw new Error("should not be called");
      },
      async verifyTransactionByReference(txRef) {
        calls.push(["reference", txRef]);
        return {
          id: 123456789,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
    },
    txRef: deposit.txRef,
  });

  assert.equal(result.status, "successful");
  assert.deepEqual(calls, [["reference", deposit.txRef]]);
  assert.deepEqual(wallets.credits, [
    {
      txId: "dep_123",
      flutterwaveTransactionId: 123456789,
      normalization: normalizeFunding("1500"),
    },
  ]);
});

test("confirmDeposit resolves tx_ref from Flutterwave when only transaction id is present", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const calls = [];

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById(transactionId) {
        calls.push(["id", transactionId]);
        return {
          id: 123456789,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    transactionId: "123456789",
  });

  assert.equal(result.status, "successful");
  assert.deepEqual(calls, [["id", "123456789"]]);
  assert.deepEqual(wallets.credits, [
    {
      txId: "dep_123",
      flutterwaveTransactionId: 123456789,
      normalization: normalizeFunding("1500"),
    },
  ]);
});

test("confirmDeposit falls back to transaction reference when webhook id is not numeric", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const calls = [];

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        throw new Error("should not be called");
      },
      async verifyTransactionByReference(txRef) {
        calls.push(["reference", txRef]);
        return {
          id: 123456789,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
    },
    txRef: deposit.txRef,
    transactionId: "chg_123",
  });

  assert.equal(result.status, "successful");
  assert.deepEqual(calls, [["reference", deposit.txRef]]);
});

test("confirmDeposit returns pending without updating when Flutterwave is not successful yet", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const logger = createCapturingLogger();

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 123456789,
          status: "pending",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
    logger,
  });

  assert.equal(result.status, "pending");
  assert.deepEqual(wallets.updates, []);
  assert.deepEqual(wallets.credits, []);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_verification_pending"),
    true
  );
});

test("confirmDeposit marks reference mismatches as review_required", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 123456789,
          status: "successful",
          tx_ref: "wrong_ref",
          amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
  });

  assert.equal(result.status, "review_required");
  assert.equal(result.reviewCode, "PAYMENT_REFERENCE_MISMATCH");
  assert.deepEqual(wallets.credits, []);
  assert.deepEqual(wallets.updates, [
    {
      txId: "dep_123",
      status: "review_required",
      flutterwaveTransactionId: 123456789,
      failureReason: "Transaction reference mismatch.",
    },
  ]);
});

test("confirmDeposit marks amount mismatches as review_required", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 123456789,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1400,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
  });

  assert.equal(result.status, "review_required");
  assert.deepEqual(wallets.credits, []);
  assert.equal(wallets.updates[0].failureReason, "Amount mismatch.");
});

test("direct funding credits the verified principal even when it differs from requested", async () => {
  const deposit = createDeposit({
    fundingIntentId: "fund_123",
    requestedAmount: 1500,
  });
  const wallets = createWallets(deposit);

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 987654321,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1400,
          charged_amount: 1450,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "987654321",
  });

  assert.equal(result.status, "successful");
  assert.equal(result.paidAmount, 1400);
  assert.deepEqual(wallets.credits, [
    {
      txId: deposit.txId,
      flutterwaveTransactionId: 987654321,
      normalization: normalizeFunding("1400"),
      creditedPrincipalAmount: 1400,
      fundingIntentId: "fund_123",
    },
  ]);
});

test("direct funding requires a durable numeric provider transaction identity", () => {
  const result = validateSuccessfulFlutterwaveTransaction({
    deposit: createDeposit({ fundingIntentId: "fund_123" }),
    transaction: {
      status: "successful",
      tx_ref: "UNIRIDE_DEP_student_1_123",
      amount: 1500,
      currency: "NGN",
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, "review_required");
});

test("a verified late payment enters review if account deletion already won the race", async () => {
  const deposit = createDeposit({ fundingIntentId: "fund_123" });
  const wallets = createWallets(deposit);
  wallets.creditVerifiedDeposit = async () => {
    const error = new Error("Account deletion is in progress.");
    error.code = "wallet/account-deletion-pending";
    throw error;
  };

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 987654322,
          status: "successful",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "987654322",
  });

  assert.equal(result.status, "review_required");
  assert.equal(result.reviewCode, "ACCOUNT_DELETION_CONFLICT");
  assert.equal(wallets.credits.length, 0);
  assert.equal(wallets.updates[0].status, "review_required");
});

test("confirmDeposit marks failed provider statuses as failed", async () => {
  const deposit = createDeposit();
  const wallets = createWallets(deposit);
  const logger = createCapturingLogger();

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        return {
          id: 123456789,
          status: "failed",
          tx_ref: deposit.txRef,
          amount: 1500,
          currency: "NGN",
        };
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
    logger,
  });

  assert.equal(result.status, "failed");
  assert.deepEqual(wallets.credits, []);
  assert.deepEqual(wallets.updates, [
    {
      txId: "dep_123",
      status: "failed",
      flutterwaveTransactionId: 123456789,
      failureReason: "Flutterwave status: failed.",
    },
  ]);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_verification_failed"),
    true
  );
});

test("confirmDeposit returns safely for already credited deposits", async () => {
  const deposit = createDeposit({
    status: "successful",
    credited: true,
  });
  const wallets = createWallets(deposit);

  const result = await confirmDeposit({
    wallets,
    flutterwave: {
      async verifyTransactionById() {
        throw new Error("should not be called");
      },
      async verifyTransactionByReference() {
        throw new Error("should not be called");
      },
    },
    txRef: deposit.txRef,
    transactionId: "123456789",
  });

  assert.equal(result.status, "successful");
  assert.equal(result.alreadyCredited, true);
  assert.deepEqual(wallets.credits, []);
  assert.deepEqual(wallets.updates, []);
});
