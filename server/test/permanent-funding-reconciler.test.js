const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createPermanentFundingAccountReconciler,
} = require("../services/permanentFundingAccountReconciler");

test("charge scanning durably queues missed webhooks without overrunning its lease", async () => {
  const recorded = [];
  const advanced = [];
  const logs = [];
  let processCalls = 0;
  const store = {
    claimDueProvisioning: async () => [],
    claimDueWebhookEvents: async () => [],
    claimChargeScan: async () => ({
      fromMs: Date.parse("2026-11-09T10:00:00.000Z"),
      toMs: Date.parse("2026-11-09T10:05:00.000Z"),
      page: 1,
      leaseToken: "scan-lease",
    }),
    hasDeposit: async () => false,
    recordWebhookEvent: async (event) => {
      recorded.push(event);
      return { eventId: "pfa_scan_event" };
    },
    advanceChargeScan: async (update) => advanced.push(update),
  };
  const service = {
    reserveCapacity: async () => {},
    processChargeId: async () => {
      processCalls += 1;
    },
  };
  const flutterwave = {
    listV4Charges: async () => ({
      data: [
        {
          id: "chg_scan_recovery",
          customer_id: "cus_scan_recovery",
          reference: "PFA-scan-recovery",
        },
      ],
      pageInfo: { total_pages: 1 },
    }),
  };
  const reconcile = createPermanentFundingAccountReconciler({
    store,
    service,
    flutterwave,
    workerId: "worker-1",
    logger: {
      info(entry) { logs.push(entry); },
      warn() {},
    },
    now: () => Date.parse("2026-11-09T10:06:00.000Z"),
    config: {
      provisioningBatchSize: 25,
      webhookBatchSize: 25,
      workerConcurrency: 4,
      leaseMs: 60_000,
      reconciliationLagMs: 300_000,
      reconciliationOverlapMs: 900_000,
      reconciliationLookbackMs: 7_200_000,
      reconciliationMaxPages: 5,
    },
  });

  const summary = await reconcile();

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].source, "charge_scan");
  assert.deepEqual(recorded[0].body, {
    type: "charge.completed",
    data: {
      id: "chg_scan_recovery",
      customer_id: "cus_scan_recovery",
      reference: "PFA-scan-recovery",
    },
  });
  assert.equal(summary.chargesQueued, 1);
  assert.equal(processCalls, 0);
  assert.equal(advanced.length, 1);
  assert.equal(advanced[0].completedToMs, Date.parse("2026-11-09T10:05:00.000Z"));
  assert.deepEqual(
    logs.find((entry) => entry.event === "permanent_funding_charge_scan_recovery_queued"),
    {
      event: "permanent_funding_charge_scan_recovery_queued",
      eventId: "pfa_scan_event",
      providerChargeId: "chg_scan_recovery",
      discoverySource: "charge_scan",
      providerChargeAgeMs: null,
      scanPage: 1,
    }
  );
});

test("successful processing logs whether discovery came from webhook delivery", async () => {
  const logs = [];
  const processed = [];
  const store = {
    claimDueProvisioning: async () => [],
    claimDueWebhookEvents: async () => [{
      id: "pfa_webhook_event",
      eventId: "pfa_webhook_event",
      chargeId: "chg_webhook_delivery",
      source: "webhook",
      attemptCount: 0,
      leaseToken: "webhook-lease",
      receivedAt: { toMillis: () => 9_000 },
    }],
    markWebhookProcessed: async (input) => processed.push(input),
    claimChargeScan: async () => null,
  };
  const service = {
    processChargeId: async () => ({
      status: "successful",
      creditedAmount: 1500,
    }),
  };
  let currentTimeMs = 10_000;
  const reconcile = createPermanentFundingAccountReconciler({
    store,
    service,
    flutterwave: { listV4Charges: async () => ({ data: [] }) },
    workerId: "worker-1",
    logger: {
      info(entry) { logs.push(entry); },
      warn(entry) { logs.push(entry); },
    },
    now: () => currentTimeMs++,
    config: {
      provisioningBatchSize: 25,
      webhookBatchSize: 25,
      workerConcurrency: 4,
      leaseMs: 60_000,
      reconciliationLagMs: 300_000,
      reconciliationOverlapMs: 900_000,
      reconciliationLookbackMs: 7_200_000,
      reconciliationMaxPages: 5,
    },
  });

  await reconcile();

  assert.equal(processed.length, 1);
  assert.deepEqual(
    logs.find((entry) => entry.event === "permanent_funding_deposit_processing_started"),
    {
      event: "permanent_funding_deposit_processing_started",
      eventId: "pfa_webhook_event",
      providerChargeId: "chg_webhook_delivery",
      discoverySource: "webhook_delivery",
      attemptCount: 0,
      queueLatencyMs: 1000,
    }
  );
  assert.deepEqual(
    logs.find((entry) => entry.event === "permanent_funding_deposit_processing_completed"),
    {
      event: "permanent_funding_deposit_processing_completed",
      eventId: "pfa_webhook_event",
      providerChargeId: "chg_webhook_delivery",
      discoverySource: "webhook_delivery",
      outcome: "successful",
      alreadyProcessed: false,
      creditedAmountPresent: true,
      queueLatencyMs: 1000,
      processingDurationMs: 1,
    }
  );
});
