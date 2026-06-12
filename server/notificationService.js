const { haversineMeters } = require("./matchingService");
const {
  asNumber,
  asPositiveNumber,
  buildNotificationSweepConfig,
  listAvailableDriversWithinRadius,
  summarizeRideNotificationStep,
} = require("./services/matchingPlanner");
const {
  notifyStudentRideAccepted,
  notifyStudentGraceWindowStarted,
  notifyStudentRideStatus,
  notifyStudentScheduledRideEvent,
  sendRideRequestNotificationToDriver,
  sendToTokens,
  sendToUser,
  buildAndroidNotificationConfig,
  buildRideRequestNotification,
  buildRideRequestData,
} = require("./services/fcmService");

async function mapWithConcurrency(items, concurrency, mapper) {
  const safeItems = Array.isArray(items) ? items : [];
  const limit = Math.max(1, Math.trunc(asPositiveNumber(concurrency, 1)));
  const results = new Array(safeItems.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= safeItems.length) return;
      results[index] = await mapper(safeItems[index], index);
    }
  }

  const workerCount = Math.min(limit, safeItems.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function dispatchRideNotificationsForRide({
  ride,
  drivers,
  rideNotifications,
  logger,
  fcmTokens,
  currentStep,
  nowMs,
  sendRideRequestNotification = sendRideRequestNotificationToDriver,
}) {
  if (!ride || !Array.isArray(drivers) || drivers.length === 0) {
    return { notifiedCount: 0, eligibleCount: 0 };
  }

  const sentAt = Number.isFinite(nowMs) ? nowMs : Date.now();
  const existingRows = await rideNotifications?.listByRideId?.(ride.id);
  const lastStepByDriver = new Map(
    (existingRows ?? []).map((row) => [
      (row?.driverId ?? "").toString().trim(),
      asPositiveNumber(row?.lastNotifiedStep, 0),
    ])
  );

  const eligibleDrivers = drivers.filter((driver) => {
    const driverId = (driver?.driverId ?? "").toString().trim();
    if (!driverId) return false;
    return !lastStepByDriver.has(driverId);
  });

  if (eligibleDrivers.length === 0) {
    return { notifiedCount: 0, eligibleCount: 0 };
  }

  const { sendConcurrency } = buildNotificationSweepConfig();
  const deliveryResults = await mapWithConcurrency(eligibleDrivers, sendConcurrency, async (driver) => {
    const driverId = (driver.driverId ?? "").toString().trim();
    if (!driverId) return null;

    let response;
    try {
      response = await sendRideRequestNotification({
        driverId,
        rideId: ride.id,
        pickupName: ride.pickupName,
        destinationName: ride.destinationName,
        logger,
        fcmTokens,
      });
    } catch (e) {
      logger?.error?.({
        event: "ride_request_driver_notification_failed",
        rideId: ride.id,
        driverId,
        err: String(e),
      });
      return null;
    }

    if (response?.ok === true && (response?.sent ?? 0) > 0) {
      return {
        rideId: ride.id,
        driverId,
        lastNotifiedStep: currentStep,
        lastNotifiedAt: sentAt,
      };
    }
    return null;
  });

  const deliveredMarks = deliveryResults.filter(Boolean);

  if (deliveredMarks.length > 0) {
    await rideNotifications?.upsertMany?.(deliveredMarks);
  }

  return {
    notifiedCount: deliveredMarks.length,
    eligibleCount: eligibleDrivers.length,
  };
}

async function notifyRideAtCurrentStep({
  ride,
  driverLocations,
  rideNotifications,
  fcmTokens,
  logger,
  nowMs,
  staleDriverMs,
  maxDriversPerRide,
  sendRideRequestNotification,
}) {
  if (!ride || ride.status !== "waiting") {
    return { notifiedCount: 0, eligibleCount: 0, step: 0, radiusMeters: 0 };
  }

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const sweepConfig = buildNotificationSweepConfig();
  const notificationStep = summarizeRideNotificationStep({ ride, nowMs: now });
  const drivers = await listAvailableDriversWithinRadius({
    driverLocations,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    radiusMeters: notificationStep.radiusMeters,
    nowMs: now,
    staleDriverMs: staleDriverMs ?? sweepConfig.staleDriverMs,
    limit: maxDriversPerRide ?? sweepConfig.maxDriversPerRide,
  });

  const dispatched = await dispatchRideNotificationsForRide({
    ride,
    drivers,
    rideNotifications,
    logger,
    fcmTokens,
    currentStep: notificationStep.step,
    nowMs: now,
    sendRideRequestNotification,
  });

  return {
    ...notificationStep,
    ...dispatched,
  };
}

async function notifyNearbyRidersNewRequest({
  logger,
  rideNotifications,
  driverLocations,
  fcmTokens,
  pickupLat,
  pickupLng,
  pickupName,
  destinationName,
  rideId,
  createdAt,
  sendRideRequestNotification,
}) {
  const ride = {
    id: rideId,
    pickupLat,
    pickupLng,
    pickupName,
    destinationName,
    status: "waiting",
    createdAt: asNumber(createdAt) ?? Date.now(),
  };

  return notifyRideAtCurrentStep({
    ride,
    driverLocations,
    rideNotifications,
    fcmTokens,
    logger,
    nowMs: Date.now(),
    sendRideRequestNotification,
  });
}

async function sweepWaitingRideNotifications({
  rides,
  rideNotifications,
  driverLocations,
  fcmTokens,
  logger,
  nowMs,
  sendRideRequestNotification,
}) {
  if (!rides || !driverLocations || !rideNotifications || !fcmTokens) {
    return { rideCount: 0, notifiedCount: 0 };
  }

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const sweepConfig = buildNotificationSweepConfig();
  const waitingRides = await rides.listRidesByStatuses?.({
    statuses: ["waiting"],
    limit: sweepConfig.rideLimit,
  });

  let totalNotified = 0;
  for (const ride of waitingRides ?? []) {
    const result = await notifyRideAtCurrentStep({
      ride,
      driverLocations,
      rideNotifications,
      fcmTokens,
      logger,
      nowMs: now,
      staleDriverMs: sweepConfig.staleDriverMs,
      maxDriversPerRide: sweepConfig.maxDriversPerRide,
      sendRideRequestNotification,
    });
    totalNotified += result.notifiedCount;
  }

  logger?.info?.({
    event: "ride_request_notification_sweep_completed",
    rideCount: waitingRides?.length ?? 0,
    notifiedCount: totalNotified,
  });

  return {
    rideCount: waitingRides?.length ?? 0,
    notifiedCount: totalNotified,
  };
}

function startRideRequestNotificationSweep({
  rides,
  rideNotifications,
  driverLocations,
  fcmTokens,
  logger,
}) {
  if (!rides || !rideNotifications || !driverLocations || !fcmTokens) {
    return () => {};
  }

  const { sweepIntervalMs } = buildNotificationSweepConfig();
  let running = false;

  const runSweep = async (trigger) => {
    if (running) return;
    running = true;
    try {
      await sweepWaitingRideNotifications({
        rides,
        rideNotifications,
        driverLocations,
        fcmTokens,
        logger,
      });
    } catch (err) {
      logger?.error?.({
        event: "ride_request_notification_sweep_failed",
        trigger,
        err: String(err),
      });
    } finally {
      running = false;
    }
  };

  const interval = setInterval(() => {
    void runSweep("interval");
  }, sweepIntervalMs);
  interval.unref?.();

  void runSweep("startup");

  return () => {
    clearInterval(interval);
  };
}

async function notifyDriverAvailabilityCatchUp({
  rides,
  rideNotifications,
  fcmTokens,
  logger,
  driverId,
  lat,
  lng,
  nowMs,
  sendRideRequestNotification,
}) {
  const normalizedDriverId = (driverId ?? "").toString().trim();
  const driverLat = asNumber(lat);
  const driverLng = asNumber(lng);
  if (!rides || !rideNotifications || !fcmTokens || !normalizedDriverId || driverLat == null || driverLng == null) {
    return { notifiedCount: 0, rideCount: 0 };
  }

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const sweepConfig = buildNotificationSweepConfig();
  const waitingRides = await rides.listRidesByStatuses?.({
    statuses: ["waiting"],
    limit: sweepConfig.rideLimit,
  });

  let notifiedCount = 0;
  for (const ride of waitingRides ?? []) {
    const { step, radiusMeters } = summarizeRideNotificationStep({ ride, nowMs: now });
    const distanceMeters = haversineMeters(driverLat, driverLng, ride.pickupLat, ride.pickupLng);
    if (distanceMeters > radiusMeters) continue;

    const dispatched = await dispatchRideNotificationsForRide({
      ride,
      drivers: [{ driverId: normalizedDriverId, distanceMeters }],
      rideNotifications,
      logger,
      fcmTokens,
      currentStep: step,
      nowMs: now,
      sendRideRequestNotification,
    });
    notifiedCount += dispatched.notifiedCount;
  }

  if (notifiedCount > 0) {
    logger?.info?.({
      event: "driver_availability_catchup_notified",
      driverId: normalizedDriverId,
      notifiedCount,
    });
  }

  return {
    rideCount: waitingRides?.length ?? 0,
    notifiedCount,
  };
}

module.exports = {
  sendToTokens,
  sendToUser,
  notifyNearbyRidersNewRequest,
  sweepWaitingRideNotifications,
  startRideRequestNotificationSweep,
  notifyDriverAvailabilityCatchUp,
  notifyStudentRideAccepted,
  notifyStudentGraceWindowStarted,
  notifyStudentRideStatus,
  notifyStudentScheduledRideEvent,
};
