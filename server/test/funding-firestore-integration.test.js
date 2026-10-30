const test = require("node:test");
const assert = require("node:assert/strict");

const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const { createFundingStore } = require("../fundingStore");
const { createWalletStore } = require("../walletStore");
const { confirmDeposit } = require("../walletDepositConfirmation");

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

function bankInstructions() {
  return {
    payableAmount: 1500,
    paymentInstructions: {
      bankName: "Flutterwave MFB",
      accountNumber: "1234567890",
      note: "Test transfer",
    },
    expiresAt: new Date("2099-10-30T12:00:00.000Z"),
  };
}

test(
  "native funding survives retries, credits once, and globally claims provider transactions",
  { skip: !emulatorAvailable, timeout: 30_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-integration-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const wallets = createWalletStore({ firestore });
    const createdAtMs = Date.parse("2026-10-30T00:00:00.000Z");

    const first = await funding.createOrLoadIntent({
      userId: "student_funding_e2e",
      role: "student",
      clientRequestId: "request_funding_e2e_1",
      amount: 1500,
      txRef: "DGF-funding-e2e-1",
      depositId: "deposit_funding_e2e_1",
      leaseOwner: "api_e2e_1",
      now: () => createdAtMs,
    });
    assert.equal(first.created, true);
    assert.equal(first.ownsCreationLease, true);

    const duplicate = await funding.createOrLoadIntent({
      userId: "student_funding_e2e",
      role: "student",
      clientRequestId: "request_funding_e2e_1",
      amount: 1500,
      txRef: "DGF-unused-retry-reference",
      depositId: "deposit_unused_retry",
      leaseOwner: "api_e2e_retry",
      now: () => createdAtMs + 1_000,
    });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.intent.txRef, "DGF-funding-e2e-1");

    await funding.completeInstructions({
      intentId: first.intent.intentId,
      ...bankInstructions(),
      now: () => createdAtMs + 2_000,
    });
    const instructed = await funding.getIntentForUser({
      intentId: first.intent.intentId,
      userId: "student_funding_e2e",
    });
    assert.equal(instructed.status, "AWAITING_PAYMENT");
    assert.equal(instructed.paymentInstructions.accountNumber, "1234567890");

    const verifiedTransaction = {
      id: 991001,
      tx_ref: "DGF-funding-e2e-1",
      currency: "NGN",
      amount: 1400,
      charged_amount: 1500,
      status: "successful",
    };
    const flutterwave = {
      async verifyTransactionById() {
        return verifiedTransaction;
      },
      async verifyTransactionByReference() {
        return verifiedTransaction;
      },
    };

    const credited = await confirmDeposit({
      wallets,
      flutterwave,
      txRef: "DGF-funding-e2e-1",
      transactionId: "991001",
    });
    assert.equal(credited.status, "successful");
    assert.equal(credited.paidAmount, 1400);
    assert.equal(credited.walletBalance, 1400);

    const replay = await confirmDeposit({
      wallets,
      flutterwave,
      txRef: "DGF-funding-e2e-1",
      transactionId: "991001",
    });
    assert.equal(replay.status, "successful");
    assert.equal(replay.alreadyCredited, true);
    const walletAfterReplay = await firestore
      .collection("wallets")
      .doc("student_funding_e2e")
      .get();
    assert.equal(walletAfterReplay.data().availableBalance, 1400);

    const second = await funding.createOrLoadIntent({
      userId: "student_funding_e2e",
      role: "student",
      clientRequestId: "request_funding_e2e_2",
      amount: 1500,
      txRef: "DGF-funding-e2e-2",
      depositId: "deposit_funding_e2e_2",
      leaseOwner: "api_e2e_2",
      now: () => createdAtMs + 3_000,
    });
    await funding.completeInstructions({
      intentId: second.intent.intentId,
      ...bankInstructions(),
      now: () => createdAtMs + 4_000,
    });
    const conflictingTransaction = {
      ...verifiedTransaction,
      tx_ref: "DGF-funding-e2e-2",
    };
    const conflict = await confirmDeposit({
      wallets,
      flutterwave: {
        async verifyTransactionById() {
          return conflictingTransaction;
        },
        async verifyTransactionByReference() {
          return conflictingTransaction;
        },
      },
      txRef: "DGF-funding-e2e-2",
      transactionId: "991001",
    });
    assert.equal(conflict.status, "review_required");
    const walletAfterConflict = await firestore
      .collection("wallets")
      .doc("student_funding_e2e")
      .get();
    assert.equal(walletAfterConflict.data().availableBalance, 1400);

    const webhook = {
      event: "charge.completed",
      data: { id: 991001, status: "successful" },
    };
    const receiptOne = await funding.recordWebhookEvent({
      rawBody: JSON.stringify(webhook),
      body: webhook,
      txRef: "DGF-funding-e2e-1",
      transactionId: 991001,
    });
    const receiptTwo = await funding.recordWebhookEvent({
      rawBody: JSON.stringify({ data: webhook.data, event: webhook.event }),
      body: webhook,
      txRef: "DGF-funding-e2e-1",
      transactionId: 991001,
    });
    assert.equal(receiptTwo.eventId, receiptOne.eventId);
    const eventSnapshot = await firestore
      .collection("provider_webhook_events")
      .doc(receiptOne.eventId)
      .get();
    assert.equal(eventSnapshot.data().attempts, 0);
  }
);

test(
  "an expired provider-creation lease becomes reviewable without duplicating the charge",
  { skip: !emulatorAvailable, timeout: 20_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-crash-window-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const createdAtMs = Date.parse("2026-10-30T01:00:00.000Z");
    const input = {
      userId: "student_crash_window",
      role: "student",
      clientRequestId: "request_crash_window_1",
      amount: 1500,
      txRef: "DGF-crash-window-1",
      depositId: "deposit_crash_window_1",
      leaseOwner: "api_crashed",
      leaseMs: 60_000,
    };
    const created = await funding.createOrLoadIntent({
      ...input,
      now: () => createdAtMs,
    });

    const recovered = await funding.createOrLoadIntent({
      ...input,
      txRef: "DGF-should-not-be-used",
      depositId: "deposit_should_not_be_used",
      leaseOwner: "api_recovery",
      now: () => createdAtMs + 60_001,
    });

    assert.equal(recovered.intent.intentId, created.intent.intentId);
    assert.equal(recovered.intent.status, "REVIEW_REQUIRED");
    assert.equal(recovered.intent.initiationState, "CREATION_LEASE_EXPIRED");
    assert.equal(recovered.ownsCreationLease, false);
    const deposit = await firestore
      .collection("wallet_transactions")
      .doc("deposit_crash_window_1")
      .get();
    assert.equal(deposit.data().fundingStatus, "REVIEW_REQUIRED");
    assert.equal(deposit.data().status, "pending");
  }
);
