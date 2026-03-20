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

function postPickupPoint({ db, logger }) {
  const insertPickup = db.prepare(`
    INSERT INTO pickup_points (id, name, lat, lng, createdAt, createdBy)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  return (req, res) => {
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
      insertPickup.run(id, name, lat, lng, createdAt, createdBy);
    } catch (e) {
      logger?.error?.({ event: "pickup_point_create_failed", err: String(e) });
      return res.status(500).json({ error: "Failed to create pickup point." });
    }

    logger?.info?.({ event: "pickup_point_created", pickupPointId: id, userId: req.user?.uid ?? null });
    return res.status(201).json({ ok: true, id });
  };
}

function getPickupPoints({ db }) {
  const selectAll = db.prepare(`
    SELECT id, name, lat, lng, createdAt
    FROM pickup_points
    ORDER BY createdAt DESC
    LIMIT 2000
  `);

  const selectSince = db.prepare(`
    SELECT id, name, lat, lng, createdAt
    FROM pickup_points
    WHERE createdAt > ?
    ORDER BY createdAt DESC
    LIMIT 2000
  `);

  return (req, res) => {
    const sinceMsRaw = req.query.sinceMs;
    const sinceMs = asNumber(sinceMsRaw);

    const items = sinceMs == null ? selectAll.all() : selectSince.all(sinceMs);
    return res.status(200).json(items);
  };
}

module.exports = {
  postPickupPoint,
  getPickupPoints,
};
