const express = require("express");
const { rateLimit } = require("express-rate-limit");

const rideController = require("./rideController");
const driverController = require("./driverController");
const pickupController = require("./pickupController");
const fcmTokenController = require("./fcmTokenController");
const verifyToken = require("./authMiddleware");
const logger = require("./logger");
const notificationService = require("./notificationService");
const { createStores } = require("./storage");

async function main() {
  const { mode, stores } = await createStores({ logger });

  const app = express();

  app.use(express.json({ limit: "256kb" }));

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

  app.use((req, res, next) => {
    if (req.path === "/health") return next();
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
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      fcmTokens: stores.fcmTokens,
    })
  );
  app.get("/ride-status/:rideId", rideController.getRideStatus({ rides: stores.rides }));
  app.post(
    "/accept-ride",
    rideController.acceptRide({
      rides: stores.rides,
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
    driverController.postDriverLocation({ driverLocations: stores.driverLocations, logger })
  );
  app.get("/available-rides", driverController.getAvailableRides({ rides: stores.rides }));

  app.post(
    "/pickup-points",
    pickupController.postPickupPoint({ pickupPoints: stores.pickupPoints, logger })
  );
  app.get("/pickup-points", pickupController.getPickupPoints({ pickupPoints: stores.pickupPoints }));

  app.use((req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    logger.info({ event: "server_started", port, storage: mode });
  });

  const close = () => {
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
