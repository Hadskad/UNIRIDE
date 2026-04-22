const express = require("express");
const { rateLimit } = require("express-rate-limit");

const rideController = require("./rideController");
const accountController = require("./accountController");
const billingController = require("./billingController");
const adminController = require("./adminController");
const driverController = require("./driverController");
const pickupController = require("./pickupController");
const fcmTokenController = require("./fcmTokenController");
const verifyToken = require("./authMiddleware");
const logger = require("./logger");
const notificationService = require("./notificationService");
const { createStores } = require("./storage");
const { createFlutterwaveClient } = require("./flutterwaveClient");

async function main() {
  const { mode, stores } = await createStores({ logger });
  const flutterwave =
    (process.env.FLW_SECRET_KEY ?? "").toString().trim().length > 0
      ? createFlutterwaveClient({
          secretKey: process.env.FLW_SECRET_KEY,
          logger,
        })
      : null;
  const stopRideNotificationSweep = notificationService.startRideRequestNotificationSweep({
    rides: stores.rides,
    rideNotifications: stores.rideNotifications,
    driverLocations: stores.driverLocations,
    fcmTokens: stores.fcmTokens,
    logger,
  });

  const app = express();
  app.set("trust proxy", true);

  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      },
    })
  );

  const limiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use(limiter);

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
      });
    });
    next();
  });

  app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok", storage: mode });
  });

  app.post(
    "/billing/flutterwave-webhook",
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
    billingController.handleFlutterwaveReturn({
      entitlements: stores.entitlements,
    })
  );
  app.get(
    "/admin/rides",
    adminController.listAdminRides({
      rides: stores.rides,
      logger,
    })
  );
  app.get(
    "/admin/drivers",
    adminController.listAdminDrivers({
      driverLocations: stores.driverLocations,
      logger,
    })
  );
  app.post(
    "/admin/rides/:rideId/status",
    adminController.updateAdminRideStatus({
      rides: stores.rides,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    })
  );

  app.use((req, res, next) => {
    if (
      req.path === "/health" ||
      req.path === "/billing/flutterwave-webhook" ||
      req.path === "/billing/flutterwave-return" ||
      req.path === "/admin/rides" ||
      req.path === "/admin/drivers" ||
      req.path.startsWith("/admin/rides/")
    ) {
      return next();
    }
    return verifyToken(req, res, next);
  });

  app.post(
    "/fcm-tokens",
    fcmTokenController.registerFcmToken({ fcmTokens: stores.fcmTokens, logger })
  );

  app.post(
    "/ride-requests",
    rideController.createRideRequest({
      rides: stores.rides,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      rideNotifications: stores.rideNotifications,
      fcmTokens: stores.fcmTokens,
    })
  );
  app.get(
    "/ride-entitlement",
    rideController.getRideEntitlement({
      rides: stores.rides,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
    })
  );
  app.get(
    "/rides/current",
    rideController.getCurrentRide({
      rides: stores.rides,
    })
  );
  app.get(
    "/rides/current-driver",
    rideController.getCurrentDriverRide({
      rides: stores.rides,
    })
  );
  app.post(
    "/billing/subscribe-session",
    billingController.createSubscribeSession({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/billing/cancel",
    billingController.cancelSubscription({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.post(
    "/billing/refresh",
    billingController.refreshSubscription({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
      flutterwave,
      logger,
    })
  );
  app.get(
    "/billing/status",
    billingController.getBillingStatus({
      subscriptions: stores.subscriptions,
      entitlements: stores.entitlements,
    })
  );
  app.post(
    "/account/delete",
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
    rideController.getRideStatus({
      rides: stores.rides,
      rideNotifications: stores.rideNotifications,
    })
  );
  app.post(
    "/accept-ride",
    rideController.acceptRide({
      rides: stores.rides,
      routeFares: stores.routeFares,
      driverLocations: stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    })
  );
  app.post(
    "/ride-status-update",
    rideController.updateRideStatus({
      rides: stores.rides,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    })
  );

  app.post(
    "/driver-location",
    driverController.postDriverLocation({
      driverLocations: stores.driverLocations,
      rides: stores.rides,
      rideNotifications: stores.rideNotifications,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    })
  );
  app.get("/available-rides", driverController.getAvailableRides({ rides: stores.rides }));

  app.post(
    "/pickup-points",
    pickupController.postPickupPoint({ pickupPoints: stores.pickupPoints, logger })
  );
  app.get("/pickup-points", pickupController.getPickupPoints({ pickupPoints: stores.pickupPoints }));
  app.get(
    "/managed-locations",
    pickupController.getManagedLocations({ managedLocations: stores.managedLocations })
  );

  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    logger.info({ event: "server_started", port, storage: mode });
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
  logger.error({ event: "server_bootstrap_failed", err: String(e) });
  process.exit(1);
});
