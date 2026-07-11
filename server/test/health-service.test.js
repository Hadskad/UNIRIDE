const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildProcessHealthSnapshot,
  buildHealthSnapshot,
  createHealthHandler,
  createProcessHealthHandler,
  summarizeWorkers,
} = require("../healthService");
const { invokeHandler } = require("../test-support/helpers");

test("summarizeWorkers marks only active stale workers as warnings", () => {
  const summary = summarizeWorkers(
    [
      { workerId: "worker_a", status: "running", lastHeartbeatAt: 9_500 },
      { workerId: "worker_b", status: "disabled", lastHeartbeatAt: 7_000 },
      { workerId: "worker_c", status: "stopped", lastHeartbeatAt: 1_000 },
    ],
    10_000,
    1_000
  );

  assert.equal(summary.activeCount, 2);
  assert.equal(summary.staleCount, 1);
  assert.equal(summary.mostRecentHeartbeatAt, 9_500);
});

test("buildHealthSnapshot reports deep worker health metrics on /health/deep", async () => {
  const snapshot = await buildHealthSnapshot({
    mode: "sqlite",
    hybridFlags: {
      outboxWriteEnabled: true,
      legacySideEffectsEnabled: false,
    },
    now: () => 10_000,
    workerHeartbeatStaleMs: 500,
    apiObservability: {
      getSnapshot() {
        return {
          recentWindowMs: 900_000,
          writes: {
            routes: {
              "POST /ride-requests": {
                successCount: 3,
                businessRejectCount: 1,
                retryableConflictCount: 0,
                serverErrorCount: 1,
                lastErrorAt: 9_980,
                lastErrorReason: "ride_create_failed",
                latencyMs: {
                  avg: 42,
                  p95Approx: 60,
                  max: 75,
                },
              },
            },
            rpc: {
              create_ride_request: {
                successCount: 3,
                errorCount: 1,
                lastErrorAt: 9_970,
                lastErrorCode: "42883",
                latencyMs: {
                  avg: 18,
                  p95Approx: 24,
                  max: 30,
                },
              },
            },
          },
        };
      },
      buildApiWritesCheck() {
        return "warning";
      },
    },
    stores: {
      runtime: {
        async ping() {
          return { ok: true, dbTimestamp: 9_999 };
        },
        async getOutboxMetrics() {
          return {
            pendingCount: 2,
            failedCount: 1,
            processingCount: 0,
            readyCount: 125,
            oldestReadyAgeMs: 150_000,
            oldestUnprocessedAgeMs: 900,
          };
        },
        async getWorkerHealthMetrics() {
          return {
            outbox: {
              pendingCount: 2,
              failedCount: 1,
              processingCount: 0,
              readyCount: 125,
              oldestReadyAgeMs: 150_000,
              oldestUnprocessedAgeMs: 900,
              backlogCount: 3,
            },
            claims: {
              recentWindowMs: 300_000,
              recentLostClaimCount: 1,
              lastLostClaimAt: 9_950,
              lostClaimByEventType: {
                "ride.accepted": 1,
              },
            },
            reconcile: {
              lastRunAt: 8_000,
              lastRunDurationMs: 120,
              lastLagMs: 2_000,
              lastDueCount: 2,
              lastEnqueuedCount: 1,
            },
            handlers: {
              totals: {
                processedCount: 8,
                failedCount: 2,
                retriedCount: 11,
                lostClaimCount: 1,
              },
              byEventType: {
                "ride.requested": {
                  processedCount: 8,
                  failedCount: 2,
                  retriedCount: 11,
                  lostClaimCount: 0,
                  lastFailureAt: 9_900,
                  lastFailureMessage: "dispatch failed",
                  updatedAt: 9_900,
                },
              },
            },
          };
        },
        async listWorkerStatuses() {
          return [{ workerId: "worker_a", status: "running", lastHeartbeatAt: 9_000 }];
        },
      },
    },
  });

  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.status, "ok");
  assert.equal(snapshot.storage, "sqlite");
  assert.equal(snapshot.checks.database, "ok");
  assert.equal(snapshot.checks.workers, "warning");
  assert.equal(snapshot.checks.outbox, "warning");
  assert.equal(snapshot.checks.claims, "warning");
  assert.equal(snapshot.checks.reconcile, "ok");
  assert.equal(snapshot.checks.handlers, "critical");
  assert.equal(snapshot.checks.apiWrites, "warning");
  assert.equal(snapshot.flags.outboxWriteEnabled, true);
  assert.equal(snapshot.flags.legacySideEffectsEnabled, false);
  assert.equal(snapshot.outbox.backlogCount, 3);
  assert.equal(snapshot.workerHealth.claims.recentLostClaimCount, 1);
  assert.equal(snapshot.workerHealth.reconcile.lastRunDurationMs, 120);
  assert.equal(snapshot.workerHealth.handlers.byEventType["ride.requested"].retriedCount, 11);
  assert.equal(snapshot.apiHealth.writes.routes["POST /ride-requests"].serverErrorCount, 1);
  assert.equal(snapshot.apiHealth.writes.rpc.create_ride_request.errorCount, 1);
  assert.equal(snapshot.workers.activeCount, 1);
  assert.equal(snapshot.workers.staleCount, 1);
});

test("buildHealthSnapshot falls back cleanly when worker health metrics are unavailable", async () => {
  const snapshot = await buildHealthSnapshot({
    mode: "sqlite",
    hybridFlags: {},
    now: () => 10_000,
    stores: {
      runtime: {
        async ping() {
          return { ok: true };
        },
        async getOutboxMetrics() {
          return {
            pendingCount: 1,
            failedCount: 2,
            processingCount: 3,
            readyCount: 1,
            oldestReadyAgeMs: 100,
            oldestUnprocessedAgeMs: 200,
          };
        },
        async listWorkerStatuses() {
          return [];
        },
      },
    },
  });

  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.outbox.backlogCount, 6);
  assert.equal(snapshot.workerHealth.claims.recentLostClaimCount, 0);
  assert.equal(snapshot.workerHealth.reconcile.lastRunAt, null);
  assert.deepEqual(snapshot.workerHealth.handlers.byEventType, {});
});

test("process health snapshot is cheap and does not require runtime stores", async () => {
  const snapshot = buildProcessHealthSnapshot({
    mode: "supabase",
    releaseEnv: "staging",
    now: () => 12_345,
    uptimeSeconds: () => 67.8,
  });

  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.status, "ok");
  assert.equal(snapshot.storage, "supabase");
  assert.equal(snapshot.releaseEnv, "staging");
  assert.equal(snapshot.now, 12_345);
  assert.equal(snapshot.uptimeSeconds, 67);
  assert.equal(snapshot.checks.process, "ok");
});

test("createProcessHealthHandler returns 200 without database checks", async () => {
  const handler = createProcessHealthHandler({
    mode: "supabase",
    releaseEnv: "staging",
    now: () => 12_345,
    uptimeSeconds: () => 67.8,
  });

  const response = await invokeHandler(handler);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body?.ok, true);
  assert.equal(response.body?.checks?.process, "ok");
  assert.equal(response.body?.checks?.database, undefined);
  assert.equal(response.body?.outbox, undefined);
  assert.equal(response.body?.workers, undefined);
});

test("createHealthHandler returns 503 when health snapshot creation fails", async () => {
  const handler = createHealthHandler({
    mode: "sqlite",
    hybridFlags: {},
    stores: {
      runtime: {
        async ping() {
          throw new Error("db unavailable");
        },
      },
    },
  });

  const response = await invokeHandler(handler);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body?.ok, false);
  assert.equal(response.body?.status, "error");
  assert.equal(response.body?.error, "Failed to build health snapshot.");
  assert.match(response.body?.detail ?? "", /db unavailable/);
});
