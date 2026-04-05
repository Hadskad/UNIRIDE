const firebase = require("./firebase");
const { haversineMeters } = require("./matchingService");

const STALE_DRIVER_MS_DEFAULT = 2 * 60 * 1000;

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function buildRadiiMeters() {
  return [500, 1000];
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
  useDefaultVibration = false,
}) {
  return {
    priority: "high",
    notification: {
      channelId,
      priority: notificationPriority,
      defaultSound: true,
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

async function nearbyDriverIdsExpanding({
  driverLocations,
  pickupLat,
  pickupLng,
  nowMs,
  staleDriverMs,
}) {
  if (!driverLocations) return [];

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const staleMs =
    Number.isFinite(staleDriverMs) && staleDriverMs > 0
      ? staleDriverMs
      : STALE_DRIVER_MS_DEFAULT;

  const radii = buildRadiiMeters();
  const maxRadius = Math.max(...radii);

  const dLat = degreesLatForMeters(maxRadius);
  const dLng = degreesLngForMeters(maxRadius, pickupLat);

  const candidates = await driverLocations.listAvailableSinceInBounds({
    sinceMs: now - staleMs,
    minLat: pickupLat - dLat,
    maxLat: pickupLat + dLat,
    minLng: pickupLng - dLng,
    maxLng: pickupLng + dLng,
    limit: 5000,
  });

  for (const radiusMeters of radii) {
    const found = [];
    for (const d of candidates) {
      const lat = asNumber(d.lat);
      const lng = asNumber(d.lng);
      const driverId = (d.driverId ?? "").toString().trim();
      if (!driverId || lat == null || lng == null) continue;
      const distance = haversineMeters(pickupLat, pickupLng, lat, lng);
      if (distance <= radiusMeters) found.push(driverId);
    }
    if (found.length > 0) return found;
  }

  return [];
}

async function notifyNearbyRidersNewRequest({
  logger,
  driverLocations,
  fcmTokens,
  pickupLat,
  pickupLng,
  pickupName,
  destinationName,
  rideId,
}) {
  const driverIds = await nearbyDriverIdsExpanding({
    driverLocations,
    pickupLat,
    pickupLng,
    nowMs: Date.now(),
    staleDriverMs: asNumber(process.env.DRIVER_STALE_MS) ?? STALE_DRIVER_MS_DEFAULT,
  });
  if (driverIds.length === 0) return;

  const tokenLists = await Promise.all(driverIds.map((uid) => fcmTokens.tokensForUid(uid)));
  const tokens = tokenLists.flatMap((t) => t ?? []);
  if (tokens.length === 0) return;

  const pickup = (pickupName ?? "").toString().trim() || "Pickup";
  const dest = (destinationName ?? "").toString().trim() || "Destination";

  await sendToTokens({
    tokens,
    notification: {
      title: "New ride request",
      body: `Pickup at ${pickup} to ${dest}`,
    },
    data: {
      rideId: rideId.toString(),
      type: "new_ride_request",
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_requests",
      notificationPriority: "high",
      ticker: "New ride request",
      tag: `ride_request_${rideId}`,
      useDefaultVibration: true,
    }),
  });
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
      channelId: "ride_updates",
      notificationPriority: "default",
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
      channelId: "ride_updates",
      notificationPriority: "default",
      tag: `ride_update_${rideId}_${normalized}`,
    }),
  });
}

module.exports = {
  sendToTokens,
  sendToUser,
  notifyNearbyRidersNewRequest,
  notifyStudentRideAccepted,
  notifyStudentRideStatus,
};
