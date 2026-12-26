const { apiObservability: defaultApiObservability } = require("./services/apiObservability");
const { toErrorLogFields } = require("./errorUtils");

const DEFAULT_WORKER_HEARTBEAT_STALE_MS = 90_000;

function toMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildProcessHealthSnapshot({
  releaseEnv = process.env.RELEASE_ENV,
  now = Date.now,
  uptimeSeconds = process.uptime,
} = {}) {
  return {
    ok: true,
    status: "ok",
    service: "wallet-api",
    storage: "firestore",
    releaseEnv: `${releaseEnv ?? "unknown"}`,
    now: now(),
    uptimeSeconds: Math.floor(uptimeSeconds()),
    checks: { process: "ok" },
  };
}

function summarizeWalletWorkers(snapshot, nowMs, staleAfterMs) {
  const instances = snapshot.docs.map((doc) => {
    const data = doc.data() ?? {};
    const heartbeatAtMs = toMillis(data.heartbeatAt);
    const heartbeatAgeMs = heartbeatAtMs == null ? null : Math.max(0, nowMs - heartbeatAtMs);
    const jobHealth = Object.fromEntries(
      Object.entries(data)
        .filter(([key]) => key.startsWith("jobHealth_"))
        .map(([key, value]) => [key.slice("jobHealth_".length), value])
    );
    const jobsHealthy = Object.values(jobHealth).every((job) => job?.ok === true);
    const processFresh =
      ["running", "degraded"].includes(data.status) &&
      heartbeatAgeMs != null &&
      heartbeatAgeMs <= staleAfterMs;
    const fresh = processFresh && jobsHealthy;
    return {
      workerId: doc.id,
      status: data.status ?? "unknown",
      releaseEnv: data.releaseEnv ?? null,
      heartbeatAgeMs,
      processFresh,
      jobsHealthy,
      fresh,
      jobHealth,
      lastReconciliation: data.lastReconciliation ?? null,
      lastError: data.lastError ?? null,
    };
  });
  return {
    healthyCount: instances.filter((item) => item.fresh).length,
    staleCount: instances.filter((item) => !item.fresh).length,
    instances,
  };
}

async function buildHealthSnapshot({
  firestore,
  wallets,
  apiObservability = defaultApiObservability,
  now = Date.now,
  workerHeartbeatStaleMs = DEFAULT_WORKER_HEARTBEAT_STALE_MS,
  withdrawalsEnabled = true,
  permanentFunding = null,
} = {}) {
  if (!firestore) throw new Error("firestore is required.");
  const nowMs = now();

  const workerSnapshot = await firestore
    .collection("wallet_worker_runtime")
    .orderBy("heartbeatAt", "desc")
    .limit(10)
    .get();
  const workers = summarizeWalletWorkers(workerSnapshot, nowMs, workerHeartbeatStaleMs);
  const withdrawal = withdrawalsEnabled
    ? await wallets.getWithdrawalDispatcherReadiness({ nowMs, maxAgeMs: workerHeartbeatStaleMs })
    : { ready: true, reason: "disabled" };
  const apiHealth =
    typeof apiObservability?.getSnapshot === "function"
      ? apiObservability.getSnapshot(nowMs)
      : null;
  const apiWritesCheck =
    typeof apiObservability?.buildApiWritesCheck === "function"
      ? apiObservability.buildApiWritesCheck(apiHealth, nowMs)
      : "unknown";
  const workerReady = workers.healthyCount > 0;
  const permanentFundingWorkerReady = workers.instances.some(
    (instance) =>
      instance.processFresh && instance.jobHealth?.permanentFunding?.ok === true
  );
  const permanentFundingReady =
    permanentFunding?.requestedActivationEnabled !== true ||
    (permanentFunding.activationEnabled === true &&
      permanentFunding.identityClaimsReady === true &&
      permanentFunding.provisioningTimingReady === true &&
      permanentFunding.providerConfigured === true &&
      permanentFunding.oauthConfigured === true &&
      permanentFundingWorkerReady);
  const ok = workerReady && withdrawal.ready === true && permanentFundingReady;

  return {
    ok,
    status: ok ? "ok" : "degraded",
    storage: "firestore",
    service: "wallet-api",
    now: nowMs,
    checks: {
      database: "ok",
      walletWorker: workerReady ? "ok" : "critical",
      withdrawalDispatcher: withdrawal.ready === true ? "ok" : "critical",
      apiWrites: apiWritesCheck,
      permanentFunding:
        permanentFunding?.requestedActivationEnabled !== true
          ? "disabled"
          : permanentFundingReady
          ? "ok"
          : "critical",
    },
    apiHealth,
    workers,
    withdrawalDispatcher: withdrawal,
    permanentFunding: {
      requestedActivationEnabled:
        permanentFunding?.requestedActivationEnabled === true,
      activationEnabled: permanentFunding?.activationEnabled === true,
      identityClaimsReady: permanentFunding?.identityClaimsReady === true,
      limitsReady: permanentFunding?.limitsReady === true,
      provisioningTimingReady:
        permanentFunding?.provisioningTimingReady === true,
      providerConfigured: permanentFunding?.providerConfigured === true,
      oauthConfigured: permanentFunding?.oauthConfigured === true,
      workerReady: permanentFundingWorkerReady,
    },
  };
}

function createProcessHealthHandler(options = {}) {
  return (_req, res) => res.status(200).json(buildProcessHealthSnapshot(options));
}

function createHealthHandler(options = {}) {
  return async (_req, res) => {
    try {
      const snapshot = await buildHealthSnapshot(options);
      return res.status(snapshot.ok ? 200 : 503).json(snapshot);
    } catch (error) {
      options.logger?.error?.({ event: "health_snapshot_failed", ...toErrorLogFields(error) });
      return res.status(503).json({
        ok: false,
        status: "error",
        storage: "firestore",
        checks: { database: "error" },
        apiHealth:
          typeof options.apiObservability?.getSnapshot === "function"
            ? options.apiObservability.getSnapshot()
            : defaultApiObservability.getSnapshot(),
      });
    }
  };
}

module.exports = {
  DEFAULT_WORKER_HEARTBEAT_STALE_MS,
  buildHealthSnapshot,
  buildProcessHealthSnapshot,
  createHealthHandler,
  createProcessHealthHandler,
  summarizeWalletWorkers,
};
