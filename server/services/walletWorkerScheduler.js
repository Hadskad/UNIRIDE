const { toErrorLogFields } = require("../errorUtils");

function boundedBackoffMs(failureCount, baseMs = 5_000, maxMs = 60_000) {
  const exponent = Math.max(0, Math.min(8, Number(failureCount) - 1 || 0));
  return Math.min(maxMs, baseMs * 2 ** exponent);
}

function createWalletWorkerScheduler({
  jobs,
  reporter,
  logger,
  heartbeatIntervalMs = 30_000,
  errorBackoffMs = 5_000,
  maxErrorBackoffMs = 60_000,
} = {}) {
  const normalizedJobs = Array.isArray(jobs) ? jobs : [];
  if (normalizedJobs.length === 0) throw new Error("At least one wallet worker job is required.");
  let stopping = false;
  const pendingWaits = new Set();

  function wait(durationMs) {
    if (stopping) return Promise.resolve();
    return new Promise((resolve) => {
      const pending = {
        timer: setTimeout(() => {
          pendingWaits.delete(pending);
          resolve();
        }, Math.max(1, durationMs)),
        resolve,
      };
      pendingWaits.add(pending);
    });
  }

  function requestStop() {
    if (stopping) return;
    stopping = true;
    for (const pending of pendingWaits) {
      clearTimeout(pending.timer);
      pending.resolve();
    }
    pendingWaits.clear();
  }

  async function runJobLoop(job) {
    if (!job?.name || typeof job.run !== "function") {
      throw new Error("Every wallet worker job needs a name and run function.");
    }
    const intervalMs = Math.max(1_000, Number(job.intervalMs) || 30_000);
    let failures = 0;
    while (!stopping) {
      try {
        const summary = await job.run({ logger });
        failures = 0;
        await reporter?.markJobSuccess?.(job.name, summary);
      } catch (error) {
        failures += 1;
        logger?.error?.({
          event: "wallet_worker_job_failed",
          job: job.name,
          failureCount: failures,
          ...toErrorLogFields(error),
        });
        try {
          await reporter?.markJobFailure?.(job.name, error);
        } catch (reportError) {
          logger?.warn?.({
            event: "wallet_worker_runtime_report_failed",
            job: job.name,
            ...toErrorLogFields(reportError),
          });
        }
        if (!stopping) {
          await wait(boundedBackoffMs(failures, errorBackoffMs, maxErrorBackoffMs));
        }
        continue;
      }
      if (!stopping) await wait(intervalMs);
    }
  }

  async function runHeartbeatLoop() {
    while (!stopping) {
      await wait(heartbeatIntervalMs);
      if (stopping) break;
      try {
        await reporter?.markHeartbeat?.();
      } catch (error) {
        logger?.warn?.({
          event: "wallet_worker_heartbeat_failed",
          ...toErrorLogFields(error),
        });
      }
    }
  }

  async function run() {
    await reporter?.markStarting?.();
    await reporter?.markRunning?.();
    try {
      await Promise.all([
        ...normalizedJobs.map(runJobLoop),
        runHeartbeatLoop(),
      ]);
    } finally {
      await reporter?.markStopped?.();
    }
  }

  return { requestStop, run };
}

module.exports = { boundedBackoffMs, createWalletWorkerScheduler };
