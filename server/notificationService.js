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

function tokenRepo({ db }) {
  const selectTokensByUid = db.prepare(
    "SELECT token FROM user_fcm_tokens WHERE uid = ? ORDER BY updatedAt DESC LIMIT 50"
  );
  const deleteToken = db.prepare("DELETE FROM user_fcm_tokens WHERE token = ?");

  return {
    tokensForUid(uid) {
      const rows = selectTokensByUid.all(uid);
      return rows.map((r) => (r.token ?? "").toString()).filter((t) => t.trim().length > 0);
    },
    deleteToken(token) {
      deleteToken.run(token);
    },
  };
}

async function sendToTokens({ tokens, notification, data, logger, db }) {
  const cleanTokens = (tokens ?? []).map((t) => t.toString().trim()).filter(Boolean);
  if (cleanTokens.length === 0) return { ok: true, sent: 0 };

  try {
    const resp = await firebase.messaging().sendEachForMulticast({
      tokens: cleanTokens,
      notification,
      data,
      android: {
        priority: "high",
      },
    });

    if (resp.failureCount > 0) {
      const repo = tokenRepo({ db });
      resp.responses.forEach((r, idx) => {
        if (r.success) return;
        const token = cleanTokens[idx];
        const code = r.error?.code ?? "";
        if (
          code.includes("registration-token-not-registered") ||
          code.includes("invalid-registration-token")
        ) {
          try {
            repo.deleteToken(token);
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

async function sendToUser({ uid, notification, data, logger, db }) {
  if (!uid) return { ok: false, sent: 0 };
  const repo = tokenRepo({ db });
  const tokens = repo.tokensForUid(uid);
  return sendToTokens({ tokens, notification, data, logger, db });
}

function nearbyDriverIdsExpanding({
  driversById,
  pickupLat,
  pickupLng,
  nowMs,
  staleDriverMs,
}) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const staleMs = Number.isFinite(staleDriverMs) && staleDriverMs > 0 ? staleDriverMs : STALE_DRIVER_MS_DEFAULT;

  const candidates = [];
  for (const [driverId, item] of driversById.entries()) {
    if (!item) continue;
    const lastUpdate = asNumber(item.lastUpdate);
    if (lastUpdate == null) continue;
    if (now - lastUpdate > staleMs) continue;
    const lat = asNumber(item.lat);
    const lng = asNumber(item.lng);
    if (lat == null || lng == null) continue;
    candidates.push({ driverId, lat, lng });
  }

  const radii = buildRadiiMeters();
  for (const radiusMeters of radii) {
    const found = [];
    for (const d of candidates) {
      const distance = haversineMeters(pickupLat, pickupLng, d.lat, d.lng);
      if (distance <= radiusMeters) {
        found.push(d.driverId);
      }
    }
    if (found.length > 0) return found;
  }

  return [];
}

async function notifyNearbyRidersNewRequest({
  db,
  logger,
  driversById,
  pickupLat,
  pickupLng,
  pickupName,
  destinationName,
  rideId,
}) {
  if (!driversById) return;

  const driverIds = nearbyDriverIdsExpanding({
    driversById,
    pickupLat,
    pickupLng,
    nowMs: Date.now(),
    staleDriverMs: asNumber(process.env.DRIVER_STALE_MS) ?? STALE_DRIVER_MS_DEFAULT,
  });
  if (driverIds.length === 0) return;

  const repo = tokenRepo({ db });
  const tokens = driverIds.flatMap((uid) => repo.tokensForUid(uid));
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
    db,
  });
}

async function notifyStudentRideAccepted({ db, logger, studentId, rideId }) {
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
    db,
  });
}

async function notifyStudentRideStatus({ db, logger, studentId, rideId, status }) {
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
    db,
  });
}

module.exports = {
  sendToTokens,
  sendToUser,
  notifyNearbyRidersNewRequest,
  notifyStudentRideAccepted,
  notifyStudentRideStatus,
};
