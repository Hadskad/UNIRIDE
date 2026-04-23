const firebase = require("./firebase");
const {
  haversineMeters,
  readMatchingConfigFromEnv,
  radiusForRideAgeMs,
  radiusStepForRideAgeMs,
} = require("./matchingService");

const STALE_DRIVER_MS_DEFAULT = 90 * 1000;
const NOTIFICATION_SWEEP_INTERVAL_MS_DEFAULT = 10000;
const NOTIFICATION_SWEEP_RIDE_LIMIT_DEFAULT = 100;
const NOTIFICATION_SWEEP_DRIVER_LIMIT_DEFAULT = 100;
const NOTIFICATION_SEND_CONCURRENCY_DEFAULT = 20;

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asPositiveNumber(value, fallback) {
  const parsed = asNumber(value);
  return parsed != null && parsed > 0 ? parsed : fallback;
}

function buildNotificationSweepConfig(env = process.env) {
  return {
    staleDriverMs: asPositiveNumber(env?.DRIVER_STALE_MS, STALE_DRIVER_MS_DEFAULT),
    sweepIntervalMs: asPositiveNumber(
      env?.NOTIFICATION_SWEEP_INTERVAL_MS,
      NOTIFICATION_SWEEP_INTERVAL_MS_DEFAULT
    ),
    rideLimit: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(env?.NOTIFICATION_SWEEP_RIDE_LIMIT, NOTIFICATION_SWEEP_RIDE_LIMIT_DEFAULT)
      )
    ),
    maxDriversPerRide: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(
          env?.NOTIFICATION_SWEEP_DRIVER_LIMIT,
          NOTIFICATION_SWEEP_DRIVER_LIMIT_DEFAULT
        )
      )
    ),
    sendConcurrency: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(
          env?.NOTIFICATION_SEND_CONCURRENCY,
          NOTIFICATION_SEND_CONCURRENCY_DEFAULT
        )
      )
    ),
  };
}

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

function degreesLatForMeters(meters) {
  // ~111.32 km per degree latitude.
  return meters / 111320;
}

function degreesLngForMeters(meters, atLatDegrees) {
  const latRad = (atLatDegrees * Math.PI) / 180;
  const denom = 111320 * Math.cos(latRad);
  if (!Number.isFinite(denom) || denom <= 0) return meters / 111320;
  return meters / denom;
}

function buildAndroidNotificationConfig({
  channelId,
  notificationPriority,
  tag,
  ticker,
  sound,
  useDefaultSound = true,
  useDefaultVibration = false,
}) {
  return {
    priority: "high",
    notification: {
      channelId,
      priority: notificationPriority,
      defaultSound: useDefaultSound,
      ...(sound ? { sound } : {}),
      defaultVibrateTimings: useDefaultVibration,
      visibility: "public",
      icon: "ic_stat_uniride",
      ...(ticker ? { ticker } : {}),
      ...(tag ? { tag } : {}),
    },
  };
}

async function sendToTokens({ tokens, notification, data, logger, fcmTokens, android }) {
  const cleanTokens = (tokens ?? []).map((t) => t.toString().trim()).filter(Boolean);
  if (cleanTokens.length === 0) return { ok: true, sent: 0 };

  try {
    const androidConfig = android ?? { priority: "high" };
    const resp = await firebase.messaging().sendEachForMulticast({
      tokens: cleanTokens,
      notification,
      data,
      android: androidConfig,
    });

    if (resp.failureCount > 0) {
      resp.responses.forEach((r, idx) => {
        if (r.success) return;
        const token = cleanTokens[idx];
        const code = r.error?.code ?? "";
        if (
          code.includes("registration-token-not-registered") ||
          code.includes("invalid-registration-token")
        ) {
          try {
            fcmTokens?.deleteToken?.(token);
          } catch (_) {}
        }
      });
    }

    logger?.info?.({
      event: "fcm_multicast_sent",
      successCount: resp.successCount,
      failureCount: resp.failureCount,
      type: data?.type ?? null,
    });
    return { ok: true, sent: resp.successCount };
  } catch (e) {
    logger?.error?.({ event: "fcm_send_failed", err: String(e), type: data?.type ?? null });
    return { ok: false, sent: 0 };
  }
}

async function sendToUser({ uid, notification, data, logger, fcmTokens, android }) {
  if (!uid) return { ok: false, sent: 0 };
  const tokens = await fcmTokens?.tokensForUid?.(uid);
  return sendToTokens({ tokens, notification, data, logger, fcmTokens, android });
}

async function listAvailableDriversWithinRadius({
  driverLocations,
  pickupLat,
  pickupLng,
  radiusMeters,
  nowMs,
  staleDriverMs,
  limit,
}) {
  if (!driverLocations) return [];

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const staleMs =
    Number.isFinite(staleDriverMs) && staleDriverMs > 0
      ? staleDriverMs
      : STALE_DRIVER_MS_DEFAULT;
  const safeRadius = asPositiveNumber(radiusMeters, 1000);
  const safeLimit = Math.max(1, Math.trunc(asPositiveNumber(limit, 5000)));

  const dLat = degreesLatForMeters(safeRadius);
  const dLng = degreesLngForMeters(safeRadius, pickupLat);

  const candidates = await driverLocations.listAvailableSinceInBounds({
    sinceMs: now - staleMs,
    minLat: pickupLat - dLat,
    maxLat: pickupLat + dLat,
    minLng: pickupLng - dLng,
    maxLng: pickupLng + dLng,
    limit: safeLimit,
  });

  const found = [];
  for (const d of candidates) {
    const lat = asNumber(d.lat);
    const lng = asNumber(d.lng);
    const driverId = (d.driverId ?? "").toString().trim();
    if (!driverId || lat == null || lng == null) continue;
    const distance = haversineMeters(pickupLat, pickupLng, lat, lng);
    if (distance <= safeRadius) {
      found.push({
        driverId,
        distanceMeters: distance,
      });
    }
  }

  found.sort((left, right) => left.distanceMeters - right.distanceMeters);
  return found;
}

function buildRideRequestNotification({ pickupName, destinationName }) {
  const pickup = (pickupName ?? "").toString().trim() || "Pickup";
  const dest = (destinationName ?? "").toString().trim() || "Destination";
  return {
    title: "New ride request",
    body: `Pickup at ${pickup} to ${dest}`,
  };
}

function buildRideRequestData(rideId) {
  return {
    rideId: rideId.toString(),
    type: "new_ride_request",
  };
}

async function sendRideRequestNotificationToDriver({
  driverId,
  rideId,
  pickupName,
  destinationName,
  logger,
  fcmTokens,
}) {
  return sendToUser({
    uid: driverId,
    notification: buildRideRequestNotification({ pickupName, destinationName }),
    data: buildRideRequestData(rideId),
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_requests_v2",
      notificationPriority: "high",
      ticker: "New ride request",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_request_${rideId}`,
      useDefaultVibration: true,
    }),
  });
}

function summarizeRideNotificationStep({ ride, nowMs }) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const matching = readMatchingConfigFromEnv();
  const createdAt = asNumber(ride?.createdAt) ?? now;
  const ageMs = Math.max(0, now - createdAt);
  return {
    ageMs,
    step: radiusStepForRideAgeMs({
      rideAgeMs: ageMs,
      ...matching,
    }),
    radiusMeters: radiusForRideAgeMs({
      rideAgeMs: ageMs,
      ...matching,
    }),
  };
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

async function notifyStudentRideAccepted({ logger, studentId, rideId, fcmTokens }) {
  if (!studentId) return;
  await sendToUser({
    uid: studentId,
    notification: {
      title: "Ride accepted",
      body: "A rider is heading to your pickup point",
    },
    data: {
      rideId: rideId.toString(),
      type: "ride_accepted",
      status: "accepted",
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      notificationPriority: "default",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_accepted`,
    }),
  });
}

async function notifyStudentRideStatus({ logger, studentId, rideId, status, fcmTokens }) {
  if (!studentId) return;
  const normalized = (status ?? "").toString().trim().toLowerCase();
  if (normalized !== "completed" && normalized !== "cancelled") return;

  const title = normalized === "completed" ? "Ride completed" : "Ride cancelled";
  const body =
    normalized === "completed"
      ? "Your trip has been marked completed"
      : "Your trip has been cancelled";

  await sendToUser({
    uid: studentId,
    notification: { title, body },
    data: {
      rideId: rideId.toString(),
      type: "ride_status",
      status: normalized,
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      notificationPriority: "default",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_${normalized}`,
    }),
  });
}

module.exports = {
  sendToTokens,
  sendToUser,
  notifyNearbyRidersNewRequest,
  sweepWaitingRideNotifications,
  startRideRequestNotificationSweep,
  notifyDriverAvailabilityCatchUp,
  notifyStudentRideAccepted,
  notifyStudentRideStatus,
};
