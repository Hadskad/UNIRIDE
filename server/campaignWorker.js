const { randomUUID } = require("crypto");

const logger = require("./logger");
const fcmService = require("./services/fcmService");
const { createStores } = require("./storage");
const { toErrorLogFields } = require("./errorUtils");
const { createWorkerRuntimeReporter } = require("./services/workerRuntimeReporter");
const {
  createStudentCampaignNotificationService,
} = require("./services/studentCampaignNotificationService");

const DEFAULT_LOOP_INTERVAL_MS = 60_000;
const DEFAULT_RUNTIME_STATUS_PERSIST_INTERVAL_MS = 60_000;

function parseBooleanFlag(rawValue, fallback = false) {
  const value = (rawValue ?? "").toString().trim().toLowerCase();
  if (!value) return fallback;
  return value === "true" || value === "1" || value === "yes";
}

function readPositiveInteger(rawValue, fallback, minimum, key) {
  if (rawValue == null || rawValue === "") return fallback;
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new Error(`${key} must be a number greater than or equal to ${minimum}.`);
  }
  return Math.trunc(parsed);
}

function sleep(ms, stopState) {
  return new Promise((resolve) => {
    if (stopState.stopRequested) return resolve();
    const timer = setTimeout(resolve, ms);
    stopState.cancelSleep = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

function buildConfig(env = process.env) {
  const releaseEnv = (env.RELEASE_ENV ?? "unknown").toString().trim() || "unknown";
  return {
    releaseEnv,
    workerId:
      (env.CAMPAIGN_WORKER_ID ?? env.WORKER_ID ?? "").toString().trim() ||
      `${releaseEnv}-campaign-worker-${randomUUID().slice(0, 8)}`,
    enabled: parseBooleanFlag(env.CAMPAIGN_WORKER_ENABLED, true),
    loopIntervalMs: readPositiveInteger(
      env.CAMPAIGN_WORKER_LOOP_INTERVAL_MS,
      DEFAULT_LOOP_INTERVAL_MS,
      1_000,
      "CAMPAIGN_WORKER_LOOP_INTERVAL_MS"
    ),
    recipientPageSize: readPositiveInteger(
      env.CAMPAIGN_WORKER_BATCH_SIZE,
      500,
      1,
      "CAMPAIGN_WORKER_BATCH_SIZE"
    ),
    sendConcurrency: readPositiveInteger(
      env.CAMPAIGN_WORKER_SEND_CONCURRENCY,
      5,
      1,
      "CAMPAIGN_WORKER_SEND_CONCURRENCY"
    ),
    tokenMaxAgeDays: readPositiveInteger(
      env.CAMPAIGN_STUDENT_TOKEN_MAX_AGE_DAYS,
      30,
      1,
      "CAMPAIGN_STUDENT_TOKEN_MAX_AGE_DAYS"
    ),
    slotWindowMinutes: readPositiveInteger(
      env.CAMPAIGN_SLOT_WINDOW_MINUTES,
      180,
      1,
      "CAMPAIGN_SLOT_WINDOW_MINUTES"
    ),
    processingLeaseMs: readPositiveInteger(
      env.CAMPAIGN_RUN_PROCESSING_LEASE_MS,
      600_000,
      10_000,
      "CAMPAIGN_RUN_PROCESSING_LEASE_MS"
    ),
    runtimeStatusPersistIntervalMs: readPositiveInteger(
      env.WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS,
      DEFAULT_RUNTIME_STATUS_PERSIST_INTERVAL_MS,
      1_000,
      "WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS"
    ),
  };
}

async function main() {
  const config = buildConfig();
  const { mode, stores } = await createStores({ logger });
  const runtimeReporter = createWorkerRuntimeReporter({
    stores,
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
    processingEnabled: config.enabled,
    logger,
    statusPersistIntervalMs: config.runtimeStatusPersistIntervalMs,
  });
  const stopState = { stopRequested: false, cancelSleep: null };
  const stop = (signal) => {
    if (stopState.stopRequested) return;
    stopState.stopRequested = true;
    logger.info({ event: "campaign_worker_shutdown_requested", workerId: config.workerId, signal });
    stopState.cancelSleep?.();
    void runtimeReporter.markStopRequested();
  };

  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  logger.info({
    event: "campaign_worker_bootstrap_started",
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
    mode,
    enabled: config.enabled,
    loopIntervalMs: config.loopIntervalMs,
    recipientPageSize: config.recipientPageSize,
    sendConcurrency: config.sendConcurrency,
    tokenMaxAgeDays: config.tokenMaxAgeDays,
    slotWindowMinutes: config.slotWindowMinutes,
  });

  try {
    await runtimeReporter.markStarting();
    if (!config.enabled) {
      await runtimeReporter.markDisabled();
      while (!stopState.stopRequested) {
        await sleep(config.loopIntervalMs, stopState);
        if (!stopState.stopRequested) await runtimeReporter.markDisabled();
      }
      return;
    }

    const service = createStudentCampaignNotificationService({
      stores,
      fcmService,
      logger,
      recipientPageSize: config.recipientPageSize,
      sendConcurrency: config.sendConcurrency,
      tokenMaxAgeDays: config.tokenMaxAgeDays,
      slotWindowMinutes: config.slotWindowMinutes,
      processingLeaseMs: config.processingLeaseMs,
    });

    await runtimeReporter.markRunning();
    while (!stopState.stopRequested) {
      try {
        const result = await service.runDueCampaigns({ workerId: config.workerId });
        await runtimeReporter.markReconciled({ name: "studentCampaigns", result });
      } catch (error) {
        logger.error({
          event: "campaign_worker_iteration_failed",
          workerId: config.workerId,
          ...toErrorLogFields(error),
        });
        await runtimeReporter.markError(error);
      }
      await sleep(config.loopIntervalMs, stopState);
      if (!stopState.stopRequested) await runtimeReporter.markHeartbeat();
    }
  } finally {
    await runtimeReporter.markStopped();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "campaign_worker_close_failed",
        workerId: config.workerId,
        ...toErrorLogFields(error),
      });
    }
  }
}

main().catch((error) => {
  logger.error({
    event: "campaign_worker_bootstrap_failed",
    ...toErrorLogFields(error),
  });
  process.exit(1);
});
