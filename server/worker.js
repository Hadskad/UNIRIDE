const { randomUUID } = require("crypto");

const logger = require("./logger");
const { isWorkerFcmEnabled, readHybridFlags } = require("./hybridFlags");
const { createReconcilerGroup } = require("./services/reconcilerGroup");
const { createRealtimePublisher } = require("./services/realtimePublisher");
const { createFirestoreDriverDirectory } = require("./services/driverDirectory");
const {
  createSharedScheduledPolicyReader,
} = require("./services/sharedScheduledPolicy");
const { createScheduledDispatchReconciler } = require("./services/scheduledDispatchReconciler");
const { createScheduledGraceWindowReconciler } = require("./services/scheduledGraceWindowReconciler");
const {
  createScheduledRideLifecycleReconciler,
} = require("./services/scheduledRideLifecycleReconciler");
const { createNotificationAttemptReconciler } = require("./services/notificationAttemptReconciler");
const { createSearchReconciler } = require("./services/searchReconciler");
const { createWalletDepositReconciler } = require("./services/walletDepositReconciler");
const { createWalletPaymentReconciler } = require("./services/walletPaymentReconciler");
const { createWalletWithdrawalReconciler } = require("./services/walletWithdrawalReconciler");
const {
  createWalletActivityProjectionReconciler,
} = require("./services/walletActivityProjectionReconciler");
const {
  createWalletWithdrawalJobRunner,
} = require("./services/walletWithdrawalJobRunner");
const { createWorkerRuntimeReporter } = require("./services/workerRuntimeReporter");
const firebase = require("./firebase");
const fcmService = require("./services/fcmService");
const { createStores } = require("./storage");
const { createFlutterwaveClient } = require("./flutterwaveClient");
const { configureWithdrawalProvider } = require("./withdrawalProvider");
const { resolveBankAccountEncryptionKey } = require("./bankAccountCrypto");
const { createWalletStore } = require("./walletStore");
const { createWorkerDispatcher } = require("./worker/dispatcher");
const { toErrorLogFields } = require("./errorUtils");
const { createWorkerLoop } = require("./worker/loop");

const DEFAULT_DISABLED_HEARTBEAT_MS = 30_000;
const DEFAULT_WORKER_BATCH_SIZE = 10;
const DEFAULT_WORKER_IDLE_SLEEP_MS = 30_000;
const DEFAULT_WORKER_ERROR_BACKOFF_MS = 5_000;
const DEFAULT_OUTBOX_PROCESSING_LEASE_MS = 120_000;
const DEFAULT_WORKER_RECONCILE_INTERVAL_MS = 60_000;
const DEFAULT_WORKER_SCHEDULED_RECONCILE_INTERVAL_MS = 10_000;
const DEFAULT_WORKER_BACKLOG_RECONCILE_INTERVAL_MS = 50_000;
const DEFAULT_WORKER_MAX_EVENT_CONCURRENCY = 1;
const DEFAULT_WORKER_FCM_CONCURRENCY = 5;
const DEFAULT_WORKER_BROADCAST_CONCURRENCY = 5;
const DEFAULT_NOTIFICATION_ATTEMPT_BATCH_SIZE = 25;
const DEFAULT_NOTIFICATION_ATTEMPT_BASE_BACKOFF_MS = 60_000;
const DEFAULT_NOTIFICATION_ATTEMPT_MAX_BACKOFF_MS = 900_000;
const DEFAULT_WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS = 60_000;
const DEFAULT_WALLET_RECONCILE_PENDING_AGE_MS = 120_000;
const DEFAULT_WALLET_RECONCILE_ABANDON_AFTER_MS = 86_400_000;
const DEFAULT_WALLET_RECONCILE_BATCH_SIZE = 25;
const DEFAULT_WALLET_RECONCILE_CONCURRENCY = 3;
const DEFAULT_WITHDRAWAL_JOB_BATCH_SIZE = 25;
const DEFAULT_WITHDRAWAL_JOB_CONCURRENCY = 4;
const DEFAULT_WITHDRAWAL_JOB_LEASE_MS = 60_000;
const DEFAULT_WITHDRAWAL_JOB_IDLE_MS = 1_000;

function createFlaggedFcmService(baseService, enabled) {
  if (enabled) return baseService;

  return {
    async sendRideRequestNotificationToDriver() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async notifyStudentRideAccepted() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async notifyStudentGraceWindowStarted() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async notifyStudentRideStatus() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async notifyStudentScheduledRideEvent() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async sendToUser() {
      return { ok: true, skipped: true, sent: 0 };
    },
    async sendToTokens() {
      return { ok: true, skipped: true, sent: 0 };
    },
  };
}

async function safeRuntimeReporterCall({ workerId, action }, fn) {
  try {
    await fn();
  } catch (error) {
    logger.warn({
      event: "worker_runtime_report_failed",
      workerId,
      action,
      ...toErrorLogFields(error),
    });
  }
}

function fireAndForgetRuntimeReporterCall({ workerId, action }, fn) {
  void safeRuntimeReporterCall({ workerId, action }, fn);
}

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
  const legacyReconcileIntervalMs = readPositiveInteger(
    env.WORKER_RECONCILE_INTERVAL_MS,
    DEFAULT_WORKER_RECONCILE_INTERVAL_MS,
    1_000,
    "WORKER_RECONCILE_INTERVAL_MS"
  );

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
    outboxProcessingLeaseMs: readPositiveInteger(
      env.OUTBOX_PROCESSING_LEASE_MS,
      DEFAULT_OUTBOX_PROCESSING_LEASE_MS,
      1_000,
      "OUTBOX_PROCESSING_LEASE_MS"
    ),
    reconcileIntervalMs: legacyReconcileIntervalMs,
    scheduledReconcileIntervalMs: readPositiveInteger(
      env.WORKER_SCHEDULED_RECONCILE_INTERVAL_MS,
      legacyReconcileIntervalMs === DEFAULT_WORKER_RECONCILE_INTERVAL_MS
        ? DEFAULT_WORKER_SCHEDULED_RECONCILE_INTERVAL_MS
        : legacyReconcileIntervalMs,
      1_000,
      "WORKER_SCHEDULED_RECONCILE_INTERVAL_MS"
    ),
    backlogReconcileIntervalMs: readPositiveInteger(
      env.WORKER_BACKLOG_RECONCILE_INTERVAL_MS,
      legacyReconcileIntervalMs,
      1_000,
      "WORKER_BACKLOG_RECONCILE_INTERVAL_MS"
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
    notificationAttemptBatchSize: readPositiveInteger(
      env.NOTIFICATION_ATTEMPT_BATCH_SIZE,
      DEFAULT_NOTIFICATION_ATTEMPT_BATCH_SIZE,
      1,
      "NOTIFICATION_ATTEMPT_BATCH_SIZE"
    ),
    notificationAttemptBaseBackoffMs: readPositiveInteger(
      env.NOTIFICATION_ATTEMPT_BASE_BACKOFF_MS,
      DEFAULT_NOTIFICATION_ATTEMPT_BASE_BACKOFF_MS,
      1_000,
      "NOTIFICATION_ATTEMPT_BASE_BACKOFF_MS"
    ),
    notificationAttemptMaxBackoffMs: readPositiveInteger(
      env.NOTIFICATION_ATTEMPT_MAX_BACKOFF_MS,
      DEFAULT_NOTIFICATION_ATTEMPT_MAX_BACKOFF_MS,
      1_000,
      "NOTIFICATION_ATTEMPT_MAX_BACKOFF_MS"
    ),
    runtimeStatusPersistIntervalMs: readPositiveInteger(
      env.WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS,
      DEFAULT_WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS,
      1_000,
      "WORKER_RUNTIME_STATUS_PERSIST_INTERVAL_MS"
    ),
    walletReconcilePendingAgeMs: readPositiveInteger(
      env.WALLET_RECONCILE_PENDING_AGE_MS,
      DEFAULT_WALLET_RECONCILE_PENDING_AGE_MS,
      1_000,
      "WALLET_RECONCILE_PENDING_AGE_MS"
    ),
    walletReconcileAbandonAfterMs: readPositiveInteger(
      env.WALLET_RECONCILE_ABANDON_AFTER_MS,
      DEFAULT_WALLET_RECONCILE_ABANDON_AFTER_MS,
      60_000,
      "WALLET_RECONCILE_ABANDON_AFTER_MS"
    ),
    walletReconcileBatchSize: readPositiveInteger(
      env.WALLET_RECONCILE_BATCH_SIZE,
      DEFAULT_WALLET_RECONCILE_BATCH_SIZE,
      1,
      "WALLET_RECONCILE_BATCH_SIZE"
    ),
    walletReconcileConcurrency: readPositiveInteger(
      env.WALLET_RECONCILE_CONCURRENCY,
      DEFAULT_WALLET_RECONCILE_CONCURRENCY,
      1,
      "WALLET_RECONCILE_CONCURRENCY"
    ),
    withdrawalJobRunnerEnabled: parseBooleanFlag(
      env.WITHDRAWAL_JOB_RUNNER_ENABLED
    ),
    withdrawalJobBatchSize: readPositiveInteger(
      env.WITHDRAWAL_JOB_BATCH_SIZE,
      DEFAULT_WITHDRAWAL_JOB_BATCH_SIZE,
      1,
      "WITHDRAWAL_JOB_BATCH_SIZE"
    ),
    withdrawalJobConcurrency: readPositiveInteger(
      env.WITHDRAWAL_JOB_CONCURRENCY,
      DEFAULT_WITHDRAWAL_JOB_CONCURRENCY,
      1,
      "WITHDRAWAL_JOB_CONCURRENCY"
    ),
    withdrawalJobLeaseMs: readPositiveInteger(
      env.WITHDRAWAL_JOB_LEASE_MS,
      DEFAULT_WITHDRAWAL_JOB_LEASE_MS,
      10_000,
      "WITHDRAWAL_JOB_LEASE_MS"
    ),
    withdrawalJobIdleMs: readPositiveInteger(
      env.WITHDRAWAL_JOB_IDLE_MS,
      DEFAULT_WITHDRAWAL_JOB_IDLE_MS,
      100,
      "WITHDRAWAL_JOB_IDLE_MS"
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
  const runtimeReporter = createWorkerRuntimeReporter({
    stores,
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
    processingEnabled: false,
    logger,
    statusPersistIntervalMs: config.runtimeStatusPersistIntervalMs,
  });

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
    fireAndForgetRuntimeReporterCall(
      {
        workerId: config.workerId,
        action: "markDisabledHeartbeat",
      },
      () => runtimeReporter.markDisabled()
    );
  }, Math.max(DEFAULT_DISABLED_HEARTBEAT_MS, config.idleSleepMs));

  const watcher = createSignalWatcher({
    logger,
    onSignal: () => {},
  });

  try {
    await safeRuntimeReporterCall(
      {
        workerId: config.workerId,
        action: "markDisabledStartup",
      },
      () => runtimeReporter.markDisabled()
    );
    await watcher.completed;
  } finally {
    await safeRuntimeReporterCall(
      {
        workerId: config.workerId,
        action: "markStopRequestedDisabled",
      },
      () => runtimeReporter.markStopRequested()
    );
    await safeRuntimeReporterCall(
      {
        workerId: config.workerId,
        action: "markStoppedDisabled",
      },
      () => runtimeReporter.markStopped()
    );
    clearInterval(heartbeat);
    watcher.cleanup();
    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "worker_close_failed",
        workerId: config.workerId,
        ...toErrorLogFields(error),
      });
    }
  }
}

async function main() {
  const config = buildWorkerConfig();
  if (config.workerProcessingEnabled && config.withdrawalJobRunnerEnabled) {
    // Fail at boot instead of advertising a healthy dispatcher that cannot
    // decrypt the bank account locked by the API.
    resolveBankAccountEncryptionKey();
  }
  const { mode, stores } = await createStores({ logger });
  const hybridFlags = readHybridFlags();

  logger.info({
    event: "worker_bootstrap_started",
    workerId: config.workerId,
    mode,
    releaseEnv: config.releaseEnv,
    workerProcessingEnabled: config.workerProcessingEnabled,
    batchSize: config.batchSize,
    idleSleepMs: config.idleSleepMs,
    errorBackoffMs: config.errorBackoffMs,
    processingLeaseMs: config.outboxProcessingLeaseMs,
    reconcileIntervalMs: config.reconcileIntervalMs,
    scheduledReconcileIntervalMs: config.scheduledReconcileIntervalMs,
    backlogReconcileIntervalMs: config.backlogReconcileIntervalMs,
    maxEventConcurrency: config.maxEventConcurrency,
    fcmConcurrency: config.fcmConcurrency,
    broadcastConcurrency: config.broadcastConcurrency,
    notificationAttemptBatchSize: config.notificationAttemptBatchSize,
    notificationAttemptBaseBackoffMs: config.notificationAttemptBaseBackoffMs,
    notificationAttemptMaxBackoffMs: config.notificationAttemptMaxBackoffMs,
    runtimeStatusPersistIntervalMs: config.runtimeStatusPersistIntervalMs,
    walletReconcilePendingAgeMs: config.walletReconcilePendingAgeMs,
    walletReconcileAbandonAfterMs: config.walletReconcileAbandonAfterMs,
    walletReconcileBatchSize: config.walletReconcileBatchSize,
    walletReconcileConcurrency: config.walletReconcileConcurrency,
    withdrawalJobRunnerEnabled: config.withdrawalJobRunnerEnabled,
    withdrawalJobBatchSize: config.withdrawalJobBatchSize,
    withdrawalJobConcurrency: config.withdrawalJobConcurrency,
    withdrawalJobLeaseMs: config.withdrawalJobLeaseMs,
    withdrawalJobIdleMs: config.withdrawalJobIdleMs,
    workerFcmEnabled: hybridFlags.workerFcmEnabled,
    scheduledDispatchEnabled: hybridFlags.scheduledDispatchEnabled,
    workerRideRequestsEnabled: hybridFlags.workerRideRequestsEnabled,
    workerRideStateEffectsEnabled: hybridFlags.workerRideStateEffectsEnabled,
    broadcastPublishEnabled: hybridFlags.broadcastPublishEnabled,
  });

  if (!config.workerProcessingEnabled) {
    await runDisabledShell({ config, mode, stores });
    return;
  }

  const runtimeReporter = createWorkerRuntimeReporter({
    stores,
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
    processingEnabled: true,
    logger,
    statusPersistIntervalMs: config.runtimeStatusPersistIntervalMs,
  });
  await safeRuntimeReporterCall(
    {
      workerId: config.workerId,
      action: "markStarting",
    },
    () => runtimeReporter.markStarting()
  );

  const realtimePublisher = await createRealtimePublisher({
    supabaseUrl: process.env.SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    logger,
    enabled: hybridFlags.broadcastPublishEnabled,
  });
  const firestore = firebase.firestore();
  const driverDirectory = createFirestoreDriverDirectory({ firestore });
  const sharedScheduledPolicyReader = createSharedScheduledPolicyReader({
    configStore: stores.entitlements,
  });
  const scheduledDispatchReconcile = createScheduledDispatchReconciler();
  const scheduledLifecycleReconcile = createScheduledRideLifecycleReconciler({
    policyReader: sharedScheduledPolicyReader,
  });
  const scheduledGraceReconcile = createScheduledGraceWindowReconciler();
  const searchReconcile = createSearchReconciler();
  const effectiveFcmEnabled = isWorkerFcmEnabled(hybridFlags);
  const effectiveFcmService = createFlaggedFcmService(fcmService, effectiveFcmEnabled);
  const notificationAttemptReconcile = effectiveFcmEnabled
    ? createNotificationAttemptReconciler({
        fcmService: effectiveFcmService,
        fcmTokens: stores.fcmTokens,
        batchSize: config.notificationAttemptBatchSize,
        concurrency: config.fcmConcurrency,
        processingLeaseMs: config.outboxProcessingLeaseMs,
        baseBackoffMs: config.notificationAttemptBaseBackoffMs,
        maxBackoffMs: config.notificationAttemptMaxBackoffMs,
      })
    : null;
  const walletStore = createWalletStore({ firestore });
  const baseFlutterwave =
    (process.env.FLW_SECRET_KEY ?? "").toString().trim().length > 0 ||
    ((process.env.FLW_CLIENT_ID ?? "").toString().trim().length > 0 &&
      (process.env.FLW_CLIENT_SECRET ?? "").toString().trim().length > 0)
      ? createFlutterwaveClient({
          secretKey: process.env.FLW_SECRET_KEY,
          clientId: process.env.FLW_CLIENT_ID,
          clientSecret: process.env.FLW_CLIENT_SECRET,
          transferApiBaseUrl: process.env.FLW_TRANSFER_API_BASE_URL,
          idpBaseUrl: process.env.FLW_IDP_BASE_URL,
          logger,
        })
      : null;
  const flutterwave = configureWithdrawalProvider({
    flutterwave: baseFlutterwave,
    env: process.env,
    logger,
  });
  const walletReconcile = createWalletDepositReconciler({
    wallets: walletStore,
    flutterwave,
    pendingAgeMs: config.walletReconcilePendingAgeMs,
    abandonAfterMs: config.walletReconcileAbandonAfterMs,
    batchSize: config.walletReconcileBatchSize,
    concurrency: config.walletReconcileConcurrency,
  });
  const walletWithdrawalReconcile = createWalletWithdrawalReconciler({
    wallets: walletStore,
    flutterwave,
    pendingAgeMs: config.walletReconcilePendingAgeMs,
    batchSize: config.walletReconcileBatchSize,
    concurrency: config.walletReconcileConcurrency,
    jobMode: config.withdrawalJobRunnerEnabled,
  });
  const withdrawalJobRunner = config.withdrawalJobRunnerEnabled
    ? createWalletWithdrawalJobRunner({
        wallets: walletStore,
        flutterwave,
        logger,
        workerId: config.workerId,
        batchSize: config.withdrawalJobBatchSize,
        concurrency: config.withdrawalJobConcurrency,
        leaseMs: config.withdrawalJobLeaseMs,
        idleMs: config.withdrawalJobIdleMs,
      })
    : null;
  const walletPaymentReconcile = createWalletPaymentReconciler({
    wallets: walletStore,
    pendingAgeMs: config.walletReconcilePendingAgeMs,
    batchSize: config.walletReconcileBatchSize,
  });
  const walletActivityProjectionReconcile =
    createWalletActivityProjectionReconciler({
      firestore,
      batchSize: config.walletReconcileBatchSize,
    });
  const walletCombinedReconcile = async (context) => ({
    deposits: await walletReconcile(context),
    payments: await walletPaymentReconcile(context),
    withdrawals: await walletWithdrawalReconcile(context),
    activityProjections: await walletActivityProjectionReconcile(context),
  });
  const scheduledReconcile = createReconcilerGroup({
    name: "scheduled",
    reconcilers: [
      {
        key: "scheduledDispatch",
        reconcile: scheduledDispatchReconcile,
        errorEvent: "scheduled_dispatch_reconcile_failed",
        fallbackResult: { dueCount: 0, dispatchedCount: 0, enqueuedCount: 0, errored: 1 },
      },
      {
        key: "scheduledLifecycle",
        reconcile: scheduledLifecycleReconcile,
        errorEvent: "scheduled_ride_lifecycle_reconcile_failed",
        fallbackResult: { claimedCount: 0, enqueuedCount: 0, errored: 1 },
      },
      {
        key: "scheduledGrace",
        reconcile: scheduledGraceReconcile,
        errorEvent: "scheduled_grace_window_reconcile_failed",
        fallbackResult: { claimedCount: 0, missedCount: 0, errored: 1 },
      },
    ],
  });
  const backlogReconcile = createReconcilerGroup({
    name: "backlog",
    reconcilers: [
      {
        key: "search",
        reconcile: searchReconcile,
        errorEvent: "search_reconcile_failed",
        fallbackResult: { dueCount: 0, enqueuedCount: 0, errored: 1 },
      },
      {
        key: "notificationAttempts",
        reconcile: notificationAttemptReconcile,
        errorEvent: "notification_attempt_reconcile_failed",
        fallbackResult: { claimed: 0, sent: 0, retried: 0, failed: 0, errored: 1 },
      },
      {
        key: "wallet",
        reconcile: walletCombinedReconcile,
        errorEvent: "wallet_reconcile_failed",
        fallbackResult: {
          deposits: {
            scanned: 0,
            successful: 0,
            pending: 0,
            failed: 0,
            reviewRequired: 0,
            abandoned: 0,
            errored: 1,
          },
          payments: {
            scanned: 0,
            successful: 0,
            notCompleted: 0,
            pending: 0,
            errored: 1,
          },
          withdrawals: {
            scanned: 0,
            successful: 0,
            pending: 0,
            failed: 0,
            reviewRequired: 0,
            reviewAlerts: 0,
            errored: 1,
          },
          activityProjections: {
            scanned: 0,
            repaired: 0,
            skipped: 0,
            errored: 1,
          },
        },
      },
    ],
  });
  const dispatch = createWorkerDispatcher({
    driverDirectory,
    sharedScheduledPolicyReader,
    fcmService: effectiveFcmService,
    fcmTokens: stores.fcmTokens,
    realtimePublisher,
    fcmConcurrency: config.fcmConcurrency,
  });

  const loop = createWorkerLoop({
    logger,
    stores,
    workerId: config.workerId,
    hybridFlags,
    batchSize: config.batchSize,
    idleSleepMs: config.idleSleepMs,
    errorBackoffMs: config.errorBackoffMs,
    processingLeaseMs: config.outboxProcessingLeaseMs,
    reconcileStrategies: [
      {
        name: "scheduled",
        intervalMs: config.scheduledReconcileIntervalMs,
        reconcile: scheduledReconcile,
      },
      {
        name: "backlog",
        intervalMs: config.backlogReconcileIntervalMs,
        reconcile: backlogReconcile,
      },
    ],
    maxEventConcurrency: config.maxEventConcurrency,
    handleEvent: dispatch,
    onLoopStarted: () => runtimeReporter.markRunning(),
    onLoopStopped: () => runtimeReporter.markStopped(),
    onIdle: () => runtimeReporter.markHeartbeat(),
    onBatchClaimed: ({ count }) => runtimeReporter.markBatchClaimed({ count }),
    onReconcile: (payload) => runtimeReporter.markReconciled(payload),
    onEventProcessed: ({ event }) => runtimeReporter.markProcessed(event),
    onEventFailed: ({ event, error }) =>
      event ? runtimeReporter.markRetried(event, error) : runtimeReporter.markError(error),
    onLostClaim: ({ event }) => runtimeReporter.markLostClaim(event),
  });

  const watcher = createSignalWatcher({
    logger,
    onSignal: () => {
      fireAndForgetRuntimeReporterCall(
        {
          workerId: config.workerId,
          action: "markStopRequestedSignal",
        },
        () => runtimeReporter.markStopRequested()
      );
      loop.requestStop();
      withdrawalJobRunner?.requestStop();
    },
  });

  try {
    await Promise.all([
      loop.run(),
      ...(withdrawalJobRunner ? [withdrawalJobRunner.run()] : []),
    ]);
  } finally {
    loop.requestStop();
    withdrawalJobRunner?.requestStop();
    await safeRuntimeReporterCall(
      {
        workerId: config.workerId,
        action: "markStoppedFinally",
      },
      () => runtimeReporter.markStopped()
    );
    watcher.cleanup();
    try {
      stores?.close?.();
    } catch (error) {
      logger.warn({
        event: "worker_close_failed",
        workerId: config.workerId,
        ...toErrorLogFields(error),
      });
    }
  }
}

main().catch((error) => {
  logger.error({
    event: "worker_bootstrap_failed",
    ...toErrorLogFields(error),
  });
  process.exit(1);
});
