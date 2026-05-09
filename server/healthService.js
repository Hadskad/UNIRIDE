const DEFAULT_WORKER_HEARTBEAT_STALE_MS = 120_000;
const { formatError, toErrorLogFields } = require("./errorUtils");

function buildProcessHealthSnapshot({
  mode,
  releaseEnv = process.env.RELEASE_ENV,
  now = () => Date.now(),
  uptimeSeconds = () => process.uptime(),
} = {}) {
  return {
    ok: true,
    status: "ok",
    storage: mode,
    releaseEnv: (releaseEnv ?? "unknown").toString().trim() || "unknown",
    now: now(),
    uptimeSeconds: Math.trunc(Number(uptimeSeconds()) || 0),
    checks: {
      process: "ok",
    },
  };
}

function summarizeWorkers(statuses, nowMs, staleAfterMs) {
  const safeStatuses = Array.isArray(statuses) ? statuses : [];
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const safeStaleAfterMs =
    Number.isFinite(staleAfterMs) && staleAfterMs > 0
      ? Math.trunc(staleAfterMs)
      : DEFAULT_WORKER_HEARTBEAT_STALE_MS;

  let activeCount = 0;
  let staleCount = 0;
  let mostRecentHeartbeatAt = null;

  for (const status of safeStatuses) {
    if (!status) continue;

    const normalizedStatus = (status.status ?? "").toString().trim().toLowerCase();
    const heartbeatAt = Number(status.lastHeartbeatAt ?? null);
    const active =
      normalizedStatus === "starting" ||
      normalizedStatus === "running" ||
      normalizedStatus === "disabled" ||
      normalizedStatus === "stopping";

    if (active) {
      activeCount += 1;
      if (Number.isFinite(heartbeatAt)) {
        if (mostRecentHeartbeatAt == null || heartbeatAt > mostRecentHeartbeatAt) {
          mostRecentHeartbeatAt = heartbeatAt;
        }
        if (heartbeatAt < safeNow - safeStaleAfterMs) {
          staleCount += 1;
        }
      } else {
        staleCount += 1;
      }
    }
  }

  return {
    activeCount,
    staleCount,
    mostRecentHeartbeatAt,
    statuses: safeStatuses,
  };
}

async function buildHealthSnapshot({
  stores,
  mode,
  hybridFlags,
  now = () => Date.now(),
  workerHeartbeatStaleMs = DEFAULT_WORKER_HEARTBEAT_STALE_MS,
}) {
  const currentNow = now();
  const dbCheck = await stores.runtime.ping();
  const outbox = await stores.runtime.getOutboxMetrics({ now: currentNow });
  const workerStatuses = await stores.runtime.listWorkerStatuses({ limit: 10 });
  const workers = summarizeWorkers(workerStatuses, currentNow, workerHeartbeatStaleMs);

  return {
    ok: dbCheck?.ok === true,
    status: dbCheck?.ok === true ? "ok" : "error",
    storage: mode,
    now: currentNow,
    checks: {
      database: dbCheck?.ok === true ? "ok" : "error",
      workers: workers.staleCount > 0 ? "warning" : "ok",
    },
    flags: hybridFlags,
    outbox,
    workers,
  };
}

function createProcessHealthHandler(options = {}) {
  return async (req, res) => {
    return res.status(200).json(buildProcessHealthSnapshot(options));
  };
}

function createHealthHandler(options) {
  return async (req, res) => {
    try {
      const snapshot = await buildHealthSnapshot(options);
      return res.status(snapshot.ok ? 200 : 503).json(snapshot);
    } catch (error) {
      options?.logger?.error?.({
        event: "health_snapshot_failed",
        ...toErrorLogFields(error),
      });
      return res.status(503).json({
        ok: false,
        status: "error",
        error: "Failed to build health snapshot.",
        detail: formatError(error),
      });
    }
  };
}

module.exports = {
  DEFAULT_WORKER_HEARTBEAT_STALE_MS,
  buildProcessHealthSnapshot,
  buildHealthSnapshot,
  createHealthHandler,
  createProcessHealthHandler,
  summarizeWorkers,
};
