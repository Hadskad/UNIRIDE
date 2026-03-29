const { findNearbyRidesExpanding } = require("./matchingService");

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function postDriverLocation({ driverLocations, logger }) {
  return async (req, res) => {
    const body = req.body ?? {};
    const driverId = asNonEmptyString(body.driverId);
    const lat = asNumber(body.lat);
    const lng = asNumber(body.lng);
    const available =
      typeof body.available === "boolean"
        ? body.available
        : (typeof body.available === "string"
            ? body.available.trim().toLowerCase() === "true"
            : true);

    if (driverId == null || lat == null || lng == null) {
      return res
        .status(400)
        .json({ error: "Expected driverId, lat, lng." });
    }

    const tokenUid = req.user?.uid;
    if (tokenUid && tokenUid !== driverId) {
      return res.status(403).json({ error: "driverId must match your auth user." });
    }

    const updatedAt = Date.now();
    try {
      await driverLocations.upsertLocation({
        driverId,
        lat,
        lng,
        updatedAt,
        available,
      });
    } catch (e) {
      logger?.error?.({ event: "driver_location_upsert_failed", driverId, err: String(e) });
      return res.status(500).json({ error: "Failed to update driver location." });
    }

    logger?.info?.({ event: "driver_location_updated", driverId });
    return res.status(200).json({ ok: true });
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

    const stepMeters =
      asNumber(process.env.MATCH_STEP_METERS) ?? 1000;
    const maxMeters =
      asNumber(process.env.MATCH_MAX_METERS) ?? 13000;
    const stepIntervalMs =
      asNumber(process.env.MATCH_STEP_INTERVAL_MS) ?? 25000;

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
