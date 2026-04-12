const { randomUUID } = require("crypto");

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

function isValidLatitude(lat) {
  return Number.isFinite(lat) && lat >= -90 && lat <= 90;
}

function isValidLongitude(lng) {
  return Number.isFinite(lng) && lng >= -180 && lng <= 180;
}

function postPickupPoint({ pickupPoints, logger }) {
  return async (req, res) => {
    const body = req.body ?? {};
    const name = asNonEmptyString(body.name);
    const lat = asNumber(body.lat);
    const lng = asNumber(body.lng);

    if (name == null || lat == null || lng == null) {
      return res.status(400).json({ error: "Expected name, lat, lng." });
    }
    if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
      return res.status(400).json({ error: "Invalid coordinates." });
    }

    const id = `pickup_${randomUUID()}`;
    const createdAt = Date.now();
    const createdBy = req.user?.uid ?? null;

    try {
      await pickupPoints.insertPickupPoint({
        id,
        name,
        lat,
        lng,
        createdAt,
        createdBy,
      });
    } catch (e) {
      logger?.error?.({ event: "pickup_point_create_failed", err: String(e) });
      return res.status(500).json({ error: "Failed to create pickup point." });
    }

    logger?.info?.({ event: "pickup_point_created", pickupPointId: id, userId: req.user?.uid ?? null });
    return res.status(201).json({ ok: true, id });
  };
}

function getPickupPoints({ pickupPoints }) {
  return async (req, res) => {
    const sinceMsRaw = req.query.sinceMs;
    const sinceMs = asNumber(sinceMsRaw);

    try {
      const items = await pickupPoints.listPickupPoints({ sinceMs });
      return res.status(200).json(items);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load pickup points." });
    }
  };
}

function getManagedLocations({ managedLocations }) {
  return async (_req, res) => {
    try {
      const items = await managedLocations.listEnabledLocations();
      return res.status(200).json(items);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load managed locations." });
    }
  };
}

module.exports = {
  postPickupPoint,
  getPickupPoints,
  getManagedLocations,
};
