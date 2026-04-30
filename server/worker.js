const { randomUUID } = require("crypto");

const logger = require("./logger");
const { createStores } = require("./storage");
const { createWorkerLoop, formatError } = require("./worker/loop");

const DEFAULT_DISABLED_HEARTBEAT_MS = 30_000;
const DEFAULT_WORKER_BATCH_SIZE = 10;
const DEFAULT_WORKER_IDLE_SLEEP_MS = 30_000;
const DEFAULT_WORKER_ERROR_BACKOFF_MS = 5_000;
const DEFAULT_WORKER_RECONCILE_INTERVAL_MS = 60_000;
const DEFAULT_WORKER_MAX_EVENT_CONCURRENCY = 1;
const DEFAULT_WORKER_FCM_CONCURRENCY = 5;
const DEFAULT_WORKER_BROADCAST_CONCURRENCY = 5;

function parseBooleanFlag(rawValue) {
  return (rawValue ?? "").toString().trim().toLowerCase() === "true";
}

function readPositiveInteger(rawValue, fallback, minimum, key) {
  if (rawValue == null || rawValue === "") {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new Error(`${key} must be a number greater than or equal to ${minimum}.`);
  }

  return Math.trunc(parsed);
}

function buildWorkerConfig(env = process.env) {
  const releaseEnv = (env.RELEASE_ENV ?? "unknown").toString().trim() || "unknown";
  const workerId =
    (env.WORKER_ID ?? "").toString().trim() ||
    `${releaseEnv}-worker-${randomUUID().slice(0, 8)}`;

  return {
    releaseEnv,
    workerId,
    workerProcessingEnabled: parseBooleanFlag(env.HYBRID_WORKER_PROCESSING_ENABLED),
    batchSize: readPositiveInteger(
      env.WORKER_BATCH_SIZE,
      DEFAULT_WORKER_BATCH_SIZE,
      1,
      "WORKER_BATCH_SIZE"
    ),
    idleSleepMs: readPositiveInteger(
      env.WORKER_IDLE_SLEEP_MS,
      DEFAULT_WORKER_IDLE_SLEEP_MS,
      1_000,
      "WORKER_IDLE_SLEEP_MS"
    ),
    errorBackoffMs: readPositiveInteger(
      env.WORKER_ERROR_BACKOFF_MS,
      DEFAULT_WORKER_ERROR_BACKOFF_MS,
      1_000,
      "WORKER_ERROR_BACKOFF_MS"
    ),
    reconcileIntervalMs: readPositiveInteger(
      env.WORKER_RECONCILE_INTERVAL_MS,
      DEFAULT_WORKER_RECONCILE_INTERVAL_MS,
      1_000,
      "WORKER_RECONCILE_INTERVAL_MS"
    ),
    maxEventConcurrency: readPositiveInteger(
      env.WORKER_MAX_EVENT_CONCURRENCY,
      DEFAULT_WORKER_MAX_EVENT_CONCURRENCY,
      1,
      "WORKER_MAX_EVENT_CONCURRENCY"
    ),
    fcmConcurrency: readPositiveInteger(
      env.WORKER_FCM_CONCURRENCY,
      DEFAULT_WORKER_FCM_CONCURRENCY,
      1,
      "WORKER_FCM_CONCURRENCY"
    ),
    broadcastConcurrency: readPositiveInteger(
      env.WORKER_BROADCAST_CONCURRENCY,
      DEFAULT_WORKER_BROADCAST_CONCURRENCY,
      1,
      "WORKER_BROADCAST_CONCURRENCY"
    ),
  };
}

function createSignalWatcher({ logger: targetLogger, onSignal }) {
  let resolved = false;
  let resolveSignal;
  const completed = new Promise((resolve) => {
    resolveSignal = resolve;
  });

  const handler = (signal) => {
    if (resolved) return;
    resolved = true;
    targetLogger?.info?.({
      event: "worker_shutdown_requested",
      signal,
    });
    try {
      onSignal?.(signal);
    } finally {
      resolveSignal(signal);
    }
  };

  process.on("SIGTERM", handler);
  process.on("SIGINT", handler);

  return {
    completed,
    cleanup() {
      process.off("SIGTERM", handler);
      process.off("SIGINT", handler);
    },
  };
}

async function runDisabledShell({ config, mode, stores }) {
  logger.info({
    event: "worker_processing_disabled",
    workerId: config.workerId,
    mode,
    releaseEnv: config.releaseEnv,
    idleSleepMs: config.idleSleepMs,
  });

  const heartbeat = setInterval(() => {
    logger.debug({
      event: "worker_disabled_heartbeat",
      workerId: config.workerId,
      mode,
      releaseEnv: config.releaseEnv,
    });
  }, Math.max(DEFAULT_DISABLED_HEARTBEAT_MS, config.idleSleepMs));

  const watcher = createSignalWatcher({
    logger,
    onSignal: () => {},
  });

  try {
    await watcher.completed;
  } finally {
    clearInterval(heartbeat);
    watcher.cleanup();
    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "worker_close_failed",
        workerId: config.workerId,
        err: formatError(error),
      });
    }
  }
}

async function main() {
  const config = buildWorkerConfig();
  const { mode, stores } = await createStores({ logger });

  logger.info({
    event: "worker_bootstrap_started",
    workerId: config.workerId,
    mode,
    releaseEnv: config.releaseEnv,
    workerProcessingEnabled: config.workerProcessingEnabled,
    batchSize: config.batchSize,
    idleSleepMs: config.idleSleepMs,
    errorBackoffMs: config.errorBackoffMs,
    reconcileIntervalMs: config.reconcileIntervalMs,
    maxEventConcurrency: config.maxEventConcurrency,
    fcmConcurrency: config.fcmConcurrency,
    broadcastConcurrency: config.broadcastConcurrency,
  });

  if (!config.workerProcessingEnabled) {
    await runDisabledShell({ config, mode, stores });
    return;
  }

  logger.warn({
    event: "worker_stage4_processing_enabled_without_handlers",
    workerId: config.workerId,
    message:
      "Stage 4 enables the worker loop only. Unsupported event types will be retried until Stage 5 handlers are added.",
  });

  const loop = createWorkerLoop({
    logger,
    stores,
    workerId: config.workerId,
    batchSize: config.batchSize,
    idleSleepMs: config.idleSleepMs,
    errorBackoffMs: config.errorBackoffMs,
    reconcileIntervalMs: config.reconcileIntervalMs,
    maxEventConcurrency: config.maxEventConcurrency,
    handleEvent: async (event) => {
      throw new Error(
        `No Stage 5 worker handler is registered for outbox event type "${event?.eventType ?? "unknown"}".`
      );
    },
  });

  const watcher = createSignalWatcher({
    logger,
    onSignal: () => {
      loop.requestStop();
    },
  });

  try {
    await loop.run();
  } finally {
    watcher.cleanup();
    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "worker_close_failed",
        workerId: config.workerId,
        err: formatError(error),
      });
    }
  }
}

main().catch((error) => {
  logger.error({
    event: "worker_bootstrap_failed",
    err: formatError(error),
  });
  process.exit(1);
});
