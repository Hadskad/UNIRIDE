const { createHash, timingSafeEqual } = require("crypto");

const firebase = require("./firebase");
const {
  readHybridFlags,
  shouldUseHybridWorkflow,
  shouldRunLegacySideEffects,
} = require("./hybridFlags");
const {
  notifyRideStatusStudents,
} = require("./services/studentRideNotificationFanout");

const ADMIN_SECRET_HEADER = "x-uniride-admin-secret";
const DRIVER_ONLINE_WINDOW_MS = 90 * 1000;
const ADMIN_MUTABLE_RIDE_STATUSES = new Set(["cancelled", "completed"]);
const RIDE_BUCKETS = {
  waiting: ["waiting_for_match", "scheduled_confirmed", "scheduled_dispatching", "waiting"],
  active: ["accepted", "picked_up", "in_progress"],
  completed: ["completed", "missed", "cancelled"],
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

function resolveHybridFlags(overrides) {
  return overrides ?? readHybridFlags();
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
    scheduleType: ride.scheduleType ?? "on_demand",
    scheduledDate: ride.scheduledDate ?? null,
    scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
    latestArrivalAt: ride.latestArrivalAt ?? null,
    dispatchAt: ride.dispatchAt ?? null,
    scheduleGroupKey: ride.scheduleGroupKey ?? null,
    fareNaira: ride.fareNaira ?? null,
    createdAt: ride.createdAt ?? null,
    updatedAt: ride.updatedAt ?? null,
    completedAt: ride.completedAt ?? null,
    cancelledAt: ride.cancelledAt ?? null,
  };
}

function toAdminDriverResponse({ profile, location, nowMs }) {
  const lastSeenAt =
    typeof location?.updatedAt === "number" && Number.isFinite(location.updatedAt)
      ? location.updatedAt
      : null;
  const online =
    location?.available === true &&
    lastSeenAt != null &&
    nowMs - lastSeenAt <= DRIVER_ONLINE_WINDOW_MS;

  return {
    driverId: profile.driverId,
    name: profile.name,
    phone: profile.phone,
    plateNumber: profile.plateNumber,
    status: online ? "online" : "offline",
    available: location?.available === true,
    lastSeenAt,
  };
}

async function listRiderProfiles() {
  const firestore = firebase.firestore();
  const snapshot = await firestore.collection("users").where("role", "==", "rider").get();

  return snapshot.docs
    .map((doc) => {
      const data = doc.data() ?? {};
      if (data.deleted === true) return null;

      const name = asNonEmptyString(data.name) ?? null;
      const phone = asNonEmptyString(data.phone) ?? null;
      const plateNumber = asNonEmptyString(data.plateNumber) ?? null;

      return {
        driverId: doc.id,
        name,
        phone,
        plateNumber,
      };
    })
    .filter(Boolean);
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

function listAdminDrivers({ driverLocations, logger }) {
  return async (req, res) => {
    const authError = requireAdminSecret(req, res);
    if (authError) return authError;

    let profiles;
    let locationRows;
    try {
      [profiles, locationRows] = await Promise.all([
        listRiderProfiles(),
        driverLocations?.listAll?.() ?? [],
      ]);
    } catch (error) {
      logger?.error?.({
        event: "admin_drivers_list_failed",
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to load admin drivers." });
    }

    const nowMs = Date.now();
    const locationsByDriverId = new Map(
      (locationRows ?? [])
        .filter((row) => row && asNonEmptyString(row.driverId))
        .map((row) => [row.driverId, row]),
    );

    const drivers = (profiles ?? [])
      .map((profile) =>
        toAdminDriverResponse({
          profile,
          location: locationsByDriverId.get(profile.driverId) ?? null,
          nowMs,
        }),
      )
      .sort((left, right) => {
        if (left.status !== right.status) {
          return left.status === "online" ? -1 : 1;
        }

        const leftName = (left.name ?? "").toLocaleLowerCase();
        const rightName = (right.name ?? "").toLocaleLowerCase();
        return leftName.localeCompare(rightName);
      });

    return res.status(200).json({ drivers });
  };
}

function updateAdminRideStatus({
  rides,
  workflow,
  ridePassengers,
  logger,
  notificationService,
  fcmTokens,
  hybridFlags,
}) {
  return async (req, res) => {
    const authError = requireAdminSecret(req, res);
    if (authError) return authError;

    const rideId = asNonEmptyString(req.params.rideId);
    const status = asNonEmptyString(req.body?.status)?.toLowerCase() ?? null;

    if (rideId == null || status == null) {
      return res.status(400).json({ error: "Expected rideId and status." });
    }

    if (!ADMIN_MUTABLE_RIDE_STATUSES.has(status)) {
      return res.status(400).json({
        error: "Invalid admin ride status.",
        allowed: Array.from(ADMIN_MUTABLE_RIDE_STATUSES),
      });
    }

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (error) {
      logger?.error?.({
        event: "admin_ride_status_lookup_failed",
        rideId,
        status,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to load ride." });
    }

    if (!ride) {
      return res.status(404).json({ error: "Ride not found." });
    }

    const currentStatus = asNonEmptyString(ride.status)?.toLowerCase() ?? "";
    if (currentStatus === "completed" || currentStatus === "cancelled" || currentStatus === "missed") {
      return res.status(409).json({
        error: "Ride is already terminal.",
        status: currentStatus,
      });
    }

    if (
      status === "cancelled" &&
      currentStatus !== "waiting" &&
      currentStatus !== "accepted" &&
      currentStatus !== "scheduled_confirmed" &&
      currentStatus !== "scheduled_dispatching"
    ) {
      return res.status(409).json({
        error: "Ride cannot be cancelled from this status.",
        status: currentStatus,
      });
    }

    if (
      status === "completed" &&
      currentStatus !== "accepted" &&
      currentStatus !== "picked_up" &&
      currentStatus !== "in_progress"
    ) {
      return res.status(409).json({
        error: "Ride cannot be completed from this status.",
        status: currentStatus,
      });
    }

    const now = Date.now();
    const flags = resolveHybridFlags(hybridFlags);
    try {
      if (shouldUseHybridWorkflow(flags) && workflow?.rides) {
        let result = null;
        if (status === "cancelled") {
          result = await workflow.rides.cancelWaitingOrAcceptedRide({
            rideId,
            cancelledBy: "admin",
            updatedAt: now,
            cancelledAt: now,
          });
        } else {
          result = await workflow.rides.completeActiveRide({
            rideId,
            driverId: ride.driverId,
            updatedAt: now,
            completedAt: now,
          });
        }

        if (result?.ok !== true) {
          return res.status(409).json({ error: "Failed to update ride." });
        }
      } else {
        await rides.updateRideStatus({
          rideId,
          status,
          updatedAt: now,
          completedAt: status === "completed" ? now : undefined,
          cancelledAt: status === "cancelled" ? now : undefined,
        });
      }
    } catch (error) {
      logger?.error?.({
        event: "admin_ride_status_update_failed",
        rideId,
        status,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to update ride." });
    }

    let updatedRide = null;
    try {
      updatedRide = await rides.getRideById(rideId);
    } catch (_) {}

    logger?.info?.({
      event: "admin_ride_status_updated",
      rideId,
      fromStatus: currentStatus,
      toStatus: status,
    });

    if (shouldRunLegacySideEffects(flags)) {
      try {
        await notifyRideStatusStudents({
          notifier: notificationService,
          logger,
          fcmTokens,
          ride: updatedRide,
          ridePassengers,
          status,
        });
      } catch (_) {}
    }

    return res.status(200).json({
      ok: true,
      ride: updatedRide ? toAdminRideResponse(updatedRide) : null,
    });
  };
}

module.exports = {
  listAdminDrivers,
  listAdminRides,
  updateAdminRideStatus,
};
