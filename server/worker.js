const { assertMoneyRuntime } = require("./money");
const os = require("node:os");
const crypto = require("node:crypto");

const firebase = require("./firebase");
const logger = require("./logger");
const { resolveBankAccountEncryptionKey } = require("./bankAccountCrypto");
const { createWalletStore } = require("./walletStore");
const { loadWalletSeal } = require("./walletSeal");
const { createWalletVerifier } = require("./walletIntegrityVerifier");
const { createWalletIntegrityWorker } = require("./walletIntegrityWorker");
const { createDeferredProviderEvidenceWorker } = require("./walletDeferredEvidence");
const { createFundingStore } = require("./fundingStore");
const {
  createPermanentFundingAccountStore,
} = require("./permanentFundingAccountStore");
const { permanentFundingConfig } = require("./permanentFundingConfig");
const { createFcmTokenStore } = require("./fcmTokenStore");
const { createAccountDeletionStore } = require("./accountDeletionStore");
const { createAccountDeletionService } = require("./services/accountDeletionService");
const {
  createPermanentFundingAccountService,
} = require("./services/permanentFundingAccountService");
const {
  createPermanentFundingAccountReconciler,
} = require("./services/permanentFundingAccountReconciler");
const { createFlutterwaveClient } = require("./flutterwaveClient");
const { configureWithdrawalProvider } = require("./withdrawalProvider");
const { createWalletDepositReconciler } = require("./services/walletDepositReconciler");
const { createFundingReconciler } = require("./services/fundingReconciler");
const { createWalletPaymentReconciler } = require("./services/walletPaymentReconciler");
const { createWalletWithdrawalReconciler } = require("./services/walletWithdrawalReconciler");
const {
  createWalletActivityProjectionReconciler,
} = require("./services/walletActivityProjectionReconciler");
const {
  createWalletWithdrawalJobRunner,
} = require("./services/walletWithdrawalJobRunner");
const {
  createWalletWorkerRuntimeReporter,
} = require("./services/walletWorkerRuntime");
const {
  createWalletWorkerScheduler,
} = require("./services/walletWorkerScheduler");
const {
  createFundingNotificationDispatcher,
} = require("./services/fundingNotificationDispatcher");
const { toErrorLogFields } = require("./errorUtils");

function readPositiveInteger(env, key, fallback, minimum = 1) {
  const raw = env[key];
  if (raw == null || `${raw}`.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`${key} must be an integer greater than or equal to ${minimum}.`);
  }
  return parsed;
}

function readBoolean(env, key, fallback) {
  const raw = env[key];
  if (raw == null || `${raw}`.trim().length === 0) return fallback;
  return !["0", "false", "off", "no"].includes(`${raw}`.trim().toLowerCase());
}

function buildWorkerConfig(env = process.env) {
  return {
    workerId:
      `${env.WALLET_WORKER_ID ?? ""}`.trim() ||
      `${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`,
    releaseEnv: `${env.RELEASE_ENV ?? env.NODE_ENV ?? "unknown"}`.trim(),
    reconcileIntervalMs: readPositiveInteger(
      env,
      "WALLET_RECONCILE_INTERVAL_MS",
      30_000,
      1_000
    ),
    fundingReconcileIntervalMs: readPositiveInteger(
      env,
      "FUNDING_RECONCILE_INTERVAL_MS",
      5_000,
      1_000
    ),
    permanentFundingReconcileIntervalMs: readPositiveInteger(
      env,
      "PFA_RECONCILE_INTERVAL_MS",
      1_000,
      1_000
    ),
    heartbeatIntervalMs: readPositiveInteger(
      env,
      "WALLET_WORKER_HEARTBEAT_INTERVAL_MS",
      30_000,
      5_000
    ),
    errorBackoffMs: readPositiveInteger(env, "WALLET_WORKER_ERROR_BACKOFF_MS", 5_000, 1_000),
    maxErrorBackoffMs: readPositiveInteger(
      env,
      "WALLET_WORKER_MAX_ERROR_BACKOFF_MS",
      60_000,
      1_000
    ),
    pendingAgeMs: readPositiveInteger(env, "WALLET_RECONCILE_PENDING_AGE_MS", 120_000),
    abandonAfterMs: readPositiveInteger(
      env,
      "WALLET_RECONCILE_ABANDON_AFTER_MS",
      86_400_000
    ),
    batchSize: readPositiveInteger(env, "WALLET_RECONCILE_BATCH_SIZE", 25),
    concurrency: readPositiveInteger(env, "WALLET_RECONCILE_CONCURRENCY", 4),
    accountDeletionBatchSize: readPositiveInteger(env, "ACCOUNT_DELETION_BATCH_SIZE", 25),
    payoutSubmissionsPaused: readBoolean(env, "PAYOUT_SUBMISSIONS_PAUSED", false),
    ambiguousRecoveryEnabled: readBoolean(
      env,
      "PAYOUT_AMBIGUOUS_RECOVERY_ENABLED",
      false
    ),
    withdrawalJobRunnerEnabled: readBoolean(env, "WITHDRAWAL_JOB_RUNNER_ENABLED", true),
    withdrawalJobBatchSize: readPositiveInteger(env, "WITHDRAWAL_JOB_BATCH_SIZE", 25),
    withdrawalJobConcurrency: readPositiveInteger(env, "WITHDRAWAL_JOB_CONCURRENCY", 4),
    withdrawalJobLeaseMs: readPositiveInteger(env, "WITHDRAWAL_JOB_LEASE_MS", 60_000),
    withdrawalJobIdleMs: readPositiveInteger(env, "WITHDRAWAL_JOB_IDLE_MS", 1_000),
    fcmMaxDevicesPerUser: readPositiveInteger(env, "FCM_MAX_DEVICES_PER_USER", 10),
    fundingResolutionNotificationsEnabled: readBoolean(
      env,
      "FUNDING_RESOLUTION_NOTIFICATIONS_ENABLED",
      false
    ),
  };
}

function createConfiguredFlutterwave(targetLogger) {
  const hasSecret = `${process.env.FLW_SECRET_KEY ?? ""}`.trim().length > 0;
  const hasOauth =
    `${process.env.FLW_CLIENT_ID ?? ""}`.trim().length > 0 &&
    `${process.env.FLW_CLIENT_SECRET ?? ""}`.trim().length > 0;
  const base = hasSecret || hasOauth
    ? createFlutterwaveClient({
        secretKey: process.env.FLW_SECRET_KEY,
        clientId: process.env.FLW_CLIENT_ID,
        clientSecret: process.env.FLW_CLIENT_SECRET,
        transferApiBaseUrl:
          process.env.FLW_V4_API_BASE_URL ?? process.env.FLW_TRANSFER_API_BASE_URL,
        idpBaseUrl: process.env.FLW_IDP_BASE_URL,
        logger: targetLogger,
      })
    : null;
  return configureWithdrawalProvider({ flutterwave: base, env: process.env, logger: targetLogger });
}

function installSignalHandlers(onSignal) {
  let handled = false;
  const handler = (signal) => {
    if (handled) return;
    handled = true;
    onSignal(signal);
  };
  process.on("SIGTERM", handler);
  process.on("SIGINT", handler);
  return () => {
    process.off("SIGTERM", handler);
    process.off("SIGINT", handler);
  };
}

async function main() {
  assertMoneyRuntime();
  const config = buildWorkerConfig();
  if (config.withdrawalJobRunnerEnabled) resolveBankAccountEncryptionKey();

  const firestore = firebase.firestore();
  const seal = loadWalletSeal(firestore.projectId);
  const walletStore = createWalletStore({ firestore, seal });
  const fundingStore = createFundingStore({ firestore });
  const permanentFundingStore = createPermanentFundingAccountStore({
    firestore,
    wallets: walletStore,
  });
  const permanentFundingConfiguration = permanentFundingConfig(process.env);
  const fcmTokenStore = createFcmTokenStore({
    firestore,
    maxDevicesPerUser: config.fcmMaxDevicesPerUser,
  });
  const accountDeletionStore = createAccountDeletionStore({ firestore, walletStore });
  const flutterwave = createConfiguredFlutterwave(logger);
  const permanentFundingService = createPermanentFundingAccountService({
    store: permanentFundingStore,
    flutterwave,
    config: permanentFundingConfiguration,
    logger,
  });
  const accountDeletionService = createAccountDeletionService({
    accountDeletions: accountDeletionStore,
    fcmTokens: fcmTokenStore,
    auth: firebase.auth(),
    permanentFundingAccounts: permanentFundingService,
    logger,
  });

  const depositReconciler = createWalletDepositReconciler({
    wallets: walletStore,
    flutterwave,
    pendingAgeMs: config.pendingAgeMs,
    abandonAfterMs: config.abandonAfterMs,
    batchSize: config.batchSize,
    concurrency: config.concurrency,
  });
  const fundingReconciler = createFundingReconciler({
    funding: fundingStore,
    wallets: walletStore,
    flutterwave,
    workerId: config.workerId,
    batchSize: config.batchSize,
    concurrency: config.concurrency,
  });
  const permanentFundingReconciler = createPermanentFundingAccountReconciler({
    store: permanentFundingStore,
    service: permanentFundingService,
    flutterwave,
    config: permanentFundingConfiguration,
    workerId: config.workerId,
    logger,
  });
  const paymentReconciler = createWalletPaymentReconciler({
    wallets: walletStore,
    pendingAgeMs: config.pendingAgeMs,
    batchSize: config.batchSize,
  });
  const withdrawalReconciler = createWalletWithdrawalReconciler({
    wallets: walletStore,
    flutterwave,
    pendingAgeMs: config.pendingAgeMs,
    batchSize: config.batchSize,
    concurrency: config.concurrency,
    jobMode: config.withdrawalJobRunnerEnabled,
  });
  const activityReconciler = createWalletActivityProjectionReconciler({
    firestore,
    batchSize: config.batchSize,
  });
  const fundingNotificationDispatcher = createFundingNotificationDispatcher({
    firestore,
    messaging: firebase.messaging(),
    fcmTokens: fcmTokenStore,
    workerId: config.workerId,
    batchSize: config.batchSize,
    enabled: config.fundingResolutionNotificationsEnabled,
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
        submissionsPaused: config.payoutSubmissionsPaused || process.env.WALLET_SPENDING_PAUSED !== "false",
        ambiguousRecoveryEnabled: config.ambiguousRecoveryEnabled,
      })
    : null;
  const runtimeReporter = createWalletWorkerRuntimeReporter({
    firestore,
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
  });
  const integrityWorker = createWalletIntegrityWorker({
    firestore, verifier: createWalletVerifier({ firestore, seal }), seal, logger,
    batchSize: readPositiveInteger(process.env, "WALLET_INTEGRITY_BATCH_SIZE", 120),
    concurrency: readPositiveInteger(process.env, "WALLET_INTEGRITY_CONCURRENCY", 20),
    sweepSize: readPositiveInteger(process.env, "WALLET_INTEGRITY_SWEEP_SIZE", 100),
  });
  const deferredEvidence = createDeferredProviderEvidenceWorker({
    firestore, wallets: walletStore, permanentFunding: permanentFundingStore,
    fundingConfig: permanentFundingConfiguration, logger,
  });
  const scheduler = createWalletWorkerScheduler({
    reporter: runtimeReporter,
    logger,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    errorBackoffMs: config.errorBackoffMs,
    maxErrorBackoffMs: config.maxErrorBackoffMs,
    jobs: [
      {
        name: "funding",
        intervalMs: config.fundingReconcileIntervalMs,
        run: fundingReconciler,
      },
      {
        name: "permanentFunding",
        intervalMs: config.permanentFundingReconcileIntervalMs,
        run: permanentFundingReconciler,
      },
      { name: "integrity", intervalMs: 3_000, run: integrityWorker },
      { name: "integrityProviderEvidence", intervalMs: 5_000, run: deferredEvidence },
      { name: "deposits", intervalMs: config.reconcileIntervalMs, run: depositReconciler },
      { name: "payments", intervalMs: config.reconcileIntervalMs, run: paymentReconciler },
      { name: "withdrawals", intervalMs: config.reconcileIntervalMs, run: withdrawalReconciler },
      { name: "activity", intervalMs: config.reconcileIntervalMs, run: activityReconciler },
      {
        name: "fundingNotifications",
        intervalMs: config.reconcileIntervalMs,
        run: fundingNotificationDispatcher,
      },
      {
        name: "accountDeletions",
        intervalMs: config.reconcileIntervalMs,
        run: () => accountDeletionService.reconcile({ limit: config.accountDeletionBatchSize }),
      },
    ],
  });

  logger.info({
    event: "wallet_worker_started",
    workerId: config.workerId,
    releaseEnv: config.releaseEnv,
    reconcileIntervalMs: config.reconcileIntervalMs,
    fundingReconcileIntervalMs: config.fundingReconcileIntervalMs,
    permanentFundingReconcileIntervalMs:
      config.permanentFundingReconcileIntervalMs,
    withdrawalJobRunnerEnabled: config.withdrawalJobRunnerEnabled,
    fundingResolutionNotificationsEnabled:
      config.fundingResolutionNotificationsEnabled,
  });

  const removeSignalHandlers = installSignalHandlers((signal) => {
    logger.info({ event: "wallet_worker_stop_requested", workerId: config.workerId, signal });
    void runtimeReporter.markStopRequested().catch(() => {});
    scheduler.requestStop();
    withdrawalJobRunner?.requestStop();
  });

  try {
    await Promise.all([
      scheduler.run(),
      ...(withdrawalJobRunner ? [withdrawalJobRunner.run()] : []),
    ]);
  } finally {
    scheduler.requestStop();
    withdrawalJobRunner?.requestStop();
    removeSignalHandlers();
  }
}

if (require.main === module) {
  main().catch((error) => {
    logger.error({ event: "wallet_worker_bootstrap_failed", ...toErrorLogFields(error) });
    process.exitCode = 1;
  });
}

module.exports = {
  buildWorkerConfig,
  createConfiguredFlutterwave,
  installSignalHandlers,
  main,
  readBoolean,
  readPositiveInteger,
};
