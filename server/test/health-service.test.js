const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildHealthSnapshot,
  buildProcessHealthSnapshot,
  createHealthHandler,
  createProcessHealthHandler,
  summarizeWalletWorkers,
} = require("../healthService");
const { invokeHandler } = require("../test-support/helpers");

function workerSnapshot(workers) {
  return {
    docs: workers.map(({ id, ...data }) => ({ id, data: () => data })),
  };
}

function firestoreReturning(snapshot) {
  return {
    collection(name) {
      assert.equal(name, "wallet_worker_runtime");
      return {
        orderBy(field, direction) {
          assert.equal(field, "heartbeatAt");
          assert.equal(direction, "desc");
          return { limit: () => ({ get: async () => snapshot }) };
        },
      };
    },
  };
}

test("summarizeWalletWorkers distinguishes fresh and stale instances", () => {
  const summary = summarizeWalletWorkers(
    workerSnapshot([
      { id: "fresh", status: "running", heartbeatAt: new Date(9_500) },
      { id: "stale", status: "running", heartbeatAt: new Date(1_000) },
      { id: "stopped", status: "stopped", heartbeatAt: new Date(9_900) },
    ]),
    10_000,
    1_000
  );
  assert.equal(summary.healthyCount, 1);
  assert.equal(summary.staleCount, 2);
  assert.equal(summary.instances[0].workerId, "fresh");
});

test("deep health reports Firestore, worker, withdrawal, and API-write state", async () => {
  const snapshot = await buildHealthSnapshot({
    firestore: firestoreReturning(
      workerSnapshot([{ id: "worker", status: "running", heartbeatAt: new Date(9_500) }])
    ),
    wallets: {
      async getWithdrawalDispatcherReadiness() {
        return { ready: true, reason: "fresh" };
      },
    },
    apiObservability: {
      getSnapshot: () => ({ writes: { total: 3 } }),
      buildApiWritesCheck: () => "ok",
    },
    now: () => 10_000,
    workerHeartbeatStaleMs: 1_000,
  });
  assert.equal(snapshot.ok, true);
  assert.deepEqual(snapshot.checks, {
    database: "ok",
    walletWorker: "ok",
    withdrawalDispatcher: "ok",
    apiWrites: "ok",
    permanentFunding: "disabled",
  });
  assert.deepEqual(snapshot.apiHealth, { writes: { total: 3 } });
});

test("deep health degrades when no fresh wallet worker exists", async () => {
  const snapshot = await buildHealthSnapshot({
    firestore: firestoreReturning(workerSnapshot([])),
    wallets: { getWithdrawalDispatcherReadiness: async () => ({ ready: true }) },
    now: () => 10_000,
  });
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.checks.walletWorker, "critical");
});

test("enabled permanent funding requires OAuth and a healthy permanent-funding job", async () => {
  const baseOptions = {
    firestore: firestoreReturning(
      workerSnapshot([
        {
          id: "worker",
          status: "running",
          heartbeatAt: new Date(9_500),
          jobHealth_permanentFunding: { ok: true },
        },
      ])
    ),
    wallets: { getWithdrawalDispatcherReadiness: async () => ({ ready: true }) },
    now: () => 10_000,
    workerHeartbeatStaleMs: 1_000,
  };
  const missingOauth = await buildHealthSnapshot({
    ...baseOptions,
    permanentFunding: {
      requestedActivationEnabled: true,
      activationEnabled: true,
      identityClaimsReady: true,
      provisioningTimingReady: true,
      providerConfigured: true,
      oauthConfigured: false,
    },
  });
  assert.equal(missingOauth.ok, false);
  assert.equal(missingOauth.checks.permanentFunding, "critical");

  const ready = await buildHealthSnapshot({
    ...baseOptions,
    permanentFunding: {
      requestedActivationEnabled: true,
      activationEnabled: true,
      identityClaimsReady: true,
      provisioningTimingReady: true,
      providerConfigured: true,
      oauthConfigured: true,
    },
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.checks.permanentFunding, "ok");
  assert.equal(ready.permanentFunding.workerReady, true);
});

test("deep health keeps a worker degraded until the failing job recovers", async () => {
  const snapshot = await buildHealthSnapshot({
    firestore: firestoreReturning(
      workerSnapshot([
        {
          id: "worker",
          status: "running",
          heartbeatAt: new Date(9_500),
          jobHealth_payments: { ok: false, error: { code: "unavailable" } },
          jobHealth_deposits: { ok: true },
        },
      ])
    ),
    wallets: { getWithdrawalDispatcherReadiness: async () => ({ ready: true }) },
    now: () => 10_000,
    workerHeartbeatStaleMs: 1_000,
  });

  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.checks.walletWorker, "critical");
  assert.equal(snapshot.workers.instances[0].processFresh, true);
  assert.equal(snapshot.workers.instances[0].jobsHealthy, false);
  assert.equal(snapshot.workers.instances[0].jobHealth.payments.ok, false);
});

test("process health is cheap and independent of external services", async () => {
  const snapshot = buildProcessHealthSnapshot({
    releaseEnv: "staging",
    now: () => 12_345,
    uptimeSeconds: () => 67.8,
  });
  assert.equal(snapshot.storage, "firestore");
  assert.equal(snapshot.now, 12_345);
  assert.equal(snapshot.uptimeSeconds, 67);
  assert.deepEqual(snapshot.checks, { process: "ok" });

  const response = await invokeHandler(createProcessHealthHandler({ releaseEnv: "staging" }));
  assert.equal(response.statusCode, 200);
});

test("deep health returns 503 without exposing internal error details", async () => {
  const handler = createHealthHandler({
    firestore: firestoreReturning({
      get docs() {
        throw new Error("database secret detail");
      },
    }),
    wallets: {},
    logger: { error() {} },
  });
  const response = await invokeHandler(handler);
  assert.equal(response.statusCode, 503);
  assert.equal(response.body?.status, "error");
  assert.doesNotMatch(JSON.stringify(response.body), /secret detail/);
});
