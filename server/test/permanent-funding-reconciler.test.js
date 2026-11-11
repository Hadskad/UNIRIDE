const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createPermanentFundingAccountReconciler,
} = require("../services/permanentFundingAccountReconciler");

test("charge scanning durably queues missed webhooks without overrunning its lease", async () => {
  const recorded = [];
  const advanced = [];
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
    recordWebhookEvent: async (event) => recorded.push(event),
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
    logger: { warn() {} },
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
});
