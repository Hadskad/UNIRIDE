const express = require("express");
const { rateLimit } = require("express-rate-limit");

const rideController = require("./rideController");
const driverController = require("./driverController");
const pickupController = require("./pickupController");
const fcmTokenController = require("./fcmTokenController");
const verifyToken = require("./authMiddleware");
const db = require("./db");
const logger = require("./logger");
const notificationService = require("./notificationService");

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

const driversById = new Map();


app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use((req, res, next) => {
  if (req.path === "/health") return next();
  return verifyToken(req, res, next);
});

app.post("/fcm-tokens", fcmTokenController.registerFcmToken({ db, logger }));

app.post(
  "/ride-requests",
  rideController.createRideRequest({
    db,
    logger,
    driversById,
    notificationService,
  })
);
app.get("/ride-status/:rideId", rideController.getRideStatus({ db }));
app.post(
  "/accept-ride",
  rideController.acceptRide({ db, logger, notificationService })
);
app.post(
  "/ride-status-update",
  rideController.updateRideStatus({ db, logger, notificationService })
);

app.post("/driver-location", driverController.postDriverLocation({ driversById, logger }));
app.get("/available-rides", driverController.getAvailableRides({ db }));

app.post("/pickup-points", pickupController.postPickupPoint({ db, logger }));
app.get("/pickup-points", pickupController.getPickupPoints({ db }));

app.use((req, res) => {
  res.status(404).json({ error: "Not found." });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  logger.info({ event: "server_started", port });
});
