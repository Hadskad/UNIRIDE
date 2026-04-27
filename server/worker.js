const logger = require("./logger");
const { createStores } = require("./storage");

const DEFAULT_IDLE_SLEEP_MS = 30_000;

function readIdleSleepMs(rawValue) {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 1_000) {
    return DEFAULT_IDLE_SLEEP_MS;
  }
  return Math.trunc(parsed);
}

async function main() {
  const releaseEnv = (process.env.RELEASE_ENV ?? "unknown").toString().trim() || "unknown";
  const idleSleepMs = readIdleSleepMs(process.env.WORKER_IDLE_SLEEP_MS);
  const workerProcessingEnabled =
    (process.env.HYBRID_WORKER_PROCESSING_ENABLED ?? "false").toString().trim().toLowerCase() ===
    "true";

  const { mode, stores } = await createStores({ logger });

  logger.info({
    event: "worker_placeholder_started",
    mode,
    releaseEnv,
    idleSleepMs,
    workerProcessingEnabled,
  });

  if (workerProcessingEnabled) {
    logger.warn({
      event: "worker_placeholder_processing_requested",
      message:
        "HYBRID_WORKER_PROCESSING_ENABLED is true, but the Stage 1 worker is an idle placeholder only.",
    });
  }

  const heartbeat = setInterval(() => {
    logger.debug({
      event: "worker_placeholder_heartbeat",
      mode,
      releaseEnv,
      workerProcessingEnabled,
    });
  }, idleSleepMs);
  heartbeat.unref?.();

  let shuttingDown = false;

  const close = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    logger.info({ event: "worker_placeholder_stopping", releaseEnv });

    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "worker_placeholder_close_failed",
        err: String(error),
      });
    }

    process.exit(0);
  };

  process.on("SIGTERM", close);
  process.on("SIGINT", close);
}

main().catch((error) => {
  logger.error({
    event: "worker_placeholder_bootstrap_failed",
    err: String(error),
  });
  process.exit(1);
});
