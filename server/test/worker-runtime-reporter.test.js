const test = require("node:test");
const assert = require("node:assert/strict");

const { createWorkerRuntimeReporter } = require("../services/workerRuntimeReporter");
const { createTempSqliteStores } = require("../test-support/helpers");

test("worker runtime reporter persists lifecycle and processing details to the runtime store", async () => {
  const ctx = createTempSqliteStores();
  let currentNow = 1_000;

  const reporter = createWorkerRuntimeReporter({
    stores: ctx.stores,
    workerId: "worker_runtime_test",
    releaseEnv: "staging",
    processingEnabled: true,
    now: () => currentNow,
  });

  try {
    await reporter.markStarting();
    currentNow = 1_100;
    await reporter.markRunning();
    currentNow = 1_200;
    await reporter.markBatchClaimed({ count: 3 });
    currentNow = 1_300;
    await reporter.markReconciled({ dueCount: 2, enqueuedCount: 1 });
    currentNow = 1_400;
    await reporter.markProcessed({ id: "evt_runtime", eventType: "ride.requested" });
    currentNow = 1_500;
    await reporter.markError(new Error("forced runtime error"));
    currentNow = 1_600;
    await reporter.markStopRequested();
    currentNow = 1_700;
    await reporter.markStopped();

    const [status] = await ctx.stores.runtime.listWorkerStatuses({ limit: 1 });
    assert.equal(status.workerId, "worker_runtime_test");
    assert.equal(status.releaseEnv, "staging");
    assert.equal(status.processingEnabled, true);
    assert.equal(status.status, "stopped");
    assert.equal(status.startedAt, 1_000);
    assert.equal(status.lastHeartbeatAt, 1_500);
    assert.equal(status.lastClaimAt, 1_200);
    assert.equal(status.lastClaimedCount, 3);
    assert.equal(status.lastReconcileAt, 1_300);
    assert.equal(status.lastReconcileDueCount, 2);
    assert.equal(status.lastReconcileEnqueuedCount, 1);
    assert.equal(status.lastProcessedEventAt, 1_400);
    assert.equal(status.lastProcessedEventId, "evt_runtime");
    assert.equal(status.lastProcessedEventType, "ride.requested");
    assert.equal(status.lastErrorAt, 1_500);
    assert.match(status.lastError ?? "", /forced runtime error/);
    assert.equal(status.stopRequestedAt, 1_600);
    assert.equal(status.stoppedAt, 1_700);
  } finally {
    ctx.cleanup();
  }
});
