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
    const creditedIntent = await funding.getIntentForUser({
      intentId: first.intent.intentId,
      userId: "student_funding_e2e",
    });
    assert.equal(creditedIntent.status, "CREDITED");
    assert.equal(creditedIntent.creditedAmount, 1400);
    const creditedDeposit = await firestore
      .collection("wallet_transactions")
      .doc("deposit_funding_e2e_1")
      .get();
    assert.equal(creditedDeposit.data().fundingStatus, "CREDITED");

    await firestore.collection("funding_intents").doc(first.intent.intentId).update({
      status: "AWAITING_PAYMENT",
      creditedAmount: null,
    });
    const repairedIntent = await funding.repairCreditedIntent({
      intentId: first.intent.intentId,
      userId: "student_funding_e2e",
    });
    assert.equal(repairedIntent.status, "CREDITED");
    assert.equal(repairedIntent.creditedAmount, 1400);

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

    const journal = await firestore.doc("accounting_journals/deposit_deposit_funding_e2e_1").get();
    const entries = await firestore.collection("accounting_entries")
      .where("journalId", "==", journal.id).get();
    assert.equal(journal.data().totalDebitsMinor, 140_000);
    assert.equal(journal.data().totalCreditsMinor, 140_000);
    assert.equal(journal.data().metadata.providerTransactionId, "991001");
    assert.equal(entries.size, 2);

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
  "an expired provider-creation lease becomes recoverable without duplicating the charge",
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
    assert.equal(recovered.intent.status, "INITIATING");
    assert.equal(recovered.intent.initiationState, "UNKNOWN");
    assert.equal(recovered.ownsCreationLease, false);
    const deposit = await firestore
      .collection("wallet_transactions")
      .doc("deposit_crash_window_1")
      .get();
    assert.equal(deposit.data().fundingStatus, "INITIATING");
    assert.equal(deposit.data().status, "pending");
  }
);

test(
  "a late verified payment credits a pre-instruction failure exactly once",
  { skip: !emulatorAvailable, timeout: 20_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-late-payment-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const wallets = createWalletStore({ firestore });
    const created = await funding.createOrLoadIntent({
      userId: "student_late_payment",
      role: "student",
      clientRequestId: "request_late_payment_1",
      amount: 1500,
      txRef: "DGF-late-payment-1",
      depositId: "deposit_late_payment_1",
      leaseOwner: "api_late_payment",
    });
    await funding.updateIntentState({
      intentId: created.intent.intentId,
      status: "FAILED",
      initiationState: "PROVIDER_RESPONSE_INVALID",
      failureCode: "PROVIDER_INSTRUCTIONS_INVALID",
      failureReason: "Provider instructions were incomplete.",
      nextVerificationAt: null,
    });
    const verifiedTransaction = {
      id: 991101,
      tx_ref: "DGF-late-payment-1",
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

    const first = await confirmDeposit({
      wallets,
      flutterwave,
      txRef: "DGF-late-payment-1",
      transactionId: "991101",
    });
    const replay = await confirmDeposit({
      wallets,
      flutterwave,
      txRef: "DGF-late-payment-1",
      transactionId: "991101",
    });

    assert.equal(first.status, "successful");
    assert.equal(replay.status, "successful");
    assert.equal(replay.alreadyCredited, true);
    const recovered = await funding.getIntentForUser({
      intentId: created.intent.intentId,
      userId: "student_late_payment",
    });
    assert.equal(recovered.status, "CREDITED");
    assert.equal(recovered.failureCode, null);
    assert.equal(recovered.failureReason, null);
    const wallet = await firestore.collection("wallets").doc("student_late_payment").get();
    assert.equal(wallet.data().availableBalance, 1400);
    const ledger = await firestore
      .collection("wallet_ledger")
      .doc("ledger_deposit_late_payment_1")
      .get();
    assert.equal(ledger.exists, true);
  }
);

test(
  "audited no-payment resolution cannot create wallet credit",
  { skip: !emulatorAvailable, timeout: 20_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-review-resolution-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const createdAtMs = Date.parse("2026-10-29T00:00:00.000Z");
    const created = await funding.createOrLoadIntent({
      userId: "student_review_resolution",
      role: "student",
      clientRequestId: "request_review_resolution_1",
      amount: 1500,
      txRef: "DGF-review-resolution-1",
      depositId: "deposit_review_resolution_1",
      leaseOwner: "api_review_resolution",
      now: () => createdAtMs,
    });
    await funding.updateIntentState({
      intentId: created.intent.intentId,
      status: "REVIEW_REQUIRED",
      initiationState: "UNKNOWN",
      reviewReason: "Provider initiation outcome remained unknown.",
      reviewCode: "INITIATION_OUTCOME_UNKNOWN",
      reviewStage: "PRE_INSTRUCTIONS",
      now: () => createdAtMs + 60_000,
    });

    const resolved = await funding.resolveReviewNoPayment({
      intentId: created.intent.intentId,
      adminId: "admin_1",
      reason: "Fresh provider verification found no matching transaction.",
      requestId: "review_resolution_request_1",
      providerOutcome: "not_found",
      now: () => Date.now() + 48 * 60 * 60_000 + 1_000,
    });

    assert.equal(resolved.status, "FAILED");
    assert.equal(resolved.reviewResolution, "NO_PAYMENT_FOUND");
    const replay = await funding.resolveReviewNoPayment({
      intentId: created.intent.intentId,
      adminId: "admin_1",
      reason: "Fresh provider verification found no matching transaction.",
      requestId: "review_resolution_request_1",
      providerOutcome: "not_found",
      now: () => Date.now() + 48 * 60 * 60_000 + 2_000,
    });
    assert.equal(replay.status, "FAILED");
    const deposit = await firestore
      .collection("wallet_transactions")
      .doc("deposit_review_resolution_1")
      .get();
    assert.equal(deposit.data().status, "failed");
    assert.equal(deposit.data().credited, false);
    const wallet = await firestore
      .collection("wallets")
      .doc("student_review_resolution")
      .get();
    assert.equal(wallet.data().availableBalance, 0);
    const ledger = await firestore
      .collection("wallet_ledger")
      .doc("ledger_deposit_review_resolution_1")
      .get();
    assert.equal(ledger.exists, false);
    const audit = await firestore.collection("funding_review_audit").get();
    assert.equal(audit.docs.some((doc) => doc.data().intentId === created.intent.intentId), true);
    assert.equal(
      audit.docs.filter((doc) => doc.data().intentId === created.intent.intentId).length,
      1
    );
    const outbox = await firestore
      .collection("funding_notification_outbox")
      .doc(`funding_${created.intent.intentId}_failed`)
      .get();
    assert.equal(outbox.data().state, "pending");
  }
);

test(
  "legacy pre-instruction reviews migrate transactionally to safe retryable failures",
  { skip: !emulatorAvailable, timeout: 20_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-policy-migration-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const created = await funding.createOrLoadIntent({
      userId: "student_policy_migration",
      role: "student",
      clientRequestId: "request_policy_migration_1",
      amount: 1500,
      txRef: "DGF-policy-migration-1",
      depositId: "deposit_policy_migration_1",
      leaseOwner: "api_policy_migration",
    });
    await funding.updateIntentState({
      intentId: created.intent.intentId,
      status: "REVIEW_REQUIRED",
      initiationState: "UNKNOWN",
      reviewReason: "Provider initiation outcome remained unknown.",
      reviewCode: "INITIATION_OUTCOME_UNKNOWN",
      reviewStage: "PRE_INSTRUCTIONS",
    });

    const recovery = await funding.getRecoveryForUser({
      userId: "student_policy_migration",
    });
    const migrated = await funding.getIntentForUser({
      intentId: created.intent.intentId,
      userId: "student_policy_migration",
    });
    const deposit = await firestore
      .collection("wallet_transactions")
      .doc("deposit_policy_migration_1")
      .get();

    assert.equal(recovery.activeIntent, null);
    assert.equal(recovery.attentionIntent, null);
    assert.equal(migrated.status, "FAILED");
    assert.equal(migrated.failureCode, "INITIATION_RECOVERY_EXHAUSTED");
    assert.equal(migrated.reviewResolution, "POLICY_RECLASSIFIED_SAFE_FAILURE");
    assert.equal(deposit.data().status, "failed");
    assert.equal(deposit.data().fundingStatus, "FAILED");
    assert.match(deposit.data().failureReason, /No account details were shown/i);
  }
);

test(
  "a newer successful top-up suppresses an older review from recovery",
  { skip: !emulatorAvailable, timeout: 20_000 },
  async (context) => {
    const projectId = process.env.GCLOUD_PROJECT ?? "demo-uniride-funding";
    const app = initializeApp(
      { projectId },
      `funding-recovery-priority-${process.pid}-${Date.now()}`
    );
    context.after(() => deleteApp(app));
    const firestore = getFirestore(app);
    const funding = createFundingStore({ firestore });
    const userId = "student_recovery_priority";
    const older = await funding.createOrLoadIntent({
      userId,
      role: "student",
      clientRequestId: "request_recovery_priority_old",
      amount: 1500,
      txRef: "DGF-recovery-priority-old",
      depositId: "deposit_recovery_priority_old",
      leaseOwner: "api_recovery_priority_old",
    });
    await funding.updateIntentState({
      intentId: older.intent.intentId,
      status: "REVIEW_REQUIRED",
      initiationState: "UNKNOWN",
      reviewReason: "Provider initiation outcome remained unknown.",
      reviewCode: "INITIATION_OUTCOME_UNKNOWN",
      reviewStage: "PRE_INSTRUCTIONS",
    });
    await firestore.collection("funding_intents").doc(older.intent.intentId).update({
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    const newer = await funding.createOrLoadIntent({
      userId,
      role: "student",
      clientRequestId: "request_recovery_priority_new",
      amount: 2000,
      txRef: "DGF-recovery-priority-new",
      depositId: "deposit_recovery_priority_new",
      leaseOwner: "api_recovery_priority_new",
    });
    await createWalletStore({ firestore }).creditVerifiedDeposit({
      txId: newer.intent.depositId, fundingIntentId: newer.intent.intentId,
      creditedPrincipalAmount: 2000, flutterwaveTransactionId: 993450,
    });
    await funding.updateIntentState({
      intentId: newer.intent.intentId,
      status: "CREDITED",
      providerStatus: "successful",
      creditedAmount: 2000,
      nextVerificationAt: null,
    });
    await firestore.collection("funding_intents").doc(newer.intent.intentId).update({
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    });

    const recovery = await funding.getRecoveryForUser({ userId });

    assert.equal(recovery.activeIntent, null);
    assert.equal(recovery.attentionIntent, null);
  }
);
