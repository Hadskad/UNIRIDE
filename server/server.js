const express = require("express");
const { rateLimit } = require("express-rate-limit");

const rideController = require("./rideController");
const accountController = require("./accountController");
const billingController = require("./billingController");
const adminController = require("./adminController");
const walletController = require("./walletController");
const manualPayoutController = require("./manualPayoutController");
const driverController = require("./driverController");
const driverEfficiencyController = require("./driverEfficiencyController");
const sharedScheduledMetricsController = require("./sharedScheduledMetricsController");
const pickupController = require("./pickupController");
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
const {
  createHealthHandler,
  createProcessHealthHandler,
} = require("./healthService");
const { toErrorLogFields } = require("./errorUtils");
const logger = require("./logger");
const notificationService = require("./notificationService");
const { readHybridFlags, shouldRunLegacySideEffects } = require("./hybridFlags");
const { createStores } = require("./storage");
const { createWalletStore } = require("./walletStore");
const { createManualPayoutStore } = require("./manualPayoutStore");
const { createFlutterwaveClient } = require("./flutterwaveClient");
const { configureWithdrawalProvider } = require("./withdrawalProvider");
const { createRealtimePublisher } = require("./services/realtimePublisher");
const { apiObservability } = require("./services/apiObservability");
const { createRequestObservabilityMiddleware } = require("./services/requestObservability");
const { createFirestoreDriverDirectory } = require("./services/driverDirectory");
const {
  createSharedScheduledPolicyReader,
} = require("./services/sharedScheduledPolicy");

const ONE_MINUTE_MS = 60 * 1000;

function isPublicRoutePath(path) {
  return (
    path === "/health" ||
    path === "/health/deep" ||
    path === "/ride-config" ||
    path === "/billing/flutterwave-webhook" ||
    path === "/billing/flutterwave-return" ||
    path === "/payments/flutterwave/redirect" ||
    path === "/webhooks/flutterwave" ||
    path === "/admin/rides" ||
    path === "/admin/drivers" ||
    path.startsWith("/admin/rides/") ||
    path.startsWith("/admin/test/rides/")
  );
}

function ipKeyGenerator(req) {
  const ip = typeof req.ip === "string" ? req.ip.trim() : "";
  return ip.length > 0 ? ip : "unknown";
}

function userOrIpKeyGenerator(req) {
  const uid = typeof req.user?.uid === "string" ? req.user.uid.trim() : "";
  if (uid.length > 0) return `uid:${uid}`;
  return `ip:${ipKeyGenerator(req)}`;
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

async function main() {
  const { mode, stores } = await createStores({ logger });
  const firestore = firebase.firestore();
  const walletStore = createWalletStore({ firestore });
  const manualPayoutStore = createManualPayoutStore({ firestore });
  const driverDirectory = createFirestoreDriverDirectory({ firestore });
  const hybridFlags = readHybridFlags();
  const sharedScheduledPolicyReader = createSharedScheduledPolicyReader({
    configStore: stores.entitlements,
  });
  const realtimePublisher = await createRealtimePublisher({
    supabaseUrl: process.env.SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    logger,
    enabled:
      hybridFlags.broadcastPublishEnabled &&
      hybridFlags.rideStateRealtimeServerEnabled,
  });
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
  const stopRideNotificationSweep = shouldRunLegacySideEffects(hybridFlags)
    ? notificationService.startRideRequestNotificationSweep({
        rides: stores.rides,
        rideNotifications: stores.rideNotifications,
        driverLocations: stores.driverLocations,
        fcmTokens: stores.fcmTokens,
        logger,
      })
    : () => {};

  const app = express();
  app.set("trust proxy", true);

  const publicReadLimiter = createRateLimiter({
    max: 300,
    keyGenerator: ipKeyGenerator,
  });
  const publicWriteLimiter = createRateLimiter({
    max: 120,
    keyGenerator: ipKeyGenerator,
  });
  const authReadLimiter = createRateLimiter({
    max: 120,
    keyGenerator: userOrIpKeyGenerator,
  });
  const authWriteLimiter = createRateLimiter({
    max: 60,
    keyGenerator: userOrIpKeyGenerator,
  });
  const walletPinSetupLimiter = createRateLimiter({
    max: 5,
    keyGenerator: userOrIpKeyGenerator,
  });
  const walletPayDriverLimiter = createRateLimiter({
    max: 10,
    keyGenerator: userOrIpKeyGenerator,
  });
  const depositInitiateLimiter = createRateLimiter({
    max: 5,
    keyGenerator: userOrIpKeyGenerator,
  });
  const depositVerifyLimiter = createRateLimiter({
    max: 10,
    keyGenerator: userOrIpKeyGenerator,
  });
  const rideStatusLimiter = createRateLimiter({
    max: 120,
    keyGenerator: userOrIpKeyGenerator,
  });
  const availableRidesLimiter = createRateLimiter({
    max: 120,
    keyGenerator: userOrIpKeyGenerator,
  });
  const driverLocationLimiter = createRateLimiter({
    max: 240,
    keyGenerator: userOrIpKeyGenerator,
  });

  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      },
    })
  );

  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.header(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Uniride-Withdrawal-Protocol"
    );
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.use(
    createRequestObservabilityMiddleware({
      logger,
      releaseEnv: process.env.RELEASE_ENV,
    })
  );

  app.get(
    "/health",
    publicReadLimiter,
    createProcessHealthHandler({
      mode,
    })
  );
  app.get(
    "/health/deep",
    publicReadLimiter,
    createHealthHandler({
      stores,
      mode,
      hybridFlags,
      logger,
    })
  );
  app.get(
    "/ride-config",
    publicReadLimiter,
    rideController.getRideConfig({
      entitlements: stores.entitlements,
      policyReader: sharedScheduledPolicyReader,
    })
  );

  app.post(
    "/billing/flutterwave-webhook",
    publicWriteLimiter,
    billingController.handleFlutterwaveWebhook({
      billingEvents: stores.billingEvents,
      logger,
    })
  );
  app.get(
    "/billing/flutterwave-return",
    publicReadLimiter,
    billingController.handleFlutterwaveReturn()
  );
  app.get(
    "/payments/flutterwave/redirect",
    publicReadLimiter,
    walletController.handleFlutterwaveDepositRedirect({ logger })
  );
  app.post(
    "/webhooks/flutterwave",
    walletController.handleFlutterwaveDepositWebhook({
      wallets: walletStore,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/admin/rides",
    publicReadLimiter,
    adminController.listAdminRides({
      rides: stores.rides,
      logger,
    })
  );
  app.get(
    "/admin/drivers",
    publicReadLimiter,
    adminController.listAdminDrivers({
      driverLocations: stores.driverLocations,
      logger,
    })
  );
  app.get(
    "/admin/driver-efficiency",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    driverEfficiencyController.listAdminDriverEfficiency({
      driverDirectory,
      driverEfficiency: stores.driverEfficiency,
      logger,
    })
  );
  app.get(
    "/admin/shared-scheduled-metrics",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    sharedScheduledMetricsController.getAdminSharedScheduledMetrics({
      sharedScheduledMetrics: stores.sharedScheduledMetrics,
      logger,
    })
  );  app.get(
    "/admin/wallet-summary",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminWalletFinancialSummary({
      wallets: walletStore,
      logger,
    })
  );
  app.get(
    "/admin/deposits",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminDeposits({
      wallets: walletStore,
      logger,
    })
  );
  app.get(
    "/admin/deposits/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminDeposit({
      wallets: walletStore,
      logger,
    })
  );
  app.post(
    "/admin/deposits/:id/reverify",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reverifyAdminDeposit({
      wallets: walletStore,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/admin/payments",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminPayments({
      wallets: walletStore,
      logger,
    })
  );
  app.get(
    "/admin/payments/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminPayment({
      wallets: walletStore,
      logger,
    })
  );
  app.post(
    "/admin/payments/:id/reconcile",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reconcileAdminPayment({
      wallets: walletStore,
      logger,
    })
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
      logger,
    })
  );
  app.get(
    "/admin/payout-banks",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listBanks({ flutterwave, logger })
  );
  app.post(
    "/admin/drivers/:driverId/bank-account",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.saveAdminDriverBankAccount({
      wallets: walletStore,
      flutterwave,
      logger,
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
      logger,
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
      logger,
    })
  );
  app.post(
    "/admin/manual-payout-intents/:id/confirm",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    manualPayoutController.confirmIntent({
      manualPayouts: manualPayoutStore,
      logger,
    })
  );
  app.post(
    "/admin/manual-payout-intents/:id/cancel",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    manualPayoutController.cancelIntent({
      manualPayouts: manualPayoutStore,
      logger,
    })
  );
  app.get(
    "/admin/withdrawals",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.listAdminWithdrawals({
      wallets: walletStore,
      logger,
    })
  );
  app.get(
    "/admin/withdrawals/:id",
    requireVerifiedToken,
    authReadLimiter,
    requireAdmin,
    walletController.getAdminWithdrawal({
      wallets: walletStore,
      logger,
    })
  );
  app.post(
    "/admin/withdrawals/:id/retry",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.retryAdminWithdrawal({
      wallets: walletStore,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/admin/withdrawals/:id/mark-review",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.markAdminWithdrawalReview({
      wallets: walletStore,
      logger,
    })
  );
  app.post(
    "/admin/withdrawals/:id/reverify",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.reverifyAdminWithdrawal({
      wallets: walletStore,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/admin/withdrawals/:id/return-funds",
    requireRevocationCheckedToken,
    authWriteLimiter,
    requireAdmin,
    walletController.returnAdminWithdrawalFunds({
      wallets: walletStore,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/admin/rides/:rideId/status",
    publicWriteLimiter,
    adminController.updateAdminRideStatus({
      rides: stores.rides,
      workflow: stores.workflow,
      ridePassengers: stores.ridePassengers,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
    })
  );
  app.post(
    "/admin/test/rides/:rideId/scheduled-phase",
    publicWriteLimiter,
    adminController.advanceAdminScheduledRidePhase({
      rides: stores.rides,
      workflow: stores.workflow,
      logger,
    })
  );
  app.post(
    "/admin/test/rides/:rideId/real-dispatch",
    publicWriteLimiter,
    adminController.openAdminScheduledRealDispatch({
      rides: stores.rides,
      workflow: stores.workflow,
      driverLocations: stores.driverLocations,
      driverDirectory,
      logger,
      realtimePublisher,
    })
  );
  app.get(
    "/admin/test/notifications/scheduled",
    publicReadLimiter,
    adminController.inspectAdminScheduledNotification({
      workflow: stores.workflow,
      fcmTokens: stores.fcmTokens,
      logger,
    })
  );
  app.get(
    "/admin/test/notifications/driver-offer",
    publicReadLimiter,
    adminController.inspectAdminDriverOfferNotification({
      workflow: stores.workflow,
      fcmTokens: stores.fcmTokens,
      logger,
    })
  );

  app.use((req, res, next) => {
    if (isPublicRoutePath(req.path)) {
      return next();
    }
    return requireVerifiedToken(req, res, next);
  });

  app.post(
    "/fcm-tokens",
    authWriteLimiter,
    requireAuthenticated,
    fcmTokenController.registerFcmToken({
      fcmTokens: stores.fcmTokens,
      notificationAttempts: stores.workflow.notificationAttempts,
      logger,
    })
  );
  app.delete(
    '/fcm-tokens',
    authWriteLimiter,
    requireAuthenticated,
    fcmTokenController.unregisterFcmToken({
      fcmTokens: stores.fcmTokens,
      logger,
    })
  );

  app.get(
    "/wallet/me",
    authReadLimiter,
    requireAuthenticated,
    walletController.getWallet({ wallets: walletStore, logger })
  );
  app.post(
    "/wallet/deposit/initiate",
    depositInitiateLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    walletController.initiateDeposit({ wallets: walletStore, flutterwave, logger })
  );
  app.post(
    "/wallet/deposit/verify",
    depositVerifyLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    walletController.verifyDeposit({ wallets: walletStore, flutterwave, logger })
  );
  app.get(
    "/banks/ng",
    authReadLimiter,
    requireRider,
    walletController.listBanks({ flutterwave, logger })
  );
  app.post(
    "/drivers/bank-accounts/resolve",
    authWriteLimiter,
    requireRider,
    walletController.resolveDriverBankAccount({ flutterwave, logger })
  );
  app.post(
    "/drivers/bank-accounts",
    authWriteLimiter,
    requireRider,
    walletController.createDriverBankAccount({ wallets: walletStore, flutterwave, logger })
  );
  app.get(
    "/drivers/bank-accounts",
    authReadLimiter,
    requireRider,
    walletController.listDriverBankAccounts({ wallets: walletStore, logger })
  );
  app.delete(
    "/drivers/bank-accounts/:id",
    authWriteLimiter,
    requireRider,
    walletController.deleteDriverBankAccount({ wallets: walletStore, logger })
  );
  app.post(
    "/wallet/withdrawals/request",
    authWriteLimiter,
    requireRevocationCheckedToken,
    requireRider,
    walletController.requestWithdrawal({ wallets: walletStore, flutterwave, logger })
  );
  app.get(
    "/wallet/withdrawals",
    authReadLimiter,
    requireRider,
    walletController.listWithdrawals({ wallets: walletStore, logger })
  );
  app.get(
    "/wallet/withdrawals/quote",
    authReadLimiter,
    requireRider,
    walletController.quoteWithdrawalRequest({ logger })
  );
  app.get(
    "/wallet/withdrawals/status/:clientRequestId",
    authReadLimiter,
    requireRider,
    walletController.getWithdrawalStatus({ wallets: walletStore, logger })
  );
  app.get(
    "/wallet/withdrawals/:id",
    authReadLimiter,
    requireRider,
    walletController.getWithdrawal({ wallets: walletStore, logger })
  );
  app.get(
    "/payments/driver-profile/code/:paymentCode",
    authReadLimiter,
    requireAuthenticated,
    walletController.getDriverPaymentProfileByCode({ wallets: walletStore, logger })
  );
  app.get(
    "/payments/driver-profile/:driverId",
    authReadLimiter,
    requireAuthenticated,
    walletController.getDriverPaymentProfile({ wallets: walletStore, logger })
  );
  app.get(
    "/wallet/pin/status",
    authReadLimiter,
    requireAuthenticated,
    walletController.getWalletPinStatus({ wallets: walletStore, logger })
  );
  app.get(
    "/wallet/pay-driver/status/:clientRequestId",
    authReadLimiter,
    requireStudent,
    walletController.getPayDriverStatus({ wallets: walletStore, logger })
  );
  app.post(
    "/wallet/pay-driver/quote",
    authReadLimiter,
    requireStudent,
    walletController.quotePayDriver({
      wallets: walletStore,
      rides: stores.rides,
      logger,
    })
  );
  app.post(
    "/wallet/pin/setup",
    walletPinSetupLimiter,
    requireAuthenticated,
    walletController.setupWalletPin({ wallets: walletStore, logger })
  );
  app.post(
    "/wallet/pay-driver",
    walletPayDriverLimiter,
    requireRevocationCheckedToken,
    requireStudent,
    walletController.payDriver({
      wallets: walletStore,
      rides: stores.rides,
      logger,
    })
  );
  app.get(
    "/payments/driver-qr/me",
    authReadLimiter,
    requireRider,
    walletController.getDriverQrProfile({ wallets: walletStore, logger })
  );
  app.post(
    "/payments/driver-qr/generate",
    authWriteLimiter,
    requireRider,
    walletController.generateDriverQrProfile({ wallets: walletStore, logger })
  );

  app.post(
    "/ride-requests",
    authWriteLimiter,
    requireStudent,
    rideController.createRideRequest({
      rides: stores.rides,
      workflow: stores.workflow,
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      rideNotifications: stores.rideNotifications,
      fcmTokens: stores.fcmTokens,
      entitlements: stores.entitlements,
      policyReader: sharedScheduledPolicyReader,
      hybridFlags,
    })
  );
  app.get(
    "/rides/current",
    rideStatusLimiter,
    requireStudent,
    rideController.getCurrentRide({
      rides: stores.rides,
      driverLocations: stores.driverLocations,
    })
  );
  app.get(
    "/rides/current-or-latest-scheduled",
    rideStatusLimiter,
    requireStudent,
    rideController.getCurrentOrLatestScheduledRide({
      rides: stores.rides,
      driverLocations: stores.driverLocations,
    })
  );
  app.get(
    "/rides/current-driver",
    rideStatusLimiter,
    requireRider,
    rideController.getCurrentDriverRide({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      driverLocations: stores.driverLocations,
    })
  );
  app.get(
    "/rides/current-driver/accepted",
    rideStatusLimiter,
    requireRider,
    rideController.getCurrentDriverAcceptedRides({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      driverLocations: stores.driverLocations,
    })
  );
  app.post(
    "/account/delete",
    authWriteLimiter,
    requireRevocationCheckedToken,
    requireAuthenticated,
    accountController.deleteAccount({
      fcmTokens: stores.fcmTokens,
      driverLocations: stores.driverLocations,
      subscriptions: stores.subscriptions,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/ride-status/:rideId",
    rideStatusLimiter,
    requireAuthenticated,
    rideController.getRideStatus({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      rideNotifications: stores.rideNotifications,
      workflow: stores.workflow,
      hybridFlags,
      driverLocations: stores.driverLocations,
    })
  );
  app.post(
    "/rides/:rideId/cancel-shared-seat",
    authWriteLimiter,
    requireStudent,
    rideController.cancelSharedSeat({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      workflow: stores.workflow,
      logger,
    })
  );
  app.post(
    "/rides/:rideId/switch-to-private",
    authWriteLimiter,
    requireStudent,
    rideController.switchSharedSeatToPrivate({
      rides: stores.rides,
      workflow: stores.workflow,
      logger,
    })
  );
  app.post(
    "/rides/:rideId/mark-student-no-show",
    authWriteLimiter,
    requireRider,
    rideController.markStudentNoShow({
      rides: stores.rides,
      workflow: stores.workflow,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
    })
  );

  app.post(
    "/accept-ride",
    authWriteLimiter,
    requireRider,
    rideController.acceptRide({
      rides: stores.rides,
      workflow: stores.workflow,
      ridePassengers: stores.ridePassengers,
      routeFares: stores.routeFares,
      driverLocations: stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
    })
  );
  app.post(
    "/ride-status-update",
    authWriteLimiter,
    requireAuthenticated,
    rideController.updateRideStatus({
      rides: stores.rides,
      workflow: stores.workflow,
      ridePassengers: stores.ridePassengers,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
    })
  );

  app.post(
    "/driver-location",
    driverLocationLimiter,
    requireRider,
    driverController.postDriverLocation({
      driverLocations: stores.driverLocations,
      rides: stores.rides,
      workflow: stores.workflow,
      rideNotifications: stores.rideNotifications,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
      realtimePublisher,
    })
  );
  app.get(
    "/available-rides",
    availableRidesLimiter,
    requireRider,
    driverController.getAvailableRides({
      rides: stores.rides,
      workflow: stores.workflow,
      hybridFlags,
      logger,
    })
  );

  app.post(
    "/pickup-points",
    authWriteLimiter,
    requireAuthenticated,
    pickupController.postPickupPoint({ pickupPoints: stores.pickupPoints, logger })
  );
  app.get(
    "/pickup-points",
    authReadLimiter,
    requireAuthenticated,
    pickupController.getPickupPoints({ pickupPoints: stores.pickupPoints })
  );
  app.get(
    "/managed-locations",
    authReadLimiter,
    requireAuthenticated,
    pickupController.getManagedLocations({ managedLocations: stores.managedLocations })
  );

  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    logger.info({ event: "server_started", port, storage: mode, flagState: hybridFlags });
  });

  const close = () => {
    try {
      stopRideNotificationSweep?.();
    } catch (_) {}
    try {
      stores?.close?.();
    } catch (_) {}
    try {
      server.close(() => process.exit(0));
    } catch (_) {
      process.exit(0);
    }
  };

  process.on("SIGTERM", close);
  process.on("SIGINT", close);
}

main().catch((e) => {
  logger.error({ event: "server_bootstrap_failed", ...toErrorLogFields(e) });
  process.exit(1);
});
