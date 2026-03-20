const { randomUUID } = require("crypto");

const ALLOWED_STATUSES = new Set([
  "waiting",
  "accepted",
  "picked_up",
  "in_progress",
  "completed",
  "cancelled",
]);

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

function createRideRequest({ db, logger, driversById, notificationService }) {
  const insertRide = db.prepare(`
    INSERT INTO rides (
      id,
      pickupName,
      pickupLat,
      pickupLng,
      destLat,
      destLng,
      destinationName,
      status,
      studentId,
      studentName,
      studentPhone,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const selectById = db.prepare("SELECT * FROM rides WHERE id = ?");

  return async (req, res) => {
    const body = req.body ?? {};

    const providedId = typeof body.id === "string" ? body.id.trim() : "";
    const id = providedId.length > 0 ? providedId : `ride_${randomUUID()}`;

    const pickupLat = asNumber(body.pickupLat);
    const pickupLng = asNumber(body.pickupLng);
    const pickupName = asNonEmptyString(body.pickupName);
    const destLat = asNumber(body.destLat) ?? 0;
    const destLng = asNumber(body.destLng) ?? 0;
    const destinationName = asNonEmptyString(body.destinationName);
    const studentName = asNonEmptyString(body.studentName);
    const studentPhone = asNonEmptyString(body.studentPhone);
    const studentId = req.user?.uid ?? null;

    if (
      pickupLat == null ||
      pickupLng == null ||
      pickupName == null ||
      destinationName == null
    ) {
      return res.status(400).json({
        error:
          "Invalid ride request payload. Expected pickupLat, pickupLng, pickupName, destinationName.",
      });
    }

    const now = Date.now();

    try {
      insertRide.run(
        id,
        pickupName,
        pickupLat,
        pickupLng,
        destLat,
        destLng,
        destinationName,
        "waiting",
        studentId,
        studentName ?? null,
        studentPhone ?? null,
        now,
        now
      );
    } catch (e) {
      const existing = selectById.get(id);
      if (existing) {
        return res.status(409).json({ error: "Ride already exists." });
      }

      logger?.error?.({ event: "ride_create_failed", err: String(e) });
      return res.status(500).json({ error: "Failed to create ride." });
    }

    logger?.info?.({ event: "ride_created", rideId: id, studentId });

    const created = selectById.get(id);

    try {
      await notificationService?.notifyNearbyRidersNewRequest?.({
        db,
        logger,
        driversById,
        pickupLat,
        pickupLng,
        pickupName,
        destinationName,
        rideId: id,
      });
    } catch (_) {
      // Notification delivery should not block request creation.
    }
    return res.status(201).json(created);
  };
}

function getRideStatus({ db }) {
  const selectById = db.prepare("SELECT * FROM rides WHERE id = ?");

  return (req, res) => {
    const rideId = (req.params.rideId ?? "").toString().trim();
    const ride = selectById.get(rideId);
    if (!ride) return res.status(404).json({ error: "Ride not found." });

    const revealStudent = ride.status !== "waiting";

    return res.status(200).json({
      rideId: ride.id,
      status: ride.status,
      studentName: revealStudent ? (ride.studentName ?? null) : null,
      studentPhone: revealStudent ? (ride.studentPhone ?? null) : null,
      driverId: ride.driverId ?? null,
      driverName: ride.driverName ?? null,
      driverPhone: ride.driverPhone ?? null,
      vehicleInfo: ride.vehicleInfo ?? null,
    });
  };
}

function acceptRide({ db, logger, notificationService }) {
  const selectById = db.prepare("SELECT * FROM rides WHERE id = ?");
  const acceptById = db.prepare(`
    UPDATE rides
    SET status = 'accepted',
        driverId = ?,
        driverName = ?,
        driverPhone = ?,
        vehicleInfo = ?,
        updatedAt = ?
    WHERE id = ? AND status = 'waiting'
  `);

  return async (req, res) => {
    const body = req.body ?? {};
    const rideId = asNonEmptyString(body.rideId);
    const driverId = asNonEmptyString(body.driverId);
    const driverName = asNonEmptyString(body.driverName);
    const driverPhone = asNonEmptyString(body.driverPhone);
    const vehicleInfo = typeof body.vehicleInfo === "string" ? body.vehicleInfo.trim() : null;

    if (rideId == null || driverId == null || driverName == null || driverPhone == null) {
      return res
        .status(400)
        .json({ error: "Expected rideId, driverId, driverName, driverPhone." });
    }

    const tokenUid = req.user?.uid;
    if (tokenUid && tokenUid !== driverId) {
      return res.status(403).json({ error: "driverId must match your auth user." });
    }

    const now = Date.now();
    const result = acceptById.run(driverId, driverName, driverPhone, vehicleInfo, now, rideId);
    if (result.changes === 0) {
      const ride = selectById.get(rideId);
      if (!ride) return res.status(404).json({ error: "Ride not found." });
      return res.status(409).json({
        error: "Ride already accepted or no longer available.",
        status: ride.status,
      });
    }

    const ride = selectById.get(rideId);
    logger?.info?.({ event: "ride_accepted", rideId, driverId });

    try {
      await notificationService?.notifyStudentRideAccepted?.({
        db,
        logger,
        studentId: ride?.studentId ?? null,
        rideId,
      });
    } catch (_) {}

    return res.status(200).json({
      status: "accepted",
      rideId: ride.id,
      studentName: ride.studentName ?? null,
      studentPhone: ride.studentPhone ?? null,
      driverId: ride.driverId,
      driverName: ride.driverName,
      driverPhone: ride.driverPhone,
      vehicleInfo: ride.vehicleInfo ?? null,
    });
  };
}

function updateRideStatus({ db, logger, notificationService }) {
  const selectById = db.prepare("SELECT * FROM rides WHERE id = ?");
  const updateStatusById = db.prepare("UPDATE rides SET status = ?, updatedAt = ? WHERE id = ?");
  const revertToWaitingById = db.prepare(`
    UPDATE rides
    SET status = 'waiting',
        driverId = NULL,
        driverName = NULL,
        driverPhone = NULL,
        vehicleInfo = NULL,
        updatedAt = ?
    WHERE id = ? AND status = 'accepted' AND driverId = ?
  `);

  return async (req, res) => {
    const body = req.body ?? {};
    const rideId = asNonEmptyString(body.rideId);
    const status = typeof body.status === "string" ? body.status.trim() : "";
    const driverId = asNonEmptyString(body.driverId);

    if (rideId == null || status.length === 0) {
      return res
        .status(400)
        .json({ error: "Expected rideId and status." });
    }

    if (!ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({
        error: "Invalid status.",
        allowed: Array.from(ALLOWED_STATUSES),
      });
    }

    const ride = selectById.get(rideId);
    if (!ride) return res.status(404).json({ error: "Ride not found." });

    const currentStatus = (ride.status ?? "").toString();
    const tokenUid = req.user?.uid ?? null;

    // Cancellation rules:
    // - Student can cancel while 'waiting' or 'accepted'.
    // - Driver cancellation after acceptance reverts back to 'waiting' (Option A) and clears driver fields.
    // - No cancellations allowed once picked up/in progress/completed.
    if (status === "cancelled") {
      if (currentStatus !== "waiting" && currentStatus !== "accepted") {
        return res.status(409).json({ error: "Ride cannot be cancelled at this stage.", status: currentStatus });
      }

      if (ride.studentId && tokenUid && tokenUid !== ride.studentId) {
        return res.status(403).json({ error: "Only the student can cancel this ride." });
      }

      const now = Date.now();
      updateStatusById.run("cancelled", now, rideId);
      logger?.info?.({ event: "ride_cancelled", rideId, by: tokenUid });
      return res.status(200).json({ ok: true });
    }

    if (status === "waiting") {
      if (currentStatus !== "accepted") {
        return res.status(409).json({ error: "Ride cannot be reverted to waiting from this status.", status: currentStatus });
      }
      if (!driverId) {
        return res.status(400).json({ error: "Expected driverId when reverting ride to waiting." });
      }
      if (tokenUid && ride.driverId && tokenUid !== ride.driverId) {
        return res.status(403).json({ error: "Only the assigned driver can revert this ride to waiting." });
      }
      if (ride.driverId && driverId !== ride.driverId) {
        return res.status(403).json({ error: "driverId must match the assigned driver." });
      }

      const now = Date.now();
      const result = revertToWaitingById.run(now, rideId, driverId);
      if (result.changes === 0) {
        return res.status(409).json({ error: "Ride is no longer accepted by this driver." });
      }

      logger?.info?.({ event: "ride_reverted_to_waiting", rideId, driverId });
      return res.status(200).json({ ok: true, status: "waiting" });
    }

    const now = Date.now();
    updateStatusById.run(status, now, rideId);

    const updatedRide = selectById.get(rideId);

    logger?.info?.({ event: "ride_status_updated", rideId, status, driverId: updatedRide?.driverId ?? null });

    try {
      await notificationService?.notifyStudentRideStatus?.({
        db,
        logger,
        studentId: updatedRide?.studentId ?? null,
        rideId,
        status,
      });
    } catch (_) {}
    return res.status(200).json({ ok: true });
  };
}

module.exports = {
  createRideRequest,
  getRideStatus,
  acceptRide,
  updateRideStatus,
};
