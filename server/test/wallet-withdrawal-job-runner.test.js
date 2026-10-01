const assert = require("node:assert/strict");
const test = require("node:test");

const { encryptBankAccountNumber } = require("../bankAccountCrypto");
const {
  createWalletWithdrawalJobRunner,
  retryDelayMs,
} = require("../services/walletWithdrawalJobRunner");
const { createWithdrawalDispatchFingerprint } = require("../withdrawalDispatchIdentity");

const ENCRYPTION_KEY = Buffer.alloc(32, 9);

function fixture({ phase = "verify", transferId = "trf_1" } = {}) {
  const withdrawal = {
    withdrawalId: "wd_12345678",
    driverId: "driver_1",
    bankAccountId: "bank_1",
    status: "processing",
    activeAttemptId: "wd_12345678_attempt_1",
    amount: 1000,
    netAmount: 990,
    currency: "NGN",
  };
  const attempt = {
    attemptId: withdrawal.activeAttemptId,
    withdrawalId: withdrawal.withdrawalId,
    driverId: withdrawal.driverId,
    status: "processing",
    dispatchStatus: transferId ? "sent" : "pending",
    providerTransferId: transferId,
    providerReference: "UNIRIDEWD123456789",
    providerIdempotencyKey: "UNIRIDEWDIDEMPOTENCY123",
    providerTransport: "fly_gateway_v1",
    providerCallbackUrl: "https://api.uniride.app/webhooks/flutterwave",
    providerNarration: "UniRide Driver Withdrawal",
    traceId: "UNIRIDEWDTRACE123456",
  };
  const job = {
    jobId: attempt.attemptId,
    withdrawalId: withdrawal.withdrawalId,
    attemptId: attempt.attemptId,
    phase,
    status: "leased",
    leaseToken: "lease_1",
    attemptCount: 1,
  };
  return { withdrawal, attempt, job };
}

function createRunner({ wallets, flutterwave, now = () => 1_000_000 } = {}) {
  return createWalletWithdrawalJobRunner({
    wallets: {
      async claimDueWithdrawalJobs() {
        return [];
      },
      async renewWithdrawalJobLease() {
        return true;
      },
      ...wallets,
    },
    flutterwave: {
      async createDirectBankTransfer() {
        throw new Error("unexpected create");
      },
      async retrieveTransfer() {
        throw new Error("unexpected retrieve");
      },
      ...flutterwave,
    },
    workerId: "worker_1",
    now,
    random: () => 0.5,
  });
}

test("withdrawal job runner verifies and finalizes a matching successful transfer", async () => {
  const { withdrawal, attempt, job } = fixture();
  const calls = [];
  const runner = createRunner({
    wallets: {
      async getWithdrawalForAdmin() { return withdrawal; },
      async getWithdrawalAttempt() { return attempt; },
      async recordWithdrawalAttemptProviderStatus(input) { calls.push(["record", input.providerStatus]); },
      async finalizeWithdrawal(input) {
        calls.push(["finalize", input.providerTransferId]);
        return { withdrawal: { ...withdrawal, status: "successful" } };
      },
      async completeWithdrawalJob(input) { calls.push(["complete", input.leaseToken]); return true; },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: "trf_1",
          reference: attempt.providerReference,
          status: "SUCCESSFUL",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
    },
  });

  assert.equal(await runner.processJob(job), "successful");
  assert.deepEqual(calls, [
    ["record", "successful"],
    ["finalize", "trf_1"],
    ["complete", "lease_1"],
  ]);
});

test("withdrawal job runner keeps transient provider verification failures processing", async () => {
  const { withdrawal, attempt, job } = fixture();
  const reschedules = [];
  const runner = createRunner({
    wallets: {
      async getWithdrawalForAdmin() { return withdrawal; },
      async getWithdrawalAttempt() { return attempt; },
      async rescheduleWithdrawalJob(input) { reschedules.push(input); return true; },
    },
    flutterwave: {
      async retrieveTransfer() {
        const error = new Error("temporary provider outage");
        error.statusCode = 503;
        throw error;
      },
    },
  });

  assert.equal(await runner.processJob(job), "rescheduled");
  assert.equal(reschedules.length, 1);
  assert.equal(reschedules[0].phase, "verify");
  assert.equal(reschedules[0].jobId, job.jobId);
});

test("withdrawal job runner retries incomplete provider verification without review", async () => {
  const { withdrawal, attempt, job } = fixture();
  const calls = [];
  const runner = createRunner({
    wallets: {
      async getWithdrawalForAdmin() { return withdrawal; },
      async getWithdrawalAttempt() { return attempt; },
      async rescheduleWithdrawalJob(input) { calls.push(["reschedule", input.errorClass]); return true; },
      async markWithdrawalReview() { calls.push(["review"]); },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: attempt.providerTransferId,
          reference: attempt.providerReference,
          status: "PENDING",
          amount: null,
        };
      },
    },
  });

  assert.equal(await runner.processJob(job), "rescheduled");
  assert.deepEqual(calls, [["reschedule", "PROVIDER_INCOMPLETE_RESPONSE"]]);
});

test("withdrawal job runner persists provider identity before verifying incomplete details", async () => {
  const previous = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = ENCRYPTION_KEY.toString("base64");
  try {
    const { withdrawal, attempt, job } = fixture({ phase: "dispatch", transferId: null });
    const encryptedAccountNumber = encryptBankAccountNumber("0123456789", { key: ENCRYPTION_KEY });
    const bankAccount = { bankAccountId: "bank_1", bankCode: "058", encryptedAccountNumber };
    attempt.dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
      withdrawalId: withdrawal.withdrawalId,
      attemptId: attempt.attemptId,
      driverId: withdrawal.driverId,
      bankAccountId: withdrawal.bankAccountId,
      bankCode: bankAccount.bankCode,
      encryptedAccountNumber,
      amountNaira: 990,
      currency: "NGN",
      callbackUrl: attempt.providerCallbackUrl,
      narration: attempt.providerNarration,
      reference: attempt.providerReference,
      idempotencyKey: attempt.providerIdempotencyKey,
      traceId: attempt.traceId,
    });
    const calls = [];
    const runner = createRunner({
      wallets: {
        async getWithdrawalForAdmin() { return withdrawal; },
        async getWithdrawalAttempt() { return attempt; },
        async markWithdrawalDispatchStarted() { return { ...attempt, dispatchStatus: "dispatch_started" }; },
        async getDriverBankAccount() { return bankAccount; },
        async setWithdrawalTransferDispatch(input) { calls.push(["persist", input.flutterwaveTransferId]); return { updated: true }; },
        async advanceWithdrawalJobToVerification(input) { calls.push(["advance", input.jobId]); return true; },
      },
      flutterwave: {
        async createDirectBankTransfer(input) {
          assert.equal(input.accountNumber, "0123456789");
          assert.equal(input.idempotencyKey, attempt.providerIdempotencyKey);
          return {
            id: "trf_2",
            reference: attempt.providerReference,
            status: "NEW",
          };
        },
      },
    });

    assert.equal(await runner.processJob(job), "dispatched");
    assert.deepEqual(calls, [["persist", "trf_2"], ["advance", job.jobId]]);
  } finally {
    if (previous == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previous;
  }
});

test("withdrawal job runner reviews a gateway idempotency contradiction", async () => {
  const previous = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = ENCRYPTION_KEY.toString("base64");
  try {
    const { withdrawal, attempt, job } = fixture({ phase: "dispatch", transferId: null });
    const encryptedAccountNumber = encryptBankAccountNumber("0123456789", { key: ENCRYPTION_KEY });
    const bankAccount = { bankAccountId: "bank_1", bankCode: "058", encryptedAccountNumber };
    attempt.dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
      withdrawalId: withdrawal.withdrawalId,
      attemptId: attempt.attemptId,
      driverId: withdrawal.driverId,
      bankAccountId: withdrawal.bankAccountId,
      bankCode: bankAccount.bankCode,
      encryptedAccountNumber,
      amountNaira: 990,
      currency: "NGN",
      callbackUrl: attempt.providerCallbackUrl,
      narration: attempt.providerNarration,
      reference: attempt.providerReference,
      idempotencyKey: attempt.providerIdempotencyKey,
      traceId: attempt.traceId,
    });
    const calls = [];
    const runner = createRunner({
      wallets: {
        async getWithdrawalForAdmin() { return withdrawal; },
        async getWithdrawalAttempt() { return attempt; },
        async markWithdrawalDispatchStarted() { return { ...attempt, dispatchStatus: "dispatch_started" }; },
        async getDriverBankAccount() { return bankAccount; },
        async markWithdrawalReview(input) { calls.push(["review", input.reviewCode]); },
        async completeWithdrawalJob() { calls.push(["complete"]); return true; },
      },
      flutterwave: {
        async createDirectBankTransfer() {
          const error = new Error("Idempotency key payload mismatch.");
          error.code = "IDEMPOTENCY_PAYLOAD_MISMATCH";
          error.statusCode = 409;
          error.dispatchOutcome = "not_sent";
          error.retryable = false;
          throw error;
        },
      },
    });

    assert.equal(await runner.processJob(job), "review_required");
    assert.deepEqual(calls, [["review", "PROVIDER_IDEMPOTENCY_MISMATCH"], ["complete"]]);
  } finally {
    if (previous == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previous;
  }
});

test("withdrawal job runner reverses the first durably journaled provider rejection", async () => {
  const previous = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = ENCRYPTION_KEY.toString("base64");
  try {
    const { withdrawal, attempt, job } = fixture({ phase: "dispatch", transferId: null });
    const encryptedAccountNumber = encryptBankAccountNumber("0123456789", { key: ENCRYPTION_KEY });
    const bankAccount = { bankAccountId: "bank_1", bankCode: "058", encryptedAccountNumber };
    attempt.dispatchStatus = "dispatch_unknown";
    attempt.dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
      withdrawalId: withdrawal.withdrawalId,
      attemptId: attempt.attemptId,
      driverId: withdrawal.driverId,
      bankAccountId: withdrawal.bankAccountId,
      bankCode: bankAccount.bankCode,
      encryptedAccountNumber,
      amountNaira: 990,
      currency: "NGN",
      callbackUrl: attempt.providerCallbackUrl,
      narration: attempt.providerNarration,
      reference: attempt.providerReference,
      idempotencyKey: attempt.providerIdempotencyKey,
      traceId: attempt.traceId,
    });
    const calls = [];
    const runner = createRunner({
      wallets: {
        async getWithdrawalForAdmin() { return withdrawal; },
        async getWithdrawalAttempt() { return attempt; },
        async claimWithdrawalDispatchRecovery() {
          return {
            claimed: true,
            attempt: { ...attempt, dispatchStatus: "dispatch_recovery_started" },
          };
        },
        async getDriverBankAccount() { return bankAccount; },
        async markWithdrawalDispatchRecoveryFailed(input) {
          calls.push(["failed", input.definitivelyRejected, input.retryable]);
          return { updated: true, reviewRequired: false, safeToReverse: true };
        },
        async reverseWithdrawalPending() { calls.push(["reverse"]); },
        async completeWithdrawalJob() { calls.push(["complete"]); return true; },
      },
      flutterwave: {
        async createDirectBankTransfer() {
          const error = new Error("Provider rejected transfer.");
          error.code = "PROVIDER_REJECTED";
          error.statusCode = 422;
          error.dispatchOutcome = "provider_rejected";
          error.retryable = false;
          error.responseBody = { replayed: false };
          throw error;
        },
      },
    });

    assert.equal(await runner.processJob(job), "reversed");
    assert.deepEqual(calls, [["failed", true, false], ["reverse"], ["complete"]]);
  } finally {
    if (previous == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previous;
  }
});

test("withdrawal job runner keeps a correctable recovery rejection processing", async () => {
  const previous = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = ENCRYPTION_KEY.toString("base64");
  try {
    const { withdrawal, attempt, job } = fixture({ phase: "dispatch", transferId: null });
    const encryptedAccountNumber = encryptBankAccountNumber("0123456789", {
      key: ENCRYPTION_KEY,
    });
    const bankAccount = {
      bankAccountId: "bank_1",
      bankCode: "058",
      encryptedAccountNumber,
    };
    attempt.dispatchStatus = "dispatch_unknown";
    attempt.dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
      withdrawalId: withdrawal.withdrawalId,
      attemptId: attempt.attemptId,
      driverId: withdrawal.driverId,
      bankAccountId: withdrawal.bankAccountId,
      bankCode: bankAccount.bankCode,
      encryptedAccountNumber,
      amountNaira: 990,
      currency: "NGN",
      callbackUrl: attempt.providerCallbackUrl,
      narration: attempt.providerNarration,
      reference: attempt.providerReference,
      idempotencyKey: attempt.providerIdempotencyKey,
      traceId: attempt.traceId,
    });
    const calls = [];
    const runner = createRunner({
      wallets: {
        async getWithdrawalForAdmin() { return withdrawal; },
        async getWithdrawalAttempt() { return attempt; },
        async claimWithdrawalDispatchRecovery() {
          return {
            claimed: true,
            attempt: { ...attempt, dispatchStatus: "dispatch_recovery_started" },
          };
        },
        async getDriverBankAccount() { return bankAccount; },
        async markWithdrawalDispatchRecoveryFailed(input) {
          calls.push(["failed", input.definitivelyRejected, input.retryable]);
          return { updated: true, reviewRequired: false, safeToReverse: false };
        },
        async rescheduleWithdrawalJob(input) {
          calls.push(["reschedule", input.phase]);
          return true;
        },
      },
      flutterwave: {
        async createDirectBankTransfer() {
          const error = new Error("Gateway callback configuration changed.");
          error.code = "INVALID_REQUEST";
          error.statusCode = 400;
          error.dispatchOutcome = "not_sent";
          error.retryable = false;
          throw error;
        },
      },
    });

    assert.equal(await runner.processJob(job), "rescheduled");
    assert.deepEqual(calls, [
      ["failed", false, true],
      ["reschedule", "dispatch"],
    ]);
  } finally {
    if (previous == null) delete process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY = previous;
  }
});

test("withdrawal job runner reserves review for provider identity contradictions", async () => {
  const { withdrawal, attempt, job } = fixture();
  const calls = [];
  const runner = createRunner({
    wallets: {
      async getWithdrawalForAdmin() { return withdrawal; },
      async getWithdrawalAttempt() { return attempt; },
      async markWithdrawalReview(input) { calls.push(["review", input.reviewCode]); },
      async completeWithdrawalJob() { calls.push(["complete"]); return true; },
    },
    flutterwave: {
      async retrieveTransfer() {
        return {
          id: "trf_other",
          reference: attempt.providerReference,
          status: "SUCCESSFUL",
          amount: { value: 990 },
          destination_currency: "NGN",
        };
      },
    },
  });

  assert.equal(await runner.processJob(job), "review_required");
  assert.deepEqual(calls, [["review", "PROVIDER_IDENTITY_MISMATCH"], ["complete"]]);
});

test("withdrawal retry backoff is bounded and deterministic with injected jitter", () => {
  assert.equal(retryDelayMs(1, "dispatch", () => 0.5), 2000);
  assert.equal(retryDelayMs(1, "verify", () => 0.5), 10000);
  assert.equal(retryDelayMs(100, "verify", () => 0.5), 300000);
});

test("withdrawal job runner leases no more work than it can start concurrently", async () => {
  let requestedLimit = null;
  const runner = createWalletWithdrawalJobRunner({
    wallets: {
      async claimDueWithdrawalJobs({ limit }) {
        requestedLimit = limit;
        return [];
      },
      async renewWithdrawalJobLease() {
        return true;
      },
    },
    flutterwave: {
      async createDirectBankTransfer() {},
      async retrieveTransfer() {},
    },
    workerId: "worker_1",
    batchSize: 25,
    concurrency: 4,
    now: () => 1_000_000,
  });

  assert.deepEqual(await runner.runOnce(), { claimed: 0, results: [] });
  assert.equal(requestedLimit, 4);
});

test("withdrawal job runner reschedules a transient failure before provider dispatch", async () => {
  const { withdrawal, attempt, job } = fixture({ phase: "dispatch", transferId: null });
  const reschedules = [];
  const runner = createRunner({
    wallets: {
      async getWithdrawalForAdmin() { return withdrawal; },
      async getWithdrawalAttempt() { return attempt; },
      async markWithdrawalDispatchStarted() {
        throw new Error("temporary Firestore outage");
      },
      async rescheduleWithdrawalJob(input) {
        reschedules.push(input);
        return true;
      },
    },
  });

  assert.equal(await runner.processJob(job), "errored");
  assert.equal(reschedules.length, 1);
  assert.equal(reschedules[0].phase, "dispatch");
  assert.equal(reschedules[0].errorMessage, "temporary Firestore outage");
});
