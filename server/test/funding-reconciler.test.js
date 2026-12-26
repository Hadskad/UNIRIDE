const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ACTIVE_RECOVERY_WINDOW_MS,
  INITIATION_RECOVERY_WINDOW_MS,
  paymentReconciliationDelayMs,
  createFundingReconciler,
  nextBackoff,
} = require("../services/fundingReconciler");

function intent(overrides = {}) {
  return {
    intentId: "fund_123",
    userId: "student_1",
    depositId: "deposit_123",
    txRef: "DGF-test-123",
    status: "AWAITING_PAYMENT",
    createdAt: new Date("2026-10-29T00:00:00.000Z"),
    instructionsCreatedAt: new Date("2026-10-29T00:00:00.000Z"),
    expiresAt: new Date("2026-10-29T01:00:00.000Z"),
    ...overrides,
  };
}

function fundingStore({ intents = [], events = [] } = {}) {
  const updates = [];
  const completedEvents = [];
  const retriedEvents = [];
  return {
    updates,
    completedEvents,
    retriedEvents,
    async claimDueIntents() {
      return intents;
    },
    async claimDueWebhookEvents() {
      return events;
    },
    async updateIntentState(update) {
      updates.push(update);
    },
    async getIntentForUser({ intentId }) {
      return intents.find((value) => value.intentId === intentId) ?? null;
    },
    async findIntentByTxRef(txRef) {
      return intents.find((value) => value.txRef === txRef) ?? null;
    },
    async completeWebhookEvent({ eventId }) {
      completedEvents.push(eventId);
    },
    async retryWebhookEvent(input) {
      retriedEvents.push(input);
    },
  };
}

const provider = {
  async verifyTransactionById() {},
  async verifyTransactionByReference() {},
};

test("funding reconciliation marks successful verification credited", async () => {
  const pending = intent();
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({
      status: "successful",
      flutterwaveTransactionId: 123456,
      paidAmount: 1400,
      deposit: { fundingIntentId: pending.intentId, userId: pending.userId },
    }),
  });

  const summary = await reconcile({
    now: () => new Date("2026-10-29T00:10:00.000Z").getTime(),
  });

  assert.equal(summary.credited, 1);
  assert.deepEqual(funding.updates[0], {
    intentId: "fund_123",
    status: "CREDITED",
    providerStatus: "successful",
    providerTransactionId: 123456,
    creditedAmount: 1400,
    reviewReason: null,
    failureReason: null,
    nextVerificationAt: null,
  });
});

test("idempotent successful reverification preserves the provider transaction identity", async () => {
  const pending = intent();
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({
      status: "successful",
      alreadyCredited: true,
      deposit: {
        fundingIntentId: pending.intentId,
        userId: pending.userId,
        flutterwaveTransactionId: 987654,
        creditedAmount: 1500,
      },
    }),
  });

  await reconcile({ now: () => Date.parse("2026-10-29T00:10:00.000Z") });

  assert.equal(funding.updates[0].providerTransactionId, 987654);
  assert.equal(funding.updates[0].creditedAmount, 1500);
});

test("unresolved funding enters review after the 48-hour recovery window", async () => {
  const createdAt = new Date("2026-10-25T00:00:00.000Z");
  const pending = intent({ createdAt });
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({ status: "pending", deposit: {} }),
  });

  await reconcile({
    now: () => createdAt.getTime() + ACTIVE_RECOVERY_WINDOW_MS,
  });

  assert.equal(funding.updates[0].status, "REVIEW_REQUIRED");
  assert.equal(funding.updates[0].reviewCode, "PAYMENT_UNRESOLVED");
  assert.equal(funding.updates[0].reviewStage, "POST_INSTRUCTIONS");
  assert.equal(funding.updates[0].nextVerificationAt, null);
});

test("ambiguous initiation fails safely after one minute without opening review", async () => {
  const createdAt = new Date("2026-10-29T00:00:00.000Z");
  const pending = intent({
    status: "INITIATING",
    initiationState: "UNKNOWN",
    createdAt,
    expiresAt: null,
    instructionsCreatedAt: null,
  });
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({ status: "pending", deposit: {} }),
  });

  await reconcile({
    now: () => createdAt.getTime() + INITIATION_RECOVERY_WINDOW_MS,
  });

  assert.equal(funding.updates[0].status, "FAILED");
  assert.equal(funding.updates[0].initiationState, "RECOVERY_EXHAUSTED");
  assert.equal(
    funding.updates[0].failureCode,
    "INITIATION_RECOVERY_EXHAUSTED"
  );
  assert.match(funding.updates[0].failureReason, /initiation outcome/i);
  assert.equal(funding.updates[0].reviewCode, undefined);
  assert.equal(funding.updates[0].nextVerificationAt, null);
});

test("ambiguous initiation follows the bounded 5, 15, 30, 60 second schedule", async () => {
  const createdAt = new Date("2026-10-29T00:00:00.000Z");
  for (const [elapsedMs, expectedCheckpointMs] of [
    [1_000, 5_000],
    [5_000, 15_000],
    [16_000, 30_000],
    [31_000, 60_000],
  ]) {
    const pending = intent({
      status: "INITIATING",
      initiationState: "UNKNOWN",
      createdAt,
      expiresAt: null,
      instructionsCreatedAt: null,
    });
    const funding = fundingStore({ intents: [pending] });
    const reconcile = createFundingReconciler({
      funding,
      wallets: {},
      flutterwave: provider,
      workerId: "worker_1",
      confirmDeposit: async () => ({ status: "pending", deposit: {} }),
    });

    await reconcile({ now: () => createdAt.getTime() + elapsedMs });

    assert.equal(funding.updates[0].status, "INITIATING");
    assert.equal(funding.updates[0].initiationState, "UNKNOWN");
    assert.equal(
      funding.updates[0].nextVerificationAt.getTime(),
      createdAt.getTime() + expectedCheckpointMs
    );
  }
});

test("provider errors cannot extend ambiguous initiation beyond the recovery window", async () => {
  const createdAt = new Date("2026-10-29T00:00:00.000Z");
  const pending = intent({
    status: "INITIATING",
    initiationState: "UNKNOWN",
    createdAt,
    expiresAt: null,
    instructionsCreatedAt: null,
  });
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => {
      throw new Error("Provider temporarily unavailable");
    },
  });

  await reconcile({
    now: () => createdAt.getTime() + INITIATION_RECOVERY_WINDOW_MS,
  });

  assert.equal(funding.updates[0].status, "FAILED");
  assert.equal(funding.updates[0].failureCode, "INITIATION_RECOVERY_EXHAUSTED");
});

test("webhook inbox entries are acknowledged only after processing", async () => {
  const pending = intent();
  const funding = fundingStore({
    intents: [pending],
    events: [
      {
        eventId: "event_1",
        txRef: pending.txRef,
        providerTransactionId: "123456",
      },
    ],
  });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({
      status: "successful",
      paidAmount: 1500,
      flutterwaveTransactionId: 123456,
      deposit: {
        fundingIntentId: pending.intentId,
        userId: pending.userId,
        txRef: pending.txRef,
      },
    }),
  });

  await reconcile({ now: () => Date.parse("2026-10-29T00:10:00.000Z") });

  assert.deepEqual(funding.completedEvents, ["event_1"]);
  assert.deepEqual(funding.retriedEvents, []);
});

test("a signed late-payment webhook recovers a safely failed initiation", async () => {
  const failed = intent({
    status: "FAILED",
    initiationState: "RECOVERY_EXHAUSTED",
    instructionsCreatedAt: null,
    expiresAt: null,
  });
  const funding = fundingStore({
    intents: [failed],
    events: [
      {
        eventId: "event_late_payment",
        txRef: failed.txRef,
        providerTransactionId: "223344",
      },
    ],
  });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({
      status: "successful",
      paidAmount: 1500,
      flutterwaveTransactionId: 223344,
      deposit: {
        fundingIntentId: failed.intentId,
        userId: failed.userId,
        txRef: failed.txRef,
      },
    }),
  });

  await reconcile({ now: () => Date.parse("2026-10-29T00:10:00.000Z") });

  assert.equal(funding.updates[0].status, "CREDITED");
  assert.equal(funding.updates[0].providerTransactionId, 223344);
  assert.deepEqual(funding.completedEvents, ["event_late_payment"]);
});

test("webhook retry backoff is bounded", () => {
  assert.equal(nextBackoff(0), 30_000);
  assert.equal(nextBackoff(100), 30 * 60_000);
});

test("payment reconciliation is frequent early and progressively backs off", () => {
  const instructionsCreatedAt = new Date("2026-10-29T00:00:00.000Z");
  const pending = intent({ instructionsCreatedAt });
  const at = (elapsedMs) =>
    paymentReconciliationDelayMs(pending, instructionsCreatedAt.getTime() + elapsedMs);

  assert.equal(at(30_000), 15_000);
  assert.equal(at(2 * 60_000), 60_000);
  assert.equal(at(10 * 60_000), 5 * 60_000);
  assert.equal(at(60 * 60_000), 15 * 60_000);
  assert.equal(at(6 * 60 * 60_000), 60 * 60_000);
});

test("pending provider results use the tier matching instruction age", async () => {
  const instructionsCreatedAt = new Date("2026-10-29T00:00:00.000Z");
  const pending = intent({ instructionsCreatedAt });
  const funding = fundingStore({ intents: [pending] });
  const reconcile = createFundingReconciler({
    funding,
    wallets: {},
    flutterwave: provider,
    workerId: "worker_1",
    confirmDeposit: async () => ({ status: "pending", deposit: {} }),
  });
  const currentNow = instructionsCreatedAt.getTime() + 30_000;

  await reconcile({ now: () => currentNow });

  assert.equal(
    funding.updates[0].nextVerificationAt.getTime(),
    currentNow + 15_000
  );
});
