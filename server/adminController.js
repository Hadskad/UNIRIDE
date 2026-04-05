const { createHash, timingSafeEqual } = require("crypto");

const ADMIN_SECRET_HEADER = "x-uniride-admin-secret";
const RIDE_BUCKETS = {
  waiting: ["waiting"],
  active: ["accepted", "picked_up", "in_progress"],
  completed: ["completed"],
};

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function hashSecret(value) {
  return createHash("sha256").update(value).digest();
}

function safeCompareSecrets(expected, received) {
  const expectedValue = asNonEmptyString(expected);
  const receivedValue = asNonEmptyString(received);
  if (expectedValue == null || receivedValue == null) return false;

  const expectedHash = hashSecret(expectedValue);
  const receivedHash = hashSecret(receivedValue);
  return (
    expectedHash.length === receivedHash.length &&
    timingSafeEqual(expectedHash, receivedHash)
  );
}

function requireAdminSecret(req, res) {
  const configuredSecret = asNonEmptyString(process.env.UNIRIDE_ADMIN_API_SECRET);
  if (configuredSecret == null) {
    return res.status(503).json({ error: "Admin API is not configured." });
  }

  const providedSecret = req.headers[ADMIN_SECRET_HEADER];
  if (!safeCompareSecrets(configuredSecret, providedSecret)) {
    return res.status(401).json({ error: "Unauthorized admin request." });
  }

  return null;
}

function toAdminRideResponse(ride) {
  return {
    id: ride.id,
    status: ride.status,
    pickupName: ride.pickupName ?? null,
    destinationName: ride.destinationName ?? null,
    studentName: ride.studentName ?? null,
    studentPhone: ride.studentPhone ?? null,
    driverId: ride.driverId ?? null,
    driverName: ride.driverName ?? null,
    driverPhone: ride.driverPhone ?? null,
    vehicleInfo: ride.vehicleInfo ?? null,
    scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
    fareNaira: ride.fareNaira ?? null,
    createdAt: ride.createdAt ?? null,
    updatedAt: ride.updatedAt ?? null,
    completedAt: ride.completedAt ?? null,
    cancelledAt: ride.cancelledAt ?? null,
  };
}

function listAdminRides({ rides, logger }) {
  return async (req, res) => {
    const authError = requireAdminSecret(req, res);
    if (authError) return authError;

    const bucket = asNonEmptyString(req.query.bucket)?.toLowerCase() ?? "waiting";
    const statuses = RIDE_BUCKETS[bucket];
    if (!statuses) {
      return res.status(400).json({
        error: "Invalid admin ride bucket.",
        allowed: Object.keys(RIDE_BUCKETS),
      });
    }

    const rawLimit = Number(req.query.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), 200) : 100;

    let rideRows;
    try {
      rideRows = await rides.listRidesByStatuses({ statuses, limit });
    } catch (error) {
      logger?.error?.({
        event: "admin_rides_list_failed",
        bucket,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to load admin rides." });
    }

    return res.status(200).json({
      bucket,
      rides: (rideRows ?? []).map(toAdminRideResponse),
    });
  };
}

module.exports = {
  listAdminRides,
};
