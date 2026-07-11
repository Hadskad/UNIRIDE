const test = require("node:test");
const assert = require("node:assert/strict");

const { createWorkerRuntimeReporter } = require("../services/workerRuntimeReporter");
const { createTempSqliteStores } = require("../test-support/helpers");

test("worker runtime reporter persists lifecycle, retries, lost claims, and reconcile metrics", async () => {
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
    await reporter.markReconciled({
      result: {
        scheduledDispatch: { claimedCount: 2, enqueuedCount: 1 },
        search: { dueCount: 3 },
      },
      startedAt: 1_250,
      finishedAt: 1_300,
      elapsedMs: 50,
    });
    currentNow = 1_400;
    await reporter.markProcessed({ id: "evt_runtime", eventType: "ride.requested" });
    currentNow = 1_500;
    await reporter.markRetried(
      { id: "evt_retry", eventType: "ride.requested" },
      new Error("dispatch failed")
    );
    currentNow = 1_600;
    await reporter.markLostClaim({ id: "evt_lost", eventType: "ride.accepted" });
    currentNow = 1_700;
    await reporter.markError(new Error("forced runtime error"));
    currentNow = 1_800;
    await reporter.markStopRequested();
    currentNow = 1_900;
    await reporter.markStopped();

    const [status] = await ctx.stores.runtime.listWorkerStatuses({ limit: 1 });
    assert.equal(status.workerId, "worker_runtime_test");
    assert.equal(status.releaseEnv, "staging");
    assert.equal(status.processingEnabled, true);
    assert.equal(status.status, "stopped");
    assert.equal(status.startedAt, 1_000);
    assert.equal(status.lastClaimAt, 1_200);
    assert.equal(status.lastClaimedCount, 3);
    assert.equal(status.lastReconcileAt, 1_300);
    assert.equal(status.lastReconcileDueCount, 5);
    assert.equal(status.lastReconcileEnqueuedCount, 1);
    assert.equal(status.lastProcessedEventAt, 1_400);
    assert.equal(status.lastProcessedEventId, "evt_runtime");
    assert.equal(status.lastProcessedEventType, "ride.requested");
    assert.equal(status.lastErrorAt, 1_700);
    assert.match(status.lastError ?? "", /forced runtime error/);
    assert.equal(status.stopRequestedAt, 1_800);
    assert.equal(status.stoppedAt, 1_900);

    const metrics = await ctx.stores.runtime.getWorkerHealthMetrics({
      now: currentNow,
      claimConflictWindowMs: 10_000,
    });
    assert.equal(metrics.outbox.backlogCount, 0);
    assert.equal(metrics.claims.recentWindowMs, 10_000);
    assert.equal(metrics.claims.recentLostClaimCount, 1);
    assert.equal(metrics.claims.lastLostClaimAt, 1_600);
    assert.equal(metrics.claims.lostClaimByEventType["ride.accepted"], 1);
    assert.equal(metrics.reconcile.lastRunAt, 1_300);
    assert.equal(metrics.reconcile.lastRunDurationMs, 50);
    assert.equal(metrics.reconcile.lastLagMs, 600);
    assert.equal(metrics.reconcile.lastDueCount, 5);
    assert.equal(metrics.reconcile.lastEnqueuedCount, 1);
    assert.equal(metrics.handlers.totals.processedCount, 1);
    assert.equal(metrics.handlers.totals.failedCount, 1);
    assert.equal(metrics.handlers.totals.retriedCount, 1);
    assert.equal(metrics.handlers.totals.lostClaimCount, 1);
    assert.equal(metrics.handlers.byEventType["ride.requested"].processedCount, 1);
    assert.equal(metrics.handlers.byEventType["ride.requested"].failedCount, 1);
    assert.equal(metrics.handlers.byEventType["ride.requested"].retriedCount, 1);
    assert.match(
      metrics.handlers.byEventType["ride.requested"].lastFailureMessage ?? "",
      /dispatch failed/
    );
    assert.equal(metrics.handlers.byEventType["ride.accepted"].lostClaimCount, 1);
  } finally {
    ctx.cleanup();
  }
});

test("worker runtime reporter rate-limits normal status updates", async () => {
  const writes = [];
  let currentNow = 1_000;
  const reporter = createWorkerRuntimeReporter({
    stores: {
      runtime: {
        async upsertWorkerStatus(status) {
          writes.push({ ...status });
        },
      },
    },
    workerId: "worker_runtime_rate_limited",
    releaseEnv: "staging",
    processingEnabled: true,
    statusPersistIntervalMs: 60_000,
    now: () => currentNow,
  });

  await reporter.markStarting();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, "starting");

  currentNow = 1_100;
  await reporter.markRunning();
  currentNow = 1_200;
  await reporter.markBatchClaimed({ count: 3 });
  currentNow = 1_300;
  await reporter.markReconciled({ dueCount: 2, enqueuedCount: 1 });
  assert.equal(writes.length, 1);

  currentNow = 61_000;
  await reporter.markHeartbeat();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].status, "running");
  assert.equal(writes[1].lastClaimAt, 1_200);
  assert.equal(writes[1].lastClaimedCount, 3);
  assert.equal(writes[1].lastReconcileAt, 1_300);

  currentNow = 61_100;
  await reporter.markProcessed({ id: "evt_deferred", eventType: "ride.requested" });
  assert.equal(writes.length, 2);

  currentNow = 61_200;
  await reporter.markStopRequested();
  assert.equal(writes.length, 3);
  assert.equal(writes[2].status, "stopping");
  assert.equal(writes[2].lastProcessedEventId, "evt_deferred");
  assert.equal(writes[2].lastProcessedEventType, "ride.requested");
});

test("worker runtime reporter persists errors immediately", async () => {
  const writes = [];
  let currentNow = 1_000;
  const reporter = createWorkerRuntimeReporter({
    stores: {
      runtime: {
        async upsertWorkerStatus(status) {
          writes.push({ ...status });
        },
      },
    },
    workerId: "worker_runtime_error_immediate",
    releaseEnv: "staging",
    processingEnabled: true,
    statusPersistIntervalMs: 60_000,
    now: () => currentNow,
  });

  await reporter.markStarting();
  currentNow = 1_100;
  await reporter.markProcessed({ id: "evt_deferred", eventType: "ride.requested" });
  assert.equal(writes.length, 1);

  currentNow = 1_200;
  await reporter.markError(new Error("runtime failure"));
  assert.equal(writes.length, 2);
  assert.equal(writes[1].lastProcessedEventId, "evt_deferred");
  assert.equal(writes[1].lastErrorAt, 1_200);
  assert.match(writes[1].lastError ?? "", /runtime failure/);
});
