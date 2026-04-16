const { findNearbyRidesExpanding, readMatchingConfigFromEnv } = require("./matchingService");

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asPositiveInt(value) {
  const parsed = asNumber(value);
  if (parsed == null) return null;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : null;
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asBooleanOrDefault(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  if (typeof value === "number") return value !== 0;
  return fallback;
}

function postDriverLocation({ driverLocations, rides, rideNotifications, logger, notificationService, fcmTokens }) {
  return async (req, res) => {
    const body = req.body ?? {};
    const driverId = asNonEmptyString(body.driverId);
    const lat = asNumber(body.lat);
    const lng = asNumber(body.lng);
    const sampledAtMs = asPositiveInt(body.sampledAtMs);
    const available = asBooleanOrDefault(body.available, true);

    if (driverId == null || lat == null || lng == null) {
      logger?.warn?.({
        event: "driver_location_invalid_payload",
        driverId,
        lat,
        lng,
      });
      return res
        .status(400)
        .json({ error: "Expected driverId, lat, lng." });
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      logger?.warn?.({
        event: "driver_location_invalid_coordinates",
        driverId,
        lat,
        lng,
      });
      return res.status(400).json({ error: "Invalid lat/lng coordinates." });
    }

    const tokenUid = req.user?.uid;
    if (tokenUid && tokenUid !== driverId) {
      logger?.warn?.({
        event: "driver_location_auth_mismatch",
        driverId,
        tokenUid,
      });
      return res.status(403).json({ error: "driverId must match your auth user." });
    }

    const receivedAt = Date.now();
    const effectiveSampledAtMs = sampledAtMs ?? receivedAt;

    let existing = null;
    try {
      existing = await driverLocations?.getByDriverId?.(driverId);
    } catch (e) {
      logger?.error?.({ event: "driver_location_lookup_failed", driverId, err: String(e) });
      return res.status(500).json({ error: "Failed to load current driver location." });
    }

    const existingSampledAt =
      asPositiveInt(existing?.sampledAt) ??
      asPositiveInt(existing?.updatedAt);
    const existingReceivedAt = asPositiveInt(existing?.updatedAt);
    const existingAvailable = asBooleanOrDefault(existing?.available, false);
    const existingLat = asNumber(existing?.lat);
    const existingLng = asNumber(existing?.lng);
    const applied =
      existingSampledAt == null || effectiveSampledAtMs >= existingSampledAt;

    try {
      if (applied) {
        await driverLocations.upsertLocation({
          driverId,
          lat,
          lng,
          sampledAt: effectiveSampledAtMs,
          updatedAt: receivedAt,
          available,
        });
      }
    } catch (e) {
      logger?.error?.({ event: "driver_location_upsert_failed", driverId, err: String(e) });
      return res.status(500).json({ error: "Failed to update driver location." });
    }

    logger?.info?.({
      event: applied ? "driver_location_updated" : "driver_location_ignored_stale",
      driverId,
      sampledAtMs: effectiveSampledAtMs,
    });

    const effectiveLat = applied ? lat : existingLat;
    const effectiveLng = applied ? lng : existingLng;
    const effectiveAvailable = applied ? available : existingAvailable;
    const effectiveReceivedAt = applied ? receivedAt : existingReceivedAt;
    const catchUpLat = effectiveLat;
    const catchUpLng = effectiveLng;

    if (effectiveAvailable && catchUpLat != null && catchUpLng != null) {
      Promise.resolve(
        notificationService?.notifyDriverAvailabilityCatchUp?.({
          logger,
          rides,
          rideNotifications,
          fcmTokens,
          driverId,
          lat: catchUpLat,
          lng: catchUpLng,
        })
      ).catch((err) => {
        logger?.error?.({
          event: "driver_availability_catchup_failed",
          driverId,
          err: String(err),
        });
      });
    }

    return res.status(200).json({
      ok: true,
      driverId,
      applied,
      available,
      receivedAt,
      sampledAtMs: effectiveSampledAtMs,
      lat: effectiveLat,
      lng: effectiveLng,
      effectiveLat,
      effectiveLng,
      effectiveAvailable,
      effectiveReceivedAt,
      effectiveSampledAtMs: applied
        ? effectiveSampledAtMs
        : (existingSampledAt ?? effectiveSampledAtMs),
    });
  };
}

function getAvailableRides({ rides }) {
  return async (req, res) => {
    const lat = asNumber(req.query.lat);
    const lng = asNumber(req.query.lng);

    if (lat == null || lng == null) {
      return res
        .status(400)
        .json({ error: "Expected lat and lng query parameters." });
    }

    const { stepMeters, maxMeters, stepIntervalMs } = readMatchingConfigFromEnv();

    let waiting;
    try {
      waiting = await rides.listWaitingRides();
    } catch (_) {
      return res.status(500).json({ error: "Failed to load available rides." });
    }

    const nearby = findNearbyRidesExpanding({
      driverLat: lat,
      driverLng: lng,
      rides: waiting,
      nowMs: Date.now(),
      stepMeters,           
      maxMeters,
      stepIntervalMs,
    });

    const offers = nearby.map((ride) => ({
      id: ride.id,
      pickupName: ride.pickupName,
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      destLat: ride.destLat,
      destLng: ride.destLng,
      destinationName: ride.destinationName,
      scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
    }));

    return res.status(200).json(offers);
  };
}

module.exports = {
  postDriverLocation,
  getAvailableRides,
};
