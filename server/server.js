const express = require("express");
const { rateLimit } = require("express-rate-limit");

const accountController = require("./accountController");
const walletController = require("./walletController");
const fundingController = require("./fundingController");
const permanentFundingAccountController = require("./permanentFundingAccountController");
const manualPayoutController = require("./manualPayoutController");
const fcmTokenController = require("./fcmTokenController");
const firebase = require("./firebase");
const {
  requireVerifiedToken,
  requireRevocationCheckedToken,
} = require("./authMiddleware");
const {
  requireAuthenticated,
  requireAdmin,
  requireStudent,
  requireRider,
} = require("./authz");
const { createHealthHandler, createProcessHealthHandler } = require("./healthService");
const { toErrorLogFields } = require("./errorUtils");
const logger = require("./logger");
const { createWalletStore } = require("./walletStore");
const { createFundingStore } = require("./fundingStore");
const {
  createPermanentFundingAccountStore,
} = require("./permanentFundingAccountStore");
const { permanentFundingConfig } = require("./permanentFundingConfig");
const { createManualPayoutStore } = require("./manualPayoutStore");
const { createFcmTokenStore } = require("./fcmTokenStore");
const { createAccountDeletionStore } = require("./accountDeletionStore");
const { createAccountDeletionService } = require("./services/accountDeletionService");
const {
  createPermanentFundingAccountService,
} = require("./services/permanentFundingAccountService");
const { createFlutterwaveClient } = require("./flutterwaveClient");
const { configureWithdrawalProvider } = require("./withdrawalProvider");
const { apiObservability } = require("./services/apiObservability");
const { createRequestObservabilityMiddleware } = require("./services/requestObservability");
const { createFirestoreDriverDirectory } = require("./services/driverDirectory");

const ONE_MINUTE_MS = 60_000;

function isPublicRoutePath(path) {
  return (
    path === "/health" ||
    path === "/health/deep" ||
    path === "/payments/flutterwave/redirect" ||
    path === "/webhooks/flutterwave"
  );
}

function ipKeyGenerator(req) {
  const ip = typeof req.ip === "string" ? req.ip.trim() : "";
  return ip.length > 0 ? ip : "unknown";
}

function userOrIpKeyGenerator(req) {
  const uid = typeof req.user?.uid === "string" ? req.user.uid.trim() : "";
  return uid.length > 0 ? `uid:${uid}` : `ip:${ipKeyGenerator(req)}`;
}

function createRateLimiter({ max, keyGenerator }) {
  return rateLimit({
    windowMs: ONE_MINUTE_MS,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS",
    keyGenerator,
  });
}

function createConfiguredFlutterwave(targetLogger, env = process.env) {
  const hasSecret = `${env.FLW_SECRET_KEY ?? ""}`.trim().length > 0;
  const hasOauth =
    `${env.FLW_CLIENT_ID ?? ""}`.trim().length > 0 &&
    `${env.FLW_CLIENT_SECRET ?? ""}`.trim().length > 0;
  const base = hasSecret || hasOauth
    ? createFlutterwaveClient({
        secretKey: env.FLW_SECRET_KEY,
        clientId: env.FLW_CLIENT_ID,
        clientSecret: env.FLW_CLIENT_SECRET,
        transferApiBaseUrl:
          env.FLW_V4_API_BASE_URL ?? env.FLW_TRANSFER_API_BASE_URL,
        idpBaseUrl: env.FLW_IDP_BASE_URL,
        logger: targetLogger,
      })
    : null;
  return configureWithdrawalProvider({ flutterwave: base, env, logger: targetLogger });
}

function createApp({
  firestore = firebase.firestore(),
  auth = firebase.auth(),
  flutterwave = createConfiguredFlutterwave(logger),
  targetLogger = logger,
  env = process.env,
} = {}) {
  const walletStore = createWalletStore({ firestore });
  const fundingStore = createFundingStore({ firestore });
  const permanentFundingStore = createPermanentFundingAccountStore({
    firestore,
    wallets: walletStore,
  });
  const permanentFundingConfiguration = permanentFundingConfig(env);
  const permanentFundingService = createPermanentFundingAccountService({
    store: permanentFundingStore,
    flutterwave,
    config: permanentFundingConfiguration,
    logger: targetLogger,
  });
  const manualPayoutStore = createManualPayoutStore({ firestore });
  const driverDirectory = createFirestoreDriverDirectory({ firestore });
  const fcmTokenStore = createFcmTokenStore({
    firestore,
    maxDevicesPerUser: env.FCM_MAX_DEVICES_PER_USER,
  });
  const accountDeletionStore = createAccountDeletionStore({ firestore });
  const accountDeletionService = createAccountDeletionService({
    accountDeletions: accountDeletionStore,
    fcmTokens: fcmTokenStore,
    auth,
    permanentFundingAccounts: permanentFundingService,
    logger: targetLogger,
  });
  const app = express();
  app.set("trust proxy", true);

  const publicReadLimiter = createRateLimiter({ max: 300, keyGenerator: ipKeyGenerator });
  const publicWriteLimiter = createRateLimiter({ max: 120, keyGenerator: ipKeyGenerator });
  const authReadLimiter = createRateLimiter({ max: 120, keyGenerator: userOrIpKeyGenerator });
  const authWriteLimiter = createRateLimiter({ max: 60, keyGenerator: userOrIpKeyGenerator });
  const walletPinSetupLimiter = createRateLimiter({ max: 5, keyGenerator: userOrIpKeyGenerator });
  const walletPayDriverLimiter = createRateLimiter({ max: 10, keyGenerator: userOrIpKeyGenerator });
  const depositInitiateLimiter = createRateLimiter({ max: 5, keyGenerator: userOrIpKeyGenerator });
  const depositVerifyLimiter = createRateLimiter({ max: 10, keyGenerator: userOrIpKeyGenerator });

  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buffer) => {
        req.rawBody = buffer.toString("utf8");
      },
    })
  );
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    res.header(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Uniride-Withdrawal-Protocol"
    );
    if (req.method === "OPTIONS") return res.sendStatus(204);
    return next();
  });
  app.use(
    createRequestObservabilityMiddleware({
      logger: targetLogger,
      releaseEnv: env.RELEASE_ENV,
    })
  );

  app.get(
    "/health",
    publicReadLimiter,
    createProcessHealthHandler({ releaseEnv: env.RELEASE_ENV })
  );
  app.get(
    "/health/deep",
    publicReadLimiter,
    createHealthHandler({
      firestore,
      wallets: walletStore,
      apiObservability,
      logger: targetLogger,
      withdrawalsEnabled: `${env.WITHDRAWALS_ENABLED ?? "true"}`.toLowerCase() !== "false",
      permanentFunding: {
        requestedActivationEnabled:
          permanentFundingConfiguration.requestedActivationEnabled,
        activationEnabled: permanentFundingConfiguration.activationEnabled,
        limitsReady: permanentFundingConfiguration.limitsReady,
        identityClaimsReady:
          permanentFundingConfiguration.identityClaimsReady,
        providerConfigured:
          typeof flutterwave?.createV4Customer === "function" &&
          typeof flutterwave?.createStaticVirtualAccount === "function",
        oauthConfigured:
          `${env.FLW_CLIENT_ID ?? ""}`.trim().length > 0 &&
          `${env.FLW_CLIENT_SECRET ?? ""}`.trim().length > 0,
      },
    })
  );
  app.get(
    "/payments/flutterwave/redirect",
    publicReadLimiter,
    walletController.handleFlutterwaveDepositRedirect({ logger: targetLogger })
  );
  app.post(
    "/webhooks/flutterwave",
    walletController.handleFlutterwaveDepositWebhook({
      wallets: walletStore,
      funding: fundingStore,
      permanentFunding: permanentFundingStore,
      flutterwave,
      logger: targetLogger,
    })
  );

  app.get(
    "/admin/wallet-summary",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminWalletFinancialSummary({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/deposits",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminDeposits({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/deposits/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminDeposit({
      wallets: walletStore,
      funding: fundingStore,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/deposits/:id/reverify",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reverifyAdminDeposit({
      wallets: walletStore,
      funding: fundingStore,
      flutterwave,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/deposits/:id/resolve-review",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    fundingController.resolveFundingReviewNoPayment({
      funding: fundingStore,
      wallets: walletStore,
      flutterwave,
      logger: targetLogger,
    })
  );
  app.get(
    "/admin/permanent-funding/deposits/review",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    permanentFundingAccountController.listPermanentFundingReviews({
      store: permanentFundingStore,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/permanent-funding/deposits/:chargeId/approve",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    permanentFundingAccountController.approvePermanentFundingReview({
      store: permanentFundingStore,
      config: permanentFundingConfiguration,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/permanent-funding/accounts/:uid/suspend",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    permanentFundingAccountController.suspendPermanentFundingAccount({
      service: permanentFundingService,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/permanent-funding/accounts/:uid/replace",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    permanentFundingAccountController.replacePermanentFundingAccount({
      service: permanentFundingService,
      logger: targetLogger,
    })
  );
  app.get(
    "/admin/payments",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminPayments({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/payments/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminPayment({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/admin/payments/:id/reconcile",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reconcileAdminPayment({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/manual-payout-candidates",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    manualPayoutController.listCandidates({
      driverDirectory,
      wallets: walletStore,
      manualPayouts: manualPayoutStore,
      logger: targetLogger,
    })
  );
  app.get(
    "/admin/payout-banks",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listBanks({ flutterwave, logger: targetLogger })
  );
  app.post(
    "/admin/drivers/:driverId/bank-account",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.saveAdminDriverBankAccount({
      wallets: walletStore,
      flutterwave,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/manual-payout-intents",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    manualPayoutController.startIntent({
      wallets: walletStore,
      manualPayouts: manualPayoutStore,
      logger: targetLogger,
    })
  );
  app.get(
    "/admin/manual-payout-intents/:id",
    requireRevocationCheckedToken,
    authReadLimiter,
    requireAdmin,
    manualPayoutController.getIntent({
      wallets: walletStore,
      manualPayouts: manualPayoutStore,
      logger: targetLogger,
    })
  );
  app.post(
    "/admin/manual-payout-intents/:id/confirm",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    manualPayoutController.confirmIntent({ manualPayouts: manualPayoutStore, logger: targetLogger })
  );
  app.post(
    "/admin/manual-payout-intents/:id/cancel",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    manualPayoutController.cancelIntent({ manualPayouts: manualPayoutStore, logger: targetLogger })
  );
  app.get(
    "/admin/withdrawals",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminWithdrawals({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/withdrawals/health",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminWithdrawalHealth({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/admin/withdrawals/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminWithdrawal({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/admin/withdrawals/:id/retry",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.retryAdminWithdrawal({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.post(
    "/admin/withdrawals/:id/mark-review",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.markAdminWithdrawalReview({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/admin/withdrawals/:id/reverify",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reverifyAdminWithdrawal({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.post(
    "/admin/withdrawals/:id/return-funds",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.returnAdminWithdrawalFunds({ wallets: walletStore, flutterwave, logger: targetLogger })
  );

  app.use((req, res, next) => {
    if (isPublicRoutePath(req.path)) return next();
    return requireVerifiedToken(req, res, next);
  });

  app.post(
    "/fcm-tokens",
    authWriteLimiter,
    requireAuthenticated,
    fcmTokenController.registerFcmToken({ fcmTokens: fcmTokenStore, logger: targetLogger })
  );
  app.delete(
    "/fcm-tokens",
    authWriteLimiter,
    requireAuthenticated,
    fcmTokenController.unregisterFcmToken({ fcmTokens: fcmTokenStore, logger: targetLogger })
  );
  app.get(
    "/wallet/me",
    authReadLimiter,
    requireAuthenticated,
    walletController.getWallet({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/wallet/permanent-funding-account",
    authReadLimiter,
    requireStudent,
    permanentFundingAccountController.getPermanentFundingAccount({
      store: permanentFundingStore,
      wallets: walletStore,
      config: permanentFundingConfiguration,
      logger: targetLogger,
    })
  );
  app.post(
    "/wallet/permanent-funding-account/activate",
    depositInitiateLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    permanentFundingAccountController.activatePermanentFundingAccount({
      store: permanentFundingStore,
      service: permanentFundingService,
      config: permanentFundingConfiguration,
      logger: targetLogger,
    })
  );
  app.post(
    "/wallet/funding/intents",
    depositInitiateLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    fundingController.initiateFunding({
      funding: fundingStore,
      wallets: walletStore,
      flutterwave,
      logger: targetLogger,
      env,
    })
  );
  app.get(
    "/wallet/funding/intents",
    authReadLimiter,
    requireStudent,
    fundingController.listFundingIntents({ funding: fundingStore, logger: targetLogger })
  );
  app.get(
    "/wallet/funding/recovery",
    authReadLimiter,
    requireStudent,
    fundingController.getFundingRecovery({ funding: fundingStore, logger: targetLogger })
  );
  app.get(
    "/wallet/funding/intents/:intentId",
    authReadLimiter,
    requireStudent,
    fundingController.getFundingIntent({ funding: fundingStore, logger: targetLogger })
  );
  app.post(
    "/wallet/funding/intents/:intentId/check",
    depositVerifyLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    fundingController.checkFundingIntent({
      funding: fundingStore,
      wallets: walletStore,
      flutterwave,
      logger: targetLogger,
    })
  );
  app.post(
    "/wallet/funding/intents/:intentId/acknowledge",
    authWriteLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    fundingController.acknowledgeFundingIntent({
      funding: fundingStore,
      logger: targetLogger,
    })
  );
  app.post(
    "/wallet/deposit/initiate",
    depositInitiateLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    walletController.initiateDeposit({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.post(
    "/wallet/deposit/verify",
    depositVerifyLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    walletController.verifyDeposit({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.get(
    "/banks/ng",
    authReadLimiter,
    requireRider,
    walletController.listBanks({ flutterwave, logger: targetLogger })
  );
  app.post(
    "/drivers/bank-accounts/resolve",
    authWriteLimiter,
    requireRider,
    walletController.resolveDriverBankAccount({ flutterwave, logger: targetLogger })
  );
  app.post(
    "/drivers/bank-accounts",
    authWriteLimiter,
    requireRider,
    walletController.createDriverBankAccount({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.get(
    "/drivers/bank-accounts",
    authReadLimiter,
    requireRider,
    walletController.listDriverBankAccounts({ wallets: walletStore, logger: targetLogger })
  );
  app.delete(
    "/drivers/bank-accounts/:id",
    authWriteLimiter,
    requireRider,
    walletController.deleteDriverBankAccount({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/wallet/withdrawals/request",
    authWriteLimiter,
    requireRevocationCheckedToken,
    requireRider,
    walletController.requestWithdrawal({ wallets: walletStore, flutterwave, logger: targetLogger })
  );
  app.get(
    "/wallet/withdrawals",
    authReadLimiter,
    requireRider,
    walletController.listWithdrawals({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/wallet/withdrawals/quote",
    authReadLimiter,
    requireRider,
    walletController.quoteWithdrawalRequest({ logger: targetLogger })
  );
  app.get(
    "/wallet/withdrawals/status/:clientRequestId",
    authReadLimiter,
    requireRider,
    walletController.getWithdrawalStatus({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/wallet/withdrawals/:id",
    authReadLimiter,
    requireRider,
    walletController.getWithdrawal({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/payments/driver-profile/:driverId",
    authReadLimiter,
    requireStudent,
    walletController.getDriverPaymentProfile({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/wallet/pin/status",
    authReadLimiter,
    requireAuthenticated,
    walletController.getWalletPinStatus({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/wallet/pay-driver/status/:clientRequestId",
    authReadLimiter,
    requireStudent,
    walletController.getPayDriverStatus({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/wallet/pay-driver/status/:clientRequestId/cancel",
    walletPayDriverLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    walletController.getPayDriverStatus({ wallets: walletStore, logger: targetLogger, close: true })
  );
  app.post(
    "/wallet/pin/setup",
    walletPinSetupLimiter,
    requireAuthenticated,
    walletController.setupWalletPin({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/wallet/pay-driver",
    walletPayDriverLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    walletController.payDriver({ wallets: walletStore, logger: targetLogger })
  );
  app.get(
    "/payments/driver-qr/me",
    authReadLimiter,
    requireRider,
    walletController.getDriverQrProfile({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/payments/driver-qr/generate",
    authWriteLimiter,
    requireRider,
    walletController.generateDriverQrProfile({ wallets: walletStore, logger: targetLogger })
  );
  app.post(
    "/account/delete",
    authWriteLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    accountController.deleteAccount({ accountDeletionService, logger: targetLogger })
  );

  app.use((_req, res) => res.status(404).json({ error: "Not found." }));
  return app;
}

async function main() {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    logger.info({ event: "server_started", port, storage: "firestore" });
  });
  let closing = false;
  const close = (signal) => {
    if (closing) return;
    closing = true;
    logger.info({ event: "server_stop_requested", signal });
    server.close(() => {
      logger.info({ event: "server_stopped" });
    });
  };
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}

if (require.main === module) {
  main().catch((error) => {
    logger.error({ event: "server_bootstrap_failed", ...toErrorLogFields(error) });
    process.exitCode = 1;
  });
}

module.exports = {
  createApp,
  createConfiguredFlutterwave,
  createRateLimiter,
  ipKeyGenerator,
  isPublicRoutePath,
  main,
  userOrIpKeyGenerator,
};
