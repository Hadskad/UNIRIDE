const { FieldValue } = require("firebase-admin/firestore");

const WALLET_WORKER_RUNTIME_COLLECTION = "wallet_worker_runtime";

function safeString(value, maxLength = 300) {
  if (value == null) return null;
  const normalized = `${value}`.trim();
  return normalized.length === 0 ? null : normalized.slice(0, maxLength);
}

function safeError(error) {
  return {
    code: safeString(error?.code, 100),
    message: safeString(error?.message ?? error, 300),
  };
}

function jobHealthField(jobName) {
  const normalized = `${jobName ?? ""}`
    .trim()
    .replace(/[^A-Za-z0-9_]/g, "_")
    .slice(0, 50);
  if (normalized.length === 0) throw new Error("jobName is required.");
  return `jobHealth_${normalized}`;
}

function safeSummary(value, depth = 0) {
  if (depth > 3 || value == null) return value == null ? null : `${value}`.slice(0, 100);
  if (typeof value === "string") return value.slice(0, 100);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => safeSummary(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 30)
        .map(([key, item]) => [key.slice(0, 100), safeSummary(item, depth + 1)])
    );
  }
  return `${value}`.slice(0, 100);
}

function createWalletWorkerRuntimeReporter({
  firestore,
  workerId,
  releaseEnv = "unknown",
  ttlMs = 24 * 60 * 60_000,
  now = Date.now,
} = {}) {
  if (!firestore) throw new Error("firestore is required.");
  if (typeof workerId !== "string" || workerId.trim().length === 0) {
    throw new Error("workerId is required.");
  }
  const ref = firestore.collection(WALLET_WORKER_RUNTIME_COLLECTION).doc(workerId.trim());

  async function write(update) {
    const nowMs = now();
    await ref.set(
      {
        workerId: workerId.trim(),
        releaseEnv: safeString(releaseEnv, 50) ?? "unknown",
        heartbeatAt: new Date(nowMs),
        expireAt: new Date(nowMs + ttlMs),
        updatedAt: FieldValue.serverTimestamp(),
        ...update,
      },
      { merge: true }
    );
  }

  return {
    markStarting: () => write({ status: "starting", startedAt: FieldValue.serverTimestamp() }),
    markRunning: () => write({ status: "running", lastError: null }),
    markHeartbeat: () => write({}),
    markJobSuccess: (jobName, summary) => {
      const completedAt = new Date(now());
      const jobResult = {
        ok: true,
        completedAt,
        summary: safeSummary(summary),
        error: null,
      };
      return write({
        status: "running",
        lastReconciliation: {
          job: jobName,
          ...jobResult,
        },
        [jobHealthField(jobName)]: jobResult,
        lastError: null,
      });
    },
    markJobFailure: (jobName, error) => {
      const completedAt = new Date(now());
      const jobError = safeError(error);
      const jobResult = {
        ok: false,
        completedAt,
        error: jobError,
      };
      return write({
        status: "degraded",
        lastReconciliation: {
          job: jobName,
          ...jobResult,
        },
        [jobHealthField(jobName)]: jobResult,
        lastError: { job: jobName, ...jobError, at: completedAt },
      });
    },
    markStopRequested: () => write({ status: "stopping" }),
    markStopped: () => write({ status: "stopped", stoppedAt: FieldValue.serverTimestamp() }),
  };
}

module.exports = {
  WALLET_WORKER_RUNTIME_COLLECTION,
  createWalletWorkerRuntimeReporter,
  jobHealthField,
  safeError,
  safeSummary,
};
