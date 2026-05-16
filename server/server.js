const express = require("express");
const { rateLimit } = require("express-rate-limit");

const rideController = require("./rideController");
const accountController = require("./accountController");
const billingController = require("./billingController");
const adminController = require("./adminController");
const driverController = require("./driverController");
const pickupController = require("./pickupController");
const fcmTokenController = require("./fcmTokenController");
const {
  requireVerifiedToken,
  requireRevocationCheckedToken,
} = require("./authMiddleware");
const {
  requireAuthenticated,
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
const { createFlutterwaveClient } = require("./flutterwaveClient");
const { createRealtimePublisher } = require("./services/realtimePublisher");

const ONE_MINUTE_MS = 60 * 1000;

function isPublicRoutePath(path) {
  return (
    path === "/health" ||
    path === "/health/deep" ||
    path === "/ride-config" ||
    path === "/billing/flutterwave-webhook" ||
    path === "/billing/flutterwave-return" ||
    // Admin remains on the legacy passcode/session path until the later
    // admin-hardening phase cuts it over to Firebase-authenticated access.
    path === "/admin/rides" ||
    path === "/admin/drivers" ||
    path.startsWith("/admin/rides/")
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
  const hybridFlags = readHybridFlags();
  const realtimePublisher = await createRealtimePublisher({
    supabaseUrl: process.env.SUPABASE_URL,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    logger,
    enabled:
      hybridFlags.broadcastPublishEnabled &&
      hybridFlags.rideStateRealtimeServerEnabled,
  });
  const flutterwave =
    (process.env.FLW_SECRET_KEY ?? "").toString().trim().length > 0
      ? createFlutterwaveClient({
          secretKey: process.env.FLW_SECRET_KEY,
          logger,
        })
      : null;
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
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on("finish", () => {
      const elapsedMs = Date.now() - startedAt;
      logger.info({
        event: "http_request",
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        elapsedMs,
        trace: res.locals?.trace ?? null,
        flagState: hybridFlags,
      });
    });
    next();
  });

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
    rideController.getRideConfig()
  );

  app.post(
    "/billing/flutterwave-webhook",
    publicWriteLimiter,
    billingController.handleFlutterwaveWebhook({
      subscriptions: stores.subscriptions,
      billingEvents: stores.billingEvents,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/billing/flutterwave-return",
    publicReadLimiter,
    billingController.handleFlutterwaveReturn({
      entitlements: stores.entitlements,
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
    fcmTokenController.registerFcmToken({ fcmTokens: stores.fcmTokens, logger })
  );

  app.post(
    "/ride-requests",
    authWriteLimiter,
    requireStudent,
    rideController.createRideRequest({
      rides: stores.rides,
      workflow: stores.workflow,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      rideNotifications: stores.rideNotifications,
      fcmTokens: stores.fcmTokens,
      hybridFlags,
    })
  );
  app.get(
    "/ride-entitlement",
    authReadLimiter,
    requireStudent,
    rideController.getRideEntitlement({
      rides: stores.rides,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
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
    "/rides/current-driver",
    rideStatusLimiter,
    requireRider,
    rideController.getCurrentDriverRide({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      driverLocations: stores.driverLocations,
    })
  );
  app.post(
    "/billing/subscribe-session",
    authWriteLimiter,
    requireAuthenticated,
    billingController.createSubscribeSession({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/billing/cancel",
    authWriteLimiter,
    requireAuthenticated,
    billingController.cancelSubscription({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/billing/refresh",
    authWriteLimiter,
    requireAuthenticated,
    billingController.refreshSubscription({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/billing/status",
    authReadLimiter,
    requireAuthenticated,
    billingController.getBillingStatus({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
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
