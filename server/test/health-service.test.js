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

test("buildHealthSnapshot reports db readiness, outbox metrics, flags, and stale worker warnings", async () => {
  const snapshot = await buildHealthSnapshot({
    mode: "sqlite",
    hybridFlags: {
      outboxWriteEnabled: true,
      legacySideEffectsEnabled: false,
    },
    now: () => 10_000,
    workerHeartbeatStaleMs: 500,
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
            readyCount: 2,
            oldestReadyAgeMs: 700,
            oldestUnprocessedAgeMs: 900,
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
  assert.equal(snapshot.flags.outboxWriteEnabled, true);
  assert.equal(snapshot.flags.legacySideEffectsEnabled, false);
  assert.equal(snapshot.outbox.pendingCount, 2);
  assert.equal(snapshot.workers.activeCount, 1);
  assert.equal(snapshot.workers.staleCount, 1);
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
