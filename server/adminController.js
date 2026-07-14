const { createHash, timingSafeEqual } = require("crypto");

const firebase = require("./firebase");
const {
  readHybridFlags,
  shouldUseHybridWorkflow,
  shouldRunLegacySideEffects,
} = require("./hybridFlags");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  getScheduledRideNotificationSpec,
  normalizeScheduledRideNotificationEvent,
  scheduledRideNotificationAndroidChannelId,
  scheduledRideNotificationDedupeKey,
} = require("./services/scheduledRideNotificationContract");
const {
  notifyRideStatusStudents,
} = require("./services/studentRideNotificationFanout");
const { readMatchingConfigFromEnv } = require("./matchingService");
const { offerNotificationIdentity } = require("./services/fcmService");
const rideRequestedHandler = require("./worker/handlers/rideRequested");

const ADMIN_SECRET_HEADER = "x-uniride-admin-secret";
const DRIVER_ONLINE_WINDOW_MS = 90 * 1000;
const SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES_DEFAULT = 55;
const SHARED_SCHEDULED_LATEST_ARRIVAL_WINDOW_MS = 40 * 60 * 1000;
const SCHEDULED_GRACE_WINDOW_MS = 5 * 60 * 1000;
const ADMIN_MUTABLE_RIDE_STATUSES = new Set(["cancelled", "completed"]);
const ADMIN_TEST_SCHEDULED_PHASES = new Set([
  "dispatch_opened",
  "driver_search_opened",
  "matching_failed",
  "driver_assignment_failed",
  "pickup_approaching_20m",
  "pickup_approaching_10m",
  "grace_window_started",
  "missed_ride",
]);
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

function asPositiveInt(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
}

function normalizePhase(value) {
  return asNonEmptyString(value)?.toLowerCase() ?? null;
}

function isProductionReleaseEnv() {
  return asNonEmptyString(process.env.RELEASE_ENV)?.toLowerCase() === "production";
}

function readSharedScheduledDispatchLeadMinutes() {
  const parsed = Number(process.env.SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.max(1, Math.trunc(parsed));
  }
  return SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES_DEFAULT;
}

function requireNonProductionAdminAccess(req, res) {
  const authError = requireAdminSecret(req, res);
  if (authError) return authError;
  if (isProductionReleaseEnv()) {
    return res.status(404).json({ error: "Not found." });
  }
  return null;
}

function getLagosDateParts(timestampMs) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(new Date(timestampMs));

  const mapped = Object.create(null);
  for (const part of parts) {
    mapped[part.type] = part.value;
  }
  return {
    scheduledDate: `${mapped.year}-${mapped.month}-${mapped.day}`,
    scheduledTimeLabel: `${mapped.hour}:${mapped.minute} ${mapped.dayPeriod?.toUpperCase?.() ?? "AM"}`,
  };
}

function buildScheduleGroupKey(ride, scheduledDate, scheduledDepartureAt) {
  const pickupId = asNonEmptyString(ride?.pickupId);
  const destinationId = asNonEmptyString(ride?.destinationId);
  if (!pickupId || !destinationId || !scheduledDate || scheduledDepartureAt == null) {
    return null;
  }
  return `${pickupId}:${destinationId}:${scheduledDate}:${scheduledDepartureAt}`;
}

function deriveDispatchLeadMs(ride) {
  const scheduledDepartureAt = asPositiveInt(ride?.scheduledDepartureAt);
  const dispatchAt = asPositiveInt(ride?.dispatchAt);
  if (
    scheduledDepartureAt != null &&
    dispatchAt != null &&
    scheduledDepartureAt > dispatchAt
  ) {
    return scheduledDepartureAt - dispatchAt;
  }
  return readSharedScheduledDispatchLeadMinutes() * 60 * 1000;
}

function deriveLatestArrivalWindowMs(ride) {
  const scheduledDepartureAt = asPositiveInt(ride?.scheduledDepartureAt);
  const latestArrivalAt = asPositiveInt(ride?.latestArrivalAt);
  if (
    scheduledDepartureAt != null &&
    latestArrivalAt != null &&
    latestArrivalAt > scheduledDepartureAt
  ) {
    return latestArrivalAt - scheduledDepartureAt;
  }
  return SHARED_SCHEDULED_LATEST_ARRIVAL_WINDOW_MS;
}

function resolveScheduledSnapshot(ride) {
  const scheduledDepartureAt = asPositiveInt(ride?.scheduledDepartureAt);
  if (scheduledDepartureAt != null) {
    const parts = getLagosDateParts(scheduledDepartureAt);
    const scheduledDate = asNonEmptyString(ride?.scheduledDate) ?? parts.scheduledDate;
    const scheduledTimeLabel =
      asNonEmptyString(ride?.scheduledTimeLabel) ?? parts.scheduledTimeLabel;
    return {
      scheduledDate,
      scheduledTimeLabel,
      scheduledDepartureAt,
      latestArrivalAt:
        asPositiveInt(ride?.latestArrivalAt) ??
        scheduledDepartureAt + deriveLatestArrivalWindowMs(ride),
      dispatchAt:
        asPositiveInt(ride?.dispatchAt) ??
        scheduledDepartureAt - deriveDispatchLeadMs(ride),
      scheduleGroupKey:
        asNonEmptyString(ride?.scheduleGroupKey) ??
        buildScheduleGroupKey(ride, scheduledDate, scheduledDepartureAt),
    };
  }

  return {
    scheduledDate: ride?.scheduledDate ?? null,
    scheduledTimeLabel: ride?.scheduledTimeLabel ?? null,
    scheduledDepartureAt: ride?.scheduledDepartureAt ?? null,
    latestArrivalAt: ride?.latestArrivalAt ?? null,
    dispatchAt: ride?.dispatchAt ?? null,
    scheduleGroupKey: ride?.scheduleGroupKey ?? null,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildScheduledPhaseTransition({ ride, phase, now }) {
  const currentNow = asPositiveInt(now) ?? Date.now();
  const scheduledSnapshot = resolveScheduledSnapshot(ride);

  switch (phase) {
    case "dispatch_opened": {
      return {
        patch: {
          status: "scheduled_dispatching",
          studentStatusDetail: "assigning_driver",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.status_changed",
          payloadJson: {
            rideId: ride.id,
            status: "scheduled_dispatching",
            updatedAt: currentNow,
          },
          dedupeKey: `ride.status_changed:admin_dispatch_opened:${ride.id}:${currentNow}`,
        },
      };
    }
    case "driver_search_opened": {
      return {
        patch: {
          status: "waiting",
          studentStatusDetail: "assigning_driver",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.status_changed",
          payloadJson: {
            rideId: ride.id,
            status: "waiting",
            updatedAt: currentNow,
          },
          dedupeKey: `ride.status_changed:admin_driver_search_opened:${ride.id}:${currentNow}`,
        },
      };
    }
    case "matching_failed": {
      return {
        patch: {
          status: "waiting_for_match",
          studentStatusDetail: "matching_failed",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: Array.isArray(ride?.suggestedAlternatives)
            ? ride.suggestedAlternatives
            : [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.matching_failed",
          payloadJson: {
            rideId: ride.id,
            scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
            studentStatusDetail: "matching_failed",
            scheduledDepartureAt: scheduledSnapshot.scheduledDepartureAt,
            updatedAt: currentNow,
          },
          dedupeKey: scheduledRideNotificationDedupeKey({
            rideId: ride.id,
            eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
          }),
        },
      };
    }
    case "driver_assignment_failed": {
      return {
        patch: {
          status: "scheduled_dispatching",
          studentStatusDetail: "driver_assignment_failed",
          graceWindowEndsAt: null,
          keepWaitingUntil:
            scheduledSnapshot.scheduledDepartureAt == null
              ? null
              : scheduledSnapshot.scheduledDepartureAt - (20 * 60 * 1000),
          driverAssignmentFailureStartedAt:
            scheduledSnapshot.scheduledDepartureAt == null
              ? null
              : scheduledSnapshot.scheduledDepartureAt - (30 * 60 * 1000),
          suggestedAlternatives: Array.isArray(ride?.suggestedAlternatives)
            ? ride.suggestedAlternatives
            : [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.driver_assignment_failed",
          payloadJson: {
            rideId: ride.id,
            scheduledEvent:
              SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
            studentStatusDetail: "driver_assignment_failed",
            scheduledDepartureAt: scheduledSnapshot.scheduledDepartureAt,
            updatedAt: currentNow,
          },
          dedupeKey: scheduledRideNotificationDedupeKey({
            rideId: ride.id,
            eventType:
              SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
          }),
        },
      };
    }
    case "pickup_approaching_20m": {
      return {
        patch: {
          status: "accepted",
          studentStatusDetail: "pickup_approaching_20m",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.pickup_approaching_20m",
          payloadJson: {
            rideId: ride.id,
            scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
            studentStatusDetail: "pickup_approaching_20m",
            scheduledDepartureAt: scheduledSnapshot.scheduledDepartureAt,
            updatedAt: currentNow,
          },
          dedupeKey: scheduledRideNotificationDedupeKey({
            rideId: ride.id,
            eventType:
              SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
          }),
        },
      };
    }
    case "pickup_approaching_10m": {
      return {
        patch: {
          status: "accepted",
          studentStatusDetail: "pickup_approaching_10m",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.pickup_approaching_10m",
          payloadJson: {
            rideId: ride.id,
            scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
            studentStatusDetail: "pickup_approaching_10m",
            scheduledDepartureAt: scheduledSnapshot.scheduledDepartureAt,
            updatedAt: currentNow,
          },
          dedupeKey: scheduledRideNotificationDedupeKey({
            rideId: ride.id,
            eventType:
              SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
          }),
        },
      };
    }
    case "grace_window_started": {
      return {
        patch: {
          status: "accepted",
          studentStatusDetail: "grace_window",
          graceWindowEndsAt: currentNow + SCHEDULED_GRACE_WINDOW_MS,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.grace_window_started",
          payloadJson: {
            rideId: ride.id,
            graceWindowEndsAt: currentNow + SCHEDULED_GRACE_WINDOW_MS,
            updatedAt: currentNow,
          },
          dedupeKey: `ride.grace_window_started:${ride.id}:${currentNow + SCHEDULED_GRACE_WINDOW_MS}`,
        },
      };
    }
    case "missed_ride": {
      return {
        patch: {
          status: "missed",
          studentStatusDetail: "missed_ride",
          graceWindowEndsAt: null,
          keepWaitingUntil: null,
          driverAssignmentFailureStartedAt: null,
          suggestedAlternatives: [],
          updatedAt: currentNow,
          ...scheduledSnapshot,
        },
        outboxEvent: {
          eventType: "ride.missed",
          payloadJson: {
            rideId: ride.id,
            status: "missed",
            updatedAt: currentNow,
          },
          dedupeKey: `ride.missed:admin:${ride.id}:${currentNow}`,
        },
      };
    }
    default:
      return null;
  }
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
    studentStatusDetail: ride.studentStatusDetail ?? null,
    graceWindowEndsAt: ride.graceWindowEndsAt ?? null,
    keepWaitingUntil: ride.keepWaitingUntil ?? null,
    driverAssignmentFailureStartedAt:
      ride.driverAssignmentFailureStartedAt ?? null,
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

function inspectAdminScheduledNotification({
  workflow,
  fcmTokens,
  logger,
}) {
  return async (req, res) => {
    const authError = requireNonProductionAdminAccess(req, res);
    if (authError) return authError;

    const rideId = asNonEmptyString(req.query.rideId);
    const studentId = asNonEmptyString(req.query.studentId);
    const eventType = normalizeScheduledRideNotificationEvent(
      req.query.eventType
    );

    if (rideId == null || studentId == null || eventType == null) {
      return res.status(400).json({
        error: "Expected rideId, studentId, and a valid scheduled eventType.",
      });
    }

    const baseDedupeKey = scheduledRideNotificationDedupeKey({
      rideId,
      eventType,
    });
    if (baseDedupeKey == null) {
      return res.status(400).json({
        error: "Unable to derive the scheduled notification dedupe key.",
      });
    }

    if (typeof workflow?.notificationAttempts?.getByDedupeKey !== "function") {
      return res.status(503).json({
        error: "Scheduled notification audit inspection is unavailable.",
      });
    }

    const dedupeKey = `${baseDedupeKey}:student:${studentId}`;
    try {
      const [attempt, tokens] = await Promise.all([
        workflow.notificationAttempts.getByDedupeKey(dedupeKey),
        typeof fcmTokens?.tokensForUid === "function"
          ? fcmTokens.tokensForUid(studentId)
          : [],
      ]);

      return res.status(200).json({
        rideId,
        studentId,
        eventType,
        dedupeKey,
        expectedChannelId: scheduledRideNotificationAndroidChannelId(eventType),
        notificationSpec: getScheduledRideNotificationSpec(eventType),
        registeredTokenCount: Array.isArray(tokens) ? tokens.length : 0,
        attempt: toAdminNotificationAttempt(attempt),
      });
    } catch (error) {
      logger?.error?.({
        event: "admin_scheduled_notification_inspect_failed",
        rideId,
        studentId,
        eventType,
        err: String(error),
      });
      return res.status(500).json({
        error: "Failed to inspect scheduled notification state.",
      });
    }
  };
}

function toAdminNotificationAttempt(attempt) {
  if (attempt == null) return null;
  return {
    id: attempt.id,
    status: attempt.status,
    attemptCount: attempt.attemptCount ?? null,
    maxAttempts: attempt.maxAttempts ?? null,
    availableAt: attempt.availableAt ?? null,
    sentAt: attempt.sentAt ?? null,
    lastErrorCode: attempt.lastErrorCode ?? null,
    lastError: attempt.lastError ?? null,
    createdAt: attempt.createdAt ?? null,
    updatedAt: attempt.updatedAt ?? null,
    notificationType: attempt.notificationType ?? null,
    rideId: attempt.rideId ?? null,
    eventType: attempt.eventType ?? null,
  };
}

function inspectAdminDriverOfferNotification({ workflow, fcmTokens, logger }) {
  return async (req, res) => {
    const authError = requireNonProductionAdminAccess(req, res);
    if (authError) return authError;

    const rideId = asNonEmptyString(req.query.rideId);
    const driverId = asNonEmptyString(req.query.driverId);
    if (rideId == null || driverId == null) {
      return res.status(400).json({ error: "Expected rideId and driverId." });
    }
    if (
      typeof workflow?.driverOffers?.listByRideId !== "function" ||
      typeof workflow?.notificationAttempts?.getByDedupeKey !== "function"
    ) {
      return res.status(503).json({
        error: "Driver notification audit inspection is unavailable.",
      });
    }

    try {
      const offers = await workflow.driverOffers.listByRideId(rideId);
      const offer =
        (offers ?? [])
          .filter((item) => item?.driverId === driverId)
          .sort(
            (left, right) =>
              Number(right?.createdAt ?? 0) - Number(left?.createdAt ?? 0)
          )[0] ?? null;
      const notificationIdentity =
        offer == null
          ? null
          : offerNotificationIdentity({ rideId, offerId: offer.id, driverId });
      const dedupeKey =
        notificationIdentity == null
          ? null
          : `driver_ride_request:${notificationIdentity}`;
      const [attempt, tokens] = await Promise.all([
        dedupeKey == null
          ? null
          : workflow.notificationAttempts.getByDedupeKey(dedupeKey),
        typeof fcmTokens?.tokensForUid === "function"
          ? fcmTokens.tokensForUid(driverId)
          : [],
      ]);

      return res.status(200).json({
        rideId,
        driverId,
        offerCreated: offer != null,
        offer:
          offer == null
            ? null
            : {
                id: offer.id,
                status: offer.status,
                createdAt: offer.createdAt ?? null,
                updatedAt: offer.updatedAt ?? null,
              },
        dedupeKey,
        expectedChannelId: "ride_requests_v2",
        registeredTokenCount: Array.isArray(tokens) ? tokens.length : 0,
        attempt: toAdminNotificationAttempt(attempt),
      });
    } catch (error) {
      logger?.error?.({
        event: "admin_driver_offer_notification_inspect_failed",
        rideId,
        driverId,
        err: String(error),
      });
      return res.status(500).json({
        error: "Failed to inspect driver notification state.",
      });
    }
  };
}

function advanceAdminScheduledRidePhase({
  rides,
  workflow,
  logger,
}) {
  return async (req, res) => {
    const authError = requireNonProductionAdminAccess(req, res);
    if (authError) return authError;

    const rideId = asNonEmptyString(req.params.rideId);
    const phase = normalizePhase(req.body?.phase);
    const now = asPositiveInt(req.body?.now) ?? Date.now();

    if (rideId == null || phase == null) {
      return res.status(400).json({ error: "Expected rideId and phase." });
    }
    if (!ADMIN_TEST_SCHEDULED_PHASES.has(phase)) {
      return res.status(400).json({
        error: "Invalid scheduled test phase.",
        allowed: Array.from(ADMIN_TEST_SCHEDULED_PHASES),
      });
    }

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (error) {
      logger?.error?.({
        event: "admin_test_scheduled_phase_lookup_failed",
        rideId,
        phase,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to load ride." });
    }

    if (!ride) {
      return res.status(404).json({ error: "Ride not found." });
    }

    if ((ride.scheduleType ?? "on_demand") !== "scheduled") {
      return res.status(409).json({ error: "Ride is not scheduled." });
    }
    if ((ride.rideType ?? "private") !== "shared") {
      return res.status(409).json({ error: "Ride is not a shared scheduled ride." });
    }

    const currentStatus = asNonEmptyString(ride.status)?.toLowerCase() ?? "";
    if (currentStatus === "completed" || currentStatus === "cancelled" || currentStatus === "missed") {
      return res.status(409).json({
        error: "Ride is already terminal.",
        status: currentStatus,
      });
    }

    if (
      (phase === "pickup_approaching_20m" ||
        phase === "pickup_approaching_10m" ||
        phase === "grace_window_started") &&
      !asNonEmptyString(ride.driverId)
    ) {
      return res.status(409).json({
        error: "Ride needs a driver assignment before this phase.",
        status: currentStatus,
      });
    }

    const transition = buildScheduledPhaseTransition({ ride, phase, now });
    if (!transition) {
      return res.status(400).json({ error: "Unsupported scheduled phase." });
    }

    try {
      if (phase === "missed_ride") {
        await rides.updateRideStatus({
          rideId,
          status: "missed",
          updatedAt: transition.patch.updatedAt,
          completedAt: null,
          cancelledAt: null,
        });
      }

      if (typeof rides.adminPatchScheduledAuditFields !== "function") {
        return res.status(503).json({ error: "Scheduled audit controls are unavailable." });
      }

      await rides.adminPatchScheduledAuditFields({
        rideId,
        ...transition.patch,
      });

      if (workflow?.outbox?.enqueueEvent && transition.outboxEvent) {
        await workflow.outbox.enqueueEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: transition.outboxEvent.eventType,
          payloadJson: transition.outboxEvent.payloadJson,
          dedupeKey: transition.outboxEvent.dedupeKey,
          availableAt: transition.patch.updatedAt,
          createdAt: transition.patch.updatedAt,
        });
      }
    } catch (error) {
      logger?.error?.({
        event: "admin_test_scheduled_phase_failed",
        rideId,
        phase,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to advance scheduled phase." });
    }

    let updatedRide = null;
    try {
      updatedRide = await rides.getRideById(rideId);
    } catch (_) {}

    logger?.info?.({
      event: "admin_test_scheduled_phase_applied",
      rideId,
      phase,
      status: updatedRide?.status ?? transition.patch.status ?? null,
      studentStatusDetail:
        updatedRide?.studentStatusDetail ??
        transition.patch.studentStatusDetail ??
        null,
    });

    return res.status(200).json({
      ok: true,
      phase,
      ride: updatedRide ? toAdminRideResponse(updatedRide) : null,
    });
  };
}

function openAdminScheduledRealDispatch({
  rides,
  workflow,
  driverLocations,
  driverDirectory,
  logger,
  realtimePublisher,
}) {
  return async (req, res) => {
    const authError = requireNonProductionAdminAccess(req, res);
    if (authError) return authError;

    const rideId = asNonEmptyString(req.params.rideId);
    const targetDriverId = asNonEmptyString(req.body?.targetDriverId);
    const rawNow = asPositiveInt(req.body?.now);
    const offerWaitTimeoutMs = Math.min(
      Math.max(asPositiveInt(req.body?.offerWaitTimeoutMs) ?? 5_000, 1_000),
      15_000
    );

    if (!rideId) {
      return res.status(400).json({ error: "Expected rideId." });
    }

    if (typeof workflow?.scheduledDispatch?.claimDue !== "function") {
      return res.status(503).json({
        error: "Scheduled dispatch audit controls are unavailable.",
      });
    }
    if (typeof workflow?.driverOffers?.listByRideId !== "function") {
      return res.status(503).json({
        error: "Driver offer audit controls are unavailable.",
      });
    }

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (error) {
      logger?.error?.({
        event: "admin_test_real_dispatch_lookup_failed",
        rideId,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to load ride." });
    }

    if (!ride) {
      return res.status(404).json({ error: "Ride not found." });
    }

    if (ride.scheduleType !== "scheduled" || ride.rideType !== "shared") {
      return res.status(409).json({
        error: "Ride is not a shared scheduled ride.",
      });
    }

    const currentStatus = asNonEmptyString(ride.status)?.toLowerCase() ?? "";
    if (currentStatus !== "scheduled_confirmed" && currentStatus !== "waiting") {
      return res.status(409).json({
        error: "Ride must be scheduled_confirmed or waiting to open real dispatch.",
        status: currentStatus,
      });
    }

    const matching = readMatchingConfigFromEnv();
    const deliveryNow = rawNow ?? Date.now();
    const simulatedDispatchNow = Math.max(
      deliveryNow,
      asPositiveInt(ride.dispatchAt) ?? deliveryNow
    );

    try {
      if (currentStatus === "scheduled_confirmed") {
        await workflow.scheduledDispatch.claimDue({
          now: simulatedDispatchNow,
          limit: 1,
          stepMeters: matching.stepMeters,
          maxMeters: matching.maxMeters,
          stepIntervalMs: matching.stepIntervalMs,
        });
      }

      ride = await rides.getRideById(rideId);
      if (!ride || ride.status !== "waiting") {
        return res.status(409).json({
          error: "Ride did not enter waiting/searching after real dispatch.",
          status: ride?.status ?? null,
        });
      }

      await rideRequestedHandler(
        {
          aggregateId: rideId,
          payloadJson: { rideId },
        },
        {
          stores: {
            rides,
            workflow,
            driverLocations,
          },
          driverDirectory,
          logger,
          workerId: "admin_real_dispatch_hook",
          now: () => deliveryNow,
          realtimePublisher: realtimePublisher ?? {
            async publishRideState() {
              return { ok: true, skipped: true };
            },
          },
        }
      );
    } catch (error) {
      logger?.error?.({
        event: "admin_test_real_dispatch_open_failed",
        rideId,
        err: String(error),
      });
      return res.status(500).json({ error: "Failed to open real scheduled dispatch." });
    }

    const deadline = Date.now() + offerWaitTimeoutMs;
    let offers = [];
    while (Date.now() <= deadline) {
      try {
        offers = await workflow.driverOffers.listByRideId(rideId);
      } catch (error) {
        logger?.error?.({
          event: "admin_test_real_dispatch_offer_list_failed",
          rideId,
          err: String(error),
        });
        return res.status(500).json({ error: "Failed to inspect driver offers." });
      }

      const pendingOffers = (offers ?? []).filter((offer) => offer?.status === "pending");
      const targetFound =
        targetDriverId == null
          ? pendingOffers.length > 0
          : pendingOffers.some((offer) => offer?.driverId === targetDriverId);
      if (targetFound) break;

      await sleep(250);
    }

    try {
      ride = await rides.getRideById(rideId);
    } catch (_) {}

    const pendingOffers = (offers ?? []).filter((offer) => offer?.status === "pending");
    const targetDriverOffered =
      targetDriverId == null
        ? pendingOffers.length > 0
        : pendingOffers.some((offer) => offer?.driverId === targetDriverId);

    logger?.info?.({
      event: "admin_test_real_dispatch_opened",
      rideId,
      targetDriverId,
      pendingOfferCount: pendingOffers.length,
      targetDriverOffered,
    });

    return res.status(200).json({
      ok: true,
      ride: ride ? toAdminRideResponse(ride) : null,
      targetDriverId,
      targetDriverOffered,
      pendingOfferCount: pendingOffers.length,
      pendingDriverIds: pendingOffers
        .map((offer) => asNonEmptyString(offer?.driverId))
        .filter(Boolean),
    });
  };
}

module.exports = {
  advanceAdminScheduledRidePhase,
  inspectAdminDriverOfferNotification,
  openAdminScheduledRealDispatch,
  inspectAdminScheduledNotification,
  listAdminDrivers,
  listAdminRides,
  updateAdminRideStatus,
};
