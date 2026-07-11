const { randomUUID } = require("crypto");
const {
  readMatchingConfigFromEnv,
  radiusForRideAgeMs,
  radiusStepForRideAgeMs,
} = require("./matchingService");
const {
  readHybridFlags,
  shouldUseHybridWorkflow,
  shouldRunLegacySideEffects,
} = require("./hybridFlags");
const { buildRideStateSnapshot } = require("./services/rideStateSnapshot");
const {
  notifyRideAcceptedStudents,
  notifyRideStatusStudents,
} = require("./services/studentRideNotificationFanout");
const {
  createSharedScheduledPolicyReader,
  normalizeSharedScheduledPolicy,
  policyToRideConfigResponse,
} = require("./services/sharedScheduledPolicy");
const {
  ACCEPT_RIDE_RESULT_CODES,
  CREATE_RIDE_RESULT_CODES,
  buildAcceptRideResult,
  buildCreateRideResult,
  resolveCreateWorkflowFailureCode,
} = require("./services/rideWriteContracts");
const { toErrorLogFields } = require("./errorUtils");
const { apiObservability } = require("./services/apiObservability");
const { getRequestContext } = require("./requestContext");

const ALLOWED_STATUSES = new Set([
  "waiting_for_match",
  "scheduled_confirmed",
  "scheduled_dispatching",
  "waiting",
  "accepted",
  "picked_up",
  "in_progress",
  "completed",
  "cancelled",
  "missed",
]);
const ACTIVE_RIDE_STATUSES = [
  "waiting_for_match",
  "scheduled_confirmed",
  "scheduled_dispatching",
  "waiting",
  "accepted",
  "picked_up",
  "in_progress",
];
const DRIVER_ACCEPTED_RIDE_STATUSES = ["accepted", "picked_up", "in_progress"];
const MANUAL_PRICING_MESSAGE = "Please call driver for pricing";
const SCHEDULED_PICKUP_GRACE_WINDOW_MS = 5 * 60 * 1000;
const SHARED_ROUTE_BUSY_RETRY_DELAYS_MS = [
  [100, 250],
  [250, 600],
  [600, 1200],
  [1200, 2500],
];

function deferBackgroundTask(task) {
  const run = () => {
    Promise.resolve()
      .then(task)
      .catch(() => {
        // Callers must log task-specific failures inside the task.
      });
  };

  if (typeof setImmediate === "function") {
    setImmediate(run);
    return;
  }
  setTimeout(run, 0);
}

function resolveHybridFlags(overrides) {
  return overrides ?? readHybridFlags();
}

function scheduleInitialRideRequestNotifications({
  logger,
  notificationService,
  driverLocations,
  rideNotifications,
  fcmTokens,
  rideId,
  pickupLat,
  pickupLng,
  pickupName,
  destinationName,
  createdAt,
}) {
  const notifyNearbyRiders = notificationService?.notifyNearbyRidersNewRequest;
  if (typeof notifyNearbyRiders !== "function") {
    logger?.warn?.({
      event: "ride_initial_notification_skipped",
      rideId,
      reason: "notification_service_unavailable",
    });
    return;
  }

  deferBackgroundTask(async () => {
    try {
      const result = await notifyNearbyRiders({
        logger,
        driverLocations,
        rideNotifications,
        fcmTokens,
        pickupLat,
        pickupLng,
        pickupName,
        destinationName,
        rideId,
        createdAt,
      });
      logger?.info?.({
        event: "ride_initial_notification_dispatched",
        rideId,
        notifiedCount: result?.notifiedCount ?? null,
        eligibleCount: result?.eligibleCount ?? null,
        step: result?.step ?? null,
        radiusMeters: result?.radiusMeters ?? null,
      });
    } catch (e) {
      logger?.error?.({
        event: "ride_initial_notification_failed",
        rideId,
        err: String(e),
      });
    }
  });
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveRetryDelayMs(delay) {
  if (Array.isArray(delay)) {
    const min = Math.max(0, Math.trunc(asNumber(delay[0]) ?? 0));
    const max = Math.max(min, Math.trunc(asNumber(delay[1]) ?? min));
    return min + Math.floor(Math.random() * (max - min + 1));
  }
  return Math.max(0, Math.trunc(asNumber(delay) ?? 0));
}

function isSharedRouteBusyResult(result) {
  return result?.ok !== true && result?.reason === "shared_route_busy";
}

async function createWorkflowRideRequestWithSharedRouteBusyRetry({
  createRideRequest,
  payload,
  rideType,
  retryDelays = SHARED_ROUTE_BUSY_RETRY_DELAYS_MS,
  retrySleep = sleep,
  logger,
}) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await createRideRequest(payload);
    if (rideType !== "shared" || !isSharedRouteBusyResult(result)) {
      return result;
    }

    const delayConfig = retryDelays[attempt];
    if (delayConfig == null) {
      return result;
    }

    const delayMs = resolveRetryDelayMs(delayConfig);
    logger?.warn?.({
      event: "shared_route_busy_retry",
      rideId: payload.rideId,
      pickupId: payload.pickupId ?? null,
      destinationId: payload.destinationId ?? null,
      attempt: attempt + 1,
      nextAttempt: attempt + 2,
      delayMs,
    });
    if (delayMs > 0) {
      await retrySleep(delayMs);
    }
  }
}

function asPositiveInt(value) {
  const parsed = asNumber(value);
  if (parsed == null) return null;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : null;
}

function asNonNegativeInt(value) {
  const parsed = asNumber(value);
  if (parsed == null) return null;
  const normalized = Math.trunc(parsed);
  return normalized >= 0 ? normalized : null;
}

function formatDispatchLeadMinutes(minutes) {
  const safeMinutes = Math.max(1, Math.trunc(Number(minutes) || 0));
  if (safeMinutes % 60 === 0) {
    const hours = safeMinutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return safeMinutes === 1 ? "1 minute" : `${safeMinutes} minutes`;
}

function scheduledDispatchCutoffMessage(minutes) {
  return (
    `Shared rides close ${formatDispatchLeadMinutes(minutes)} before pickup. ` +
    "For trips this soon, request a private ride instead."
  );
}

function scheduledBookingCutoffMessage(dispatchLeadMinutes, bookingCutoffBufferMinutes) {
  return scheduledDispatchCutoffMessage(dispatchLeadMinutes + bookingCutoffBufferMinutes);
}

function getRideConfig({ configStore, entitlements, env = process.env, policyReader } = {}) {
  const readPolicy =
    policyReader ??
    createSharedScheduledPolicyReader({
      configStore: configStore ?? entitlements,
      env,
    });
  return async (_req, res) => {
    const policy = await readPolicy();
    res.set?.("Cache-Control", "public, max-age=30, stale-while-revalidate=300");
    return res.status(200).json(policyToRideConfigResponse(policy));
  };
}

function normalizeScheduledBatchAlternatives(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const scheduledDate = asNonEmptyString(item.scheduledDate);
      const scheduledTimeLabel = asScheduledTimeLabel(item.scheduledTimeLabel);
      const scheduledDepartureAt = asPositiveInt(item.scheduledDepartureAt);
      const latestArrivalAt = asPositiveInt(item.latestArrivalAt);
      const dispatchAt = asPositiveInt(item.dispatchAt);
      const batchCapacity = asPositiveInt(item.batchCapacity);
      const availableSeats = asPositiveInt(item.availableSeats) ?? 0;
      if (!scheduledDate || !scheduledTimeLabel || !scheduledDepartureAt || availableSeats < 1) {
        return null;
      }
      return {
        scheduledDate,
        scheduledTimeLabel,
        scheduledDepartureAt,
        latestArrivalAt,
        dispatchAt,
        batchCapacity,
        bookedSeats: Math.max(0, Math.trunc(Number(item.bookedSeats) || 0)),
        availableSeats,
      };
    })
    .filter(Boolean);
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asScheduledTimeLabel(value) {
  const label = asNonEmptyString(value);
  if (label == null) return null;
  return /^(1[0-2]|[1-9]):([0-5][0-9]) (AM|PM)$/.test(label) ? label : null;
}

function parseScheduledDate(value) {
  const date = asNonEmptyString(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, value: date };
}

function scheduledTimeLabelToMinutes(label) {
  const match = /^(\d{1,2}):([0-5][0-9]) (AM|PM)$/.exec(label ?? "");
  if (!match) return null;
  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  const period = match[3];
  if (!Number.isInteger(hour12) || hour12 < 1 || hour12 > 12) return null;
  const hour24 =
    period === "PM" ? (hour12 === 12 ? 12 : hour12 + 12) : hour12 === 12 ? 0 : hour12;
  return hour24 * 60 + minute;
}

function formatDateWithOffset(timestampMs, utcOffsetMinutes) {
  return new Date(timestampMs + utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

function deriveScheduledRideSnapshot({ scheduledDate, scheduledTimeLabel, policy, now }) {
  const date = parseScheduledDate(scheduledDate);
  const minutes = scheduledTimeLabelToMinutes(scheduledTimeLabel);
  if (!date || minutes == null) return null;
  if (minutes < policy.startMinutes || minutes > policy.endMinutes) return null;
  if ((minutes - policy.startMinutes) % policy.intervalMinutes !== 0) return null;

  const departureAt =
    Date.UTC(date.year, date.month - 1, date.day, 0, minutes) -
    policy.utcOffsetMinutes * 60_000;
  const latestArrivalAt = departureAt + policy.latestArrivalWindowMinutes * 60_000;
  const dispatchAt = departureAt - policy.dispatchLeadMinutes * 60_000;
  const today = formatDateWithOffset(now, policy.utcOffsetMinutes);
  const todayParsed = parseScheduledDate(today);
  const scheduledDayStart =
    Date.UTC(date.year, date.month - 1, date.day) - policy.utcOffsetMinutes * 60_000;
  const todayStart =
    Date.UTC(todayParsed.year, todayParsed.month - 1, todayParsed.day) -
    policy.utcOffsetMinutes * 60_000;
  const dayOffset = Math.floor((scheduledDayStart - todayStart) / 86_400_000);
  if (dayOffset < 0 || dayOffset > policy.bookingDaysAhead) return null;

  return {
    scheduledDate: date.value,
    scheduledTimeLabel,
    scheduledDepartureAt: departureAt,
    latestArrivalAt,
    dispatchAt,
  };
}

function timestampDoesNotMatch(body, key, serverValue) {
  if (!Object.prototype.hasOwnProperty.call(body, key) || body[key] == null) {
    return false;
  }
  const parsed = asPositiveInt(body[key]);
  return parsed == null || parsed !== serverValue;
}

function respondWithWriteOutcome({
  res,
  logger,
  event,
  route,
  startedAt,
  outcome,
  reason = null,
  httpStatus,
  payload,
  meta = {},
}) {
  const requestId = getRequestContext()?.requestId ?? res?.locals?.requestId ?? null;
  const durationMs = Math.max(0, Date.now() - startedAt);

  apiObservability.recordRouteResult({
    route,
    outcome,
    httpStatus,
    durationMs,
    reason,
  });

  const logLevel =
    outcome === "server_error" ? "error" : outcome === "success" ? "info" : "warn";
  logger?.[logLevel]?.({
    event,
    requestId,
    route,
    outcome,
    reason,
    httpStatus,
    durationMs,
    ...meta,
  });

  return res.status(httpStatus).json(payload);
}

function respondRideWriteContract({
  res,
  logger,
  event,
  route,
  startedAt,
  contract,
  meta = {},
}) {
  return respondWithWriteOutcome({
    res,
    logger,
    event,
    route,
    startedAt,
    outcome: contract.outcome,
    reason: contract.reason,
    httpStatus: contract.httpStatus,
    payload: contract.payload,
    meta: {
      contractCode: contract.code,
      ...meta,
    },
  });
}
function createRideRequest({
  rides,
  workflow,
  logger,
  notificationService,
  driverLocations,
  rideNotifications,
  fcmTokens,
  hybridFlags,
  sharedRouteBusyRetryDelays,
  sharedRouteBusyRetrySleep,
  entitlements,
  configStore,
  policyReader,
}) {
  const readPolicy =
    policyReader ??
    createSharedScheduledPolicyReader({
      configStore: configStore ?? entitlements,
    });
  return async (req, res) => {
    const startedAt = Date.now();
    const route = "POST /ride-requests";
    const body = req.body ?? {};

    const providedId = typeof body.id === "string" ? body.id.trim() : "";
    const id = providedId.length > 0 ? providedId : `ride_${randomUUID()}`;

    const pickupLat = asNumber(body.pickupLat);
    const pickupLng = asNumber(body.pickupLng);
    const pickupId = asNonEmptyString(body.pickupId);
    const pickupName = asNonEmptyString(body.pickupName);
    const destLat = asNumber(body.destLat) ?? 0;
    const destLng = asNumber(body.destLng) ?? 0;
    const destinationId = asNonEmptyString(body.destinationId);
    const destinationName = asNonEmptyString(body.destinationName);
    const studentName = asNonEmptyString(body.studentName);
    const studentPhone = asNonEmptyString(body.studentPhone);
    const rideType = body.rideType === "shared" ? "shared" : "private";
    const scheduleType = body.scheduleType === "scheduled" ? "scheduled" : "on_demand";
    const studentId = req.user?.uid ?? null;
    const flags = resolveHybridFlags(hybridFlags);
    const useHybridCreateWorkflow =
      shouldUseHybridWorkflow(flags) && typeof workflow?.rides?.createRideRequest === "function";
    const workflowMode = useHybridCreateWorkflow ? "hybrid" : "legacy";

    function respondCreateContract(code, options = {}, extraMeta = {}) {
      const contract = buildCreateRideResult({ code, ...options });
      return respondRideWriteContract({
        res,
        logger,
        event: "ride_create_result",
        route,
        startedAt,
        contract,
        meta: {
          rideId: id,
          studentId,
          rideType,
          scheduleType,
          workflow: workflowMode,
          ...extraMeta,
        },
      });
    }

    let policy;
    try {
      policy = await readPolicy();
    } catch (e) {
      logger?.warn?.({
        event: "shared_scheduled_policy_read_failed",
        err: String(e),
      });
      policy = normalizeSharedScheduledPolicy();
    }
    const seatCapacity = policy.sharedRideSeatCapacity;
    const sharedScheduledDepartureFleetLimit = policy.maxDriversPerDeparture;
    const sharedScheduledDispatchLeadMinutes = policy.dispatchLeadMinutes;
    const sharedScheduledBookingCutoffBufferMinutes = policy.bookingCutoffBufferMinutes;
    const sharedScheduledBookingCutoffBufferMs =
      sharedScheduledBookingCutoffBufferMinutes * 60_000;
    const scheduledBatchCapacity = seatCapacity * sharedScheduledDepartureFleetLimit;
    const seatCount = rideType === "shared" ? asPositiveInt(body.seatCount) : 1;
    const scheduleRawProvided = Object.prototype.hasOwnProperty.call(body, "scheduledTimeLabel");
    const scheduleValue = body.scheduledTimeLabel;
    const scheduleMeaningfullyProvided =
      typeof scheduleValue === "string" ? scheduleValue.trim().length > 0 : scheduleValue != null;
    const scheduledTimeLabel = asScheduledTimeLabel(scheduleValue);
    const scheduledDate = asNonEmptyString(body.scheduledDate);
    const now = Date.now();
    const scheduledSnapshot =
      scheduleType === "scheduled"
        ? deriveScheduledRideSnapshot({
            scheduledDate,
            scheduledTimeLabel,
            policy,
            now,
          })
        : null;
    const scheduledDepartureAt = scheduledSnapshot?.scheduledDepartureAt ?? null;
    const latestArrivalAt = scheduledSnapshot?.latestArrivalAt ?? null;
    const effectiveDispatchAt =
      scheduleType === "scheduled"
        ? scheduledSnapshot?.dispatchAt ?? null
        : asPositiveInt(body.dispatchAt);
    const scheduleGroupKey = asNonEmptyString(body.scheduleGroupKey);
    res.locals = res.locals ?? {};
    res.locals.trace = {
      rideId: id,
      studentId,
      operation: "create_ride_request",
    };

    if (pickupLat == null || pickupLng == null || pickupName == null || destinationName == null) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_PAYLOAD);
    }
    if (scheduleRawProvided && scheduleMeaningfullyProvided && scheduledTimeLabel == null) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_TIME_LABEL);
    }
    if (scheduleType === "scheduled" && rideType !== "shared") {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_PRIVATE_RIDE);
    }
    if (scheduleType === "scheduled" && !policy.enabled) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_DISABLED);
    }
    if (scheduleType === "scheduled" && scheduledSnapshot == null) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE);
    }
    if (
      scheduleType === "scheduled" &&
      (timestampDoesNotMatch(body, "scheduledDepartureAt", scheduledDepartureAt) ||
        timestampDoesNotMatch(body, "latestArrivalAt", latestArrivalAt) ||
        timestampDoesNotMatch(body, "dispatchAt", effectiveDispatchAt))
    ) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE_POLICY);
    }
    if (
      scheduleType === "scheduled" &&
      rideType === "shared" &&
      effectiveDispatchAt - sharedScheduledBookingCutoffBufferMs <= now
    ) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.SCHEDULED_CUTOFF_PASSED, {
        scheduledCutoffMessage: scheduledBookingCutoffMessage(
          sharedScheduledDispatchLeadMinutes,
          sharedScheduledBookingCutoffBufferMinutes
        ),
      });
    }
    if (rideType === "shared") {
      if (pickupId == null || destinationId == null) {
        return respondCreateContract(CREATE_RIDE_RESULT_CODES.SHARED_ROUTE_IDS_REQUIRED);
      }
      if (seatCount == null || seatCount < 1 || seatCount > seatCapacity) {
        return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT, {
          seatCapacity,
          requestedSeats: seatCount ?? null,
        });
      }
    }
    if (scheduleType === "scheduled" && !useHybridCreateWorkflow) {
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_WORKFLOW_UNAVAILABLE);
    }
    const matching = readMatchingConfigFromEnv();
    let createdRideId = id;
    try {
      if (useHybridCreateWorkflow) {
        const workflowCreatePayload = {
          rideId: id,
          pickupId,
          pickupName,
          pickupLat,
          pickupLng,
          destinationId,
          destLat,
          destLng,
          destinationName,
          studentId,
          studentName: studentName ?? null,
          studentPhone: studentPhone ?? null,
          scheduledTimeLabel,
          rideType,
          seatCount: seatCount ?? 1,
          seatCapacity,
          scheduleType,
          scheduledDate,
          scheduledDepartureAt,
          latestArrivalAt,
          dispatchAt: effectiveDispatchAt,
          scheduleGroupKey,
          scheduledBatchCapacity,
          scheduledDispatchLeadMinutes: sharedScheduledDispatchLeadMinutes,
          scheduledBookingCutoffBufferMinutes: sharedScheduledBookingCutoffBufferMinutes,
          scheduledLatestArrivalWindowMinutes: policy.latestArrivalWindowMinutes,
          scheduledAlternativeLimit: policy.alternativeLimit,
          createdAt: now,
          updatedAt: now,
          stepMeters: matching.stepMeters,
          maxMeters: matching.maxMeters,
          stepIntervalMs: matching.stepIntervalMs,
        };
        const result = await createWorkflowRideRequestWithSharedRouteBusyRetry({
          createRideRequest: workflow.rides.createRideRequest.bind(workflow.rides),
          payload: workflowCreatePayload,
          rideType,
          retryDelays: sharedRouteBusyRetryDelays,
          retrySleep: sharedRouteBusyRetrySleep,
          logger,
        });

        if (result?.ok !== true) {
          const contractCode = resolveCreateWorkflowFailureCode(result?.reason);

          if (contractCode === CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID) {
            const existing = await rides.getRideById(id);
            if (existing && existing.studentId != null && existing.studentId === studentId) {
              return respondCreateContract(
                CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID_EXISTING_RETURNED,
                { ride: toRideStatusResponse(existing) }
              );
            }
            return respondCreateContract(CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID);
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS) {
            const existingActiveRide =
              studentId == null
                ? null
                : await rides.getLatestActiveRideByStudent(studentId, ACTIVE_RIDE_STATUSES);
            if (existingActiveRide?.id === id) {
              return respondCreateContract(
                CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTING_RETURNED,
                { ride: toRideStatusResponse(existingActiveRide) }
              );
            }
            return respondCreateContract(CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS, {
              activeRide: existingActiveRide ? toRideStatusResponse(existingActiveRide) : null,
            });
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT) {
            const refreshedPolicy = await readPolicy({ force: true });
            const effectiveSeatCapacity =
              asPositiveInt(result.seatCapacity) ?? refreshedPolicy.sharedRideSeatCapacity;
            return respondCreateContract(CREATE_RIDE_RESULT_CODES.INVALID_SHARED_SEAT_COUNT, {
              seatCapacity: effectiveSeatCapacity,
              requestedSeats: result.requestedSeats ?? seatCount ?? null,
            });
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.SCHEDULED_RIDE_DISABLED) {
            await readPolicy({ force: true });
            return respondCreateContract(contractCode);
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.INVALID_SCHEDULED_RIDE_POLICY) {
            await readPolicy({ force: true });
            return respondCreateContract(contractCode, {
              scheduledPolicyErrorMessage:
                "This scheduled time is no longer available under current policy.",
            });
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.SCHEDULED_CUTOFF_PASSED) {
            return respondCreateContract(contractCode, {
              scheduledCutoffMessage: scheduledBookingCutoffMessage(
                sharedScheduledDispatchLeadMinutes,
                sharedScheduledBookingCutoffBufferMinutes
              ),
            });
          }

          if (contractCode === CREATE_RIDE_RESULT_CODES.SCHEDULED_BATCH_FULL) {
            return respondCreateContract(contractCode, {
              batchCapacity: result.batchCapacity ?? scheduledBatchCapacity,
              bookedSeats: result.bookedSeats ?? null,
              requestedSeats: result.requestedSeats ?? seatCount ?? 1,
              alternatives: normalizeScheduledBatchAlternatives(result.alternatives),
            });
          }

          if (contractCode !== CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR) {
            return respondCreateContract(contractCode);
          }

          throw new Error(`workflow_create_failed:${result?.reason ?? "unknown"}`);
        }
        createdRideId = result.rideId ?? id;
      } else {
        await rides.insertRide({
          id,
          pickupId,
          pickupName,
          pickupLat,
          pickupLng,
          destinationId,
          destLat,
          destLng,
          destinationName,
          status: "waiting",
          rideType: "private",
          seatCount: 1,
          seatCapacity: 1,
          passengerCount: 1,
          scheduleType,
          scheduledDate,
          scheduledDepartureAt,
          latestArrivalAt,
          dispatchAt: effectiveDispatchAt,
          scheduleGroupKey,
          studentId,
          studentName: studentName ?? null,
          studentPhone: studentPhone ?? null,
          scheduledTimeLabel,
          driverId: null,
          driverName: null,
          driverPhone: null,
          vehicleInfo: null,
          createdAt: now,
          updatedAt: now,
        });
      }
    } catch (e) {
      try {
        const existing = await rides.getRideById(id);
        if (existing) {
          if (existing.studentId != null && existing.studentId === studentId) {
            return respondCreateContract(
              CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID_EXISTING_RETURNED,
              { ride: toRideStatusResponse(existing) }
            );
          }
          return respondCreateContract(CREATE_RIDE_RESULT_CODES.DUPLICATE_RIDE_ID);
        }
        const existingActiveRide =
          studentId == null
            ? null
            : await rides.getLatestActiveRideByStudent(studentId, ACTIVE_RIDE_STATUSES);
        if (existingActiveRide) {
          return respondCreateContract(CREATE_RIDE_RESULT_CODES.ACTIVE_RIDE_EXISTS, {
            activeRide: toRideStatusResponse(existingActiveRide),
          });
        }
      } catch (_) {}

      logger?.error?.({
        event: "ride_create_failed",
        rideId: id,
        studentId,
        operation: "create_ride_request",
        workflow: workflowMode,
        ...toErrorLogFields(e),
      });
      return respondCreateContract(CREATE_RIDE_RESULT_CODES.INTERNAL_ERROR);
    }

    logger?.info?.({
      event: "ride_created",
      rideId: createdRideId,
      studentId,
      rideType,
      workflow: shouldUseHybridWorkflow(flags) ? "hybrid" : "legacy",
    });

    let created = null;
    try {
      created = await rides.getRideById(createdRideId);
    } catch (_) {}

    if (created?.status === "waiting" && shouldRunLegacySideEffects(flags)) {
      scheduleInitialRideRequestNotifications({
        logger,
        notificationService,
        driverLocations,
        rideNotifications,
        fcmTokens,
        pickupLat,
        pickupLng,
        pickupName,
        destinationName,
        rideId: createdRideId,
        createdAt: created?.createdAt ?? now,
      });
    }

    return respondCreateContract(CREATE_RIDE_RESULT_CODES.RIDE_CREATED, {
      ride: created,
    });
  };
}

async function loadAssignedDriverLocation({ ride, driverLocations }) {
  const driverId = asNonEmptyString(ride?.driverId);
  if (!driverId || typeof driverLocations?.getByDriverId !== "function") {
    return null;
  }
  try {
    const location = await driverLocations.getByDriverId(driverId);
    return location?.driverId === driverId ? location : null;
  } catch (_) {
    return null;
  }
}

async function loadActiveRidePassengers({ ride, ridePassengers }) {
  if (!ride || ride.rideType !== "shared") return [];
  if (typeof ridePassengers?.listActiveByRideId !== "function") return [];
  try {
    return await ridePassengers.listActiveByRideId(ride.id);
  } catch (_) {
    return [];
  }
}

async function loadRidePassengers({ ride, ridePassengers }) {
  if (!ride || ride.rideType !== "shared") return [];
  if (typeof ridePassengers?.listByRideId !== "function") return [];
  try {
    return await ridePassengers.listByRideId(ride.id);
  } catch (_) {
    return [];
  }
}

function isSharedScheduledRide(ride) {
  return (
    !!ride &&
    (ride.rideType ?? "private") === "shared" &&
    (ride.scheduleType ?? "on_demand") === "scheduled"
  );
}

function passengerScopedScheduledRide(ride, passenger) {
  if (!isSharedScheduledRide(ride) || !passenger) {
    return ride;
  }

  const passengerStatus = (passenger.status ?? ride.passengerStatus ?? "")
    .toString()
    .trim()
    .toLowerCase();
  const scopedRide = {
    ...ride,
    passengerId: passenger.id ?? ride.passengerId ?? null,
    passengerStatus: passenger.status ?? ride.passengerStatus ?? null,
    passengerSeatCount: passenger.seatCount ?? ride.passengerSeatCount ?? null,
    passengerPaymentStatus:
      passenger.paymentStatus ?? ride.passengerPaymentStatus ?? null,
    passengerPayableAmountNaira:
      passenger.payableAmountNaira ?? ride.passengerPayableAmountNaira ?? null,
    passengerStudentName:
      passenger.studentName ?? ride.passengerStudentName ?? ride.studentName ?? null,
    passengerStudentPhone:
      passenger.studentPhone ?? ride.passengerStudentPhone ?? ride.studentPhone ?? null,
    passengerNoShowGraceStartedAt:
      passenger.noShowGraceStartedAt ?? ride.passengerNoShowGraceStartedAt ?? null,
    passengerNoShowGraceEndsAt:
      passenger.noShowGraceEndsAt ?? ride.passengerNoShowGraceEndsAt ?? null,
    passengerCreatedAt: passenger.createdAt ?? ride.passengerCreatedAt ?? null,
    passengerUpdatedAt: passenger.updatedAt ?? ride.passengerUpdatedAt ?? null,
  };

  if (passengerStatus !== "cancelled" && passengerStatus !== "missed") {
    return scopedRide;
  }

  const terminalStatus = passengerStatus === "missed" ? "missed" : "cancelled";
  return {
    ...scopedRide,
    status: terminalStatus,
    studentStatusDetail: passengerStatus === "missed" ? "missed_ride" : "cancelled",
    seatCount: passenger.seatCount ?? scopedRide.seatCount ?? 1,
    passengerCount: 1,
    studentId: passenger.studentId ?? scopedRide.studentId ?? null,
    studentName: passenger.studentName ?? scopedRide.studentName ?? null,
    studentPhone: passenger.studentPhone ?? scopedRide.studentPhone ?? null,
    paymentStatus: passenger.paymentStatus ?? scopedRide.paymentStatus ?? null,
    payableAmountNaira:
      passenger.payableAmountNaira ?? scopedRide.payableAmountNaira ?? null,
    graceWindowEndsAt:
      passenger.noShowGraceEndsAt ?? scopedRide.graceWindowEndsAt ?? null,
    driverId: passengerStatus === "cancelled" ? null : (scopedRide.driverId ?? null),
    driverName:
      passengerStatus === "cancelled" ? null : (scopedRide.driverName ?? null),
    driverPhone:
      passengerStatus === "cancelled" ? null : (scopedRide.driverPhone ?? null),
    vehicleInfo:
      passengerStatus === "cancelled" ? null : (scopedRide.vehicleInfo ?? null),
    cancelledAt:
      passengerStatus === "cancelled"
        ? (passenger.updatedAt ?? scopedRide.cancelledAt ?? scopedRide.updatedAt ?? null)
        : (scopedRide.cancelledAt ?? null),
    updatedAt: passenger.updatedAt ?? scopedRide.updatedAt ?? null,
  };
}

function passengerFromRideMetadata(ride, studentId) {
  const passengerStatus = (ride?.passengerStatus ?? "").toString().trim();
  if (!passengerStatus || !studentId) return null;
  return {
    id: ride.passengerId ?? null,
    rideId: ride.id,
    studentId,
    studentName: ride.passengerStudentName ?? ride.studentName ?? null,
    studentPhone: ride.passengerStudentPhone ?? ride.studentPhone ?? null,
    seatCount: ride.passengerSeatCount ?? 1,
    paymentStatus: ride.passengerPaymentStatus ?? null,
    payableAmountNaira: ride.passengerPayableAmountNaira ?? null,
    status: passengerStatus,
    noShowGraceStartedAt: ride.passengerNoShowGraceStartedAt ?? null,
    noShowGraceEndsAt: ride.passengerNoShowGraceEndsAt ?? null,
    createdAt: ride.passengerCreatedAt ?? null,
    updatedAt: ride.passengerUpdatedAt ?? null,
  };
}

async function resolveRideReadAccess({ ride, userId, ridePassengers }) {
  if (!ride || !userId) return { allowed: false, passengers: null, passenger: null };
  if (ride.driverId === userId) {
    return { allowed: true, passengers: null, passenger: null };
  }
  if (ride.rideType !== "shared") {
    return ride.studentId === userId
      ? { allowed: true, passengers: null, passenger: null }
      : { allowed: false, passengers: null, passenger: null };
  }

  const passengers = await loadActiveRidePassengers({ ride, ridePassengers });
  const activePassenger = passengers.find((passenger) => passenger.studentId === userId);
  if (activePassenger) {
    return {
      allowed: true,
      passengers,
      passenger: activePassenger,
    };
  }

  if (!isSharedScheduledRide(ride)) {
    return ride.studentId === userId
      ? { allowed: true, passengers, passenger: null }
      : { allowed: false, passengers, passenger: null };
  }

  const allPassengers = await loadRidePassengers({ ride, ridePassengers });
  const passenger = allPassengers.find((item) => item.studentId === userId) ?? null;
  if (passenger) {
    return {
      allowed: true,
      passengers,
      passenger,
    };
  }

  return ride.studentId === userId
    ? { allowed: true, passengers, passenger: null }
    : { allowed: false, passengers, passenger: null };
}

function getRideStatus({ rides, ridePassengers, rideNotifications, workflow, hybridFlags, driverLocations }) {
  return async (req, res) => {
    const rideId = (req.params.rideId ?? "").toString().trim();
    const userId = req.user?.uid ?? null;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load ride." });
    }
    if (!ride) return res.status(404).json({ error: "Ride not found." });
    const access = await resolveRideReadAccess({ ride, userId, ridePassengers });
    if (!access.allowed) {
      return res.status(404).json({ error: "Ride not found." });
    }

    let searchProgress = null;
    if (ride.status === "waiting") {
      try {
        searchProgress = await buildRideSearchProgress({
          ride,
          rideNotifications,
          workflow,
          hybridFlags: resolveHybridFlags(hybridFlags),
        });
      } catch (_) {
        searchProgress = null;
      }
    }

    const driverLocation = await loadAssignedDriverLocation({
      ride,
      driverLocations,
    });
    const includePassengers = ride.driverId === userId;
    const scopedRide = passengerScopedScheduledRide(ride, access.passenger);
    const passengers = includePassengers
      ? access.passengers ?? await loadActiveRidePassengers({ ride, ridePassengers })
      : null;

    return res.status(200).json(
      toRideStatusResponse(scopedRide, {
        searchProgress,
        driverLocation,
        passengers,
        includePassengers,
      })
    );
  };
}

function getCurrentRide({ rides, driverLocations }) {
  return async (req, res) => {
    const studentId = req.user?.uid ?? null;
    if (!studentId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let ride;
    try {
      ride = await rides.getLatestActiveRideByStudent(studentId, ACTIVE_RIDE_STATUSES);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load current ride." });
    }

    const driverLocation = await loadAssignedDriverLocation({
      ride,
      driverLocations,
    });
    const scopedRide = passengerScopedScheduledRide(
      ride,
      passengerFromRideMetadata(ride, studentId)
    );

    return res.status(200).json({
      ride: scopedRide
        ? toRideStatusResponse(scopedRide, {
            driverLocation,
          })
        : null,
    });
  };
}

function getCurrentOrLatestScheduledRide({ rides, driverLocations }) {
  return async (req, res) => {
    const studentId = req.user?.uid ?? null;
    if (!studentId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let ride;
    try {
      ride = await rides.getCurrentOrLatestScheduledRideByStudent(
        studentId,
        ACTIVE_RIDE_STATUSES
      );
    } catch (_) {
      return res.status(500).json({ error: "Failed to load scheduled ride recovery state." });
    }

    const driverLocation = await loadAssignedDriverLocation({
      ride,
      driverLocations,
    });
    const scopedRide = passengerScopedScheduledRide(
      ride,
      passengerFromRideMetadata(ride, studentId)
    );

    return res.status(200).json({
      ride: scopedRide
        ? toRideStatusResponse(scopedRide, {
            driverLocation,
          })
        : null,
    });
  };
}

function getCurrentDriverRide({ rides, ridePassengers, driverLocations }) {
  return async (req, res) => {
    const driverId = req.user?.uid ?? null;
    if (!driverId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let ride;
    try {
      ride = await rides.getLatestActiveRideByDriver(driverId, ACTIVE_RIDE_STATUSES);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load current driver ride." });
    }

    const driverLocation = await loadAssignedDriverLocation({
      ride,
      driverLocations,
    });
    const passengers = await loadActiveRidePassengers({ ride, ridePassengers });

    return res.status(200).json({
      ride: ride
        ? toRideStatusResponse(ride, {
            driverLocation,
            passengers,
            includePassengers: true,
          })
        : null,
    });
  };
}

function getCurrentDriverAcceptedRides({ rides, ridePassengers, driverLocations }) {
  return async (req, res) => {
    const driverId = req.user?.uid ?? null;
    if (!driverId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    let rideRows = [];
    try {
      if (typeof rides.listRidesByDriver === "function") {
        rideRows = await rides.listRidesByDriver(driverId, DRIVER_ACCEPTED_RIDE_STATUSES, 50);
      } else if (typeof rides.listRidesByStatuses === "function") {
        const candidateRides = await rides.listRidesByStatuses({
          statuses: DRIVER_ACCEPTED_RIDE_STATUSES,
          limit: 50,
        });
        rideRows = candidateRides.filter((ride) => ride?.driverId === driverId);
      }
    } catch (_) {
      return res.status(500).json({ error: "Failed to load accepted rides." });
    }

    const driverLocation = await loadAssignedDriverLocation({
      ride: rideRows[0] ?? null,
      driverLocations,
    });
    const ridesResponse = await Promise.all(
      rideRows.map(async (ride) => {
        const passengers = await loadActiveRidePassengers({ ride, ridePassengers });
        return toRideStatusResponse(ride, {
          driverLocation,
          passengers,
          includePassengers: true,
        });
      })
    );

    return res.status(200).json({
      rides: ridesResponse,
    });
  };
}

function cancelSharedSeat({ rides, ridePassengers, workflow, logger }) {
  return async (req, res) => {
    const rideId = asNonEmptyString(req.params.rideId);
    const studentId = req.user?.uid ?? null;
    if (!rideId) return res.status(400).json({ error: "rideId is required." });
    if (!studentId) return res.status(401).json({ error: "Authentication required." });

    const now = Date.now();
    try {
      const originalRide = await rides.getRideById(rideId);
      const result = await workflow?.rides?.cancelSharedSeat?.({
        rideId,
        studentId,
        updatedAt: now,
        cancelledAt: now,
      });
      if (result?.ok !== true) {
        return res.status(409).json({
          error: "Shared ride can no longer be cancelled.",
          reason: result?.reason ?? "unknown",
        });
      }
      const groupRide = await rides.getRideById(rideId);
      const responseSourceRide = groupRide ?? originalRide;
      const isScheduledShared = isSharedScheduledRide(responseSourceRide ?? originalRide);
      let cancelledPassenger = null;
      if (isScheduledShared) {
        if (typeof ridePassengers?.getByRideAndStudent === "function") {
          cancelledPassenger = await ridePassengers.getByRideAndStudent({ rideId, studentId });
        } else if (typeof ridePassengers?.listByRideId === "function") {
          const passengers = await ridePassengers.listByRideId(rideId);
          cancelledPassenger =
            passengers.find((passenger) => passenger.studentId === studentId) ?? null;
        }
        cancelledPassenger ??= {
          rideId,
          studentId,
          studentName: result.studentName ?? null,
          studentPhone: result.studentPhone ?? null,
          seatCount: result.seatCount ?? 1,
          paymentStatus: result.paymentStatus ?? null,
          payableAmountNaira: result.payableAmountNaira ?? null,
          status: "cancelled",
          updatedAt: now,
        };
      }
      const responseRide = isScheduledShared
        ? passengerScopedScheduledRide(originalRide ?? groupRide, cancelledPassenger)
        : responseSourceRide;
      logger?.info?.({ event: "shared_ride_seat_cancelled", rideId, studentId });
      return res.status(200).json({
        ok: true,
        ride: responseRide ? toRideStatusResponse(responseRide) : null,
        groupRide: isScheduledShared && groupRide ? toRideStatusResponse(groupRide) : null,
      });
    } catch (e) {
      logger?.error?.({ event: "shared_ride_cancel_failed", rideId, studentId, err: String(e) });
      return res.status(500).json({ error: "Failed to cancel shared ride seat." });
    }
  };
}

function switchSharedSeatToPrivate({ rides, workflow, logger }) {
  return async (req, res) => {
    const rideId = asNonEmptyString(req.params.rideId);
    const studentId = req.user?.uid ?? null;
    if (!rideId) return res.status(400).json({ error: "rideId is required." });
    if (!studentId) return res.status(401).json({ error: "Authentication required." });

    const now = Date.now();
    const privateRideId = `ride_${randomUUID()}`;
    const matching = readMatchingConfigFromEnv();
    try {
      const result = await workflow?.rides?.switchSharedSeatToPrivate?.({
        rideId,
        privateRideId,
        studentId,
        updatedAt: now,
        cancelledAt: now,
        stepMeters: matching.stepMeters,
        maxMeters: matching.maxMeters,
        stepIntervalMs: matching.stepIntervalMs,
      });
      if (result?.ok !== true) {
        return res.status(409).json({
          error: "Shared ride can no longer be switched to private.",
          reason: result?.reason ?? "unknown",
        });
      }
      const privateRide = await rides.getRideById(result.privateRideId ?? privateRideId);
      logger?.info?.({
        event: "shared_ride_switched_to_private",
        rideId,
        privateRideId: privateRide?.id ?? privateRideId,
        studentId,
      });
      return res.status(200).json({
        ok: true,
        ride: privateRide ? toRideStatusResponse(privateRide) : null,
      });
    } catch (e) {
      logger?.error?.({ event: "shared_ride_switch_private_failed", rideId, studentId, err: String(e) });
      return res.status(500).json({ error: "Failed to switch shared ride to private." });
    }
  };
}

function markStudentNoShow({
  rides,
  workflow,
  logger,
  notificationService,
  fcmTokens,
  hybridFlags,
}) {
  return async (req, res) => {
    const rideId = asNonEmptyString(req.params.rideId);
    const driverId = req.user?.uid ?? null;
    if (!rideId) return res.status(400).json({ error: "rideId is required." });
    if (!driverId) return res.status(401).json({ error: "Authentication required." });

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load ride." });
    }
    if (!ride) return res.status(404).json({ error: "Ride not found." });

    if ((ride.scheduleType ?? "on_demand") !== "scheduled") {
      return res.status(409).json({ error: "Only scheduled rides support a pickup grace window." });
    }
    if ((ride.status ?? "").toString() !== "accepted") {
      return res.status(409).json({
        error: "Ride is not eligible for no-show handling.",
        status: ride.status ?? null,
      });
    }
    if (!ride.driverId || ride.driverId !== driverId) {
      return res.status(403).json({ error: "Only the assigned driver can mark a no-show." });
    }

    const scheduledDepartureAt = asPositiveInt(ride.scheduledDepartureAt);
    const now = Date.now();
    if (scheduledDepartureAt == null || now < scheduledDepartureAt) {
      return res.status(409).json({
        error: "The scheduled pickup time has not started yet.",
        scheduledDepartureAt,
      });
    }

    const graceWindowEndsAt = now + SCHEDULED_PICKUP_GRACE_WINDOW_MS;
    const flags = resolveHybridFlags(hybridFlags);

    let ok = false;
    try {
      if (shouldUseHybridWorkflow(flags) && workflow?.rides?.markStudentNoShow) {
        const result = await workflow.rides.markStudentNoShow({
          rideId,
          driverId,
          updatedAt: now,
          graceWindowEndsAt,
        });
        ok = result?.ok === true;
      } else if (typeof rides?.markStudentNoShow === "function") {
        ok = await rides.markStudentNoShow({
          rideId,
          driverId,
          updatedAt: now,
          graceWindowEndsAt,
        });
      }
    } catch (_) {
      return res.status(500).json({ error: "Failed to open the pickup grace window." });
    }

    if (!ok) {
      return res.status(409).json({
        error: "Ride is not eligible for no-show handling.",
        status: ride.status ?? null,
      });
    }

    let updatedRide = null;
    try {
      updatedRide = await rides.getRideById(rideId);
    } catch (_) {}

    logger?.info?.({
      event: "ride_grace_window_started",
      rideId,
      driverId,
      graceWindowEndsAt,
    });

    if (shouldRunLegacySideEffects(flags)) {
      try {
        await notificationService?.notifyStudentGraceWindowStarted?.({
          logger,
          studentId: updatedRide?.studentId ?? ride.studentId ?? null,
          rideId,
          graceWindowEndsAt,
          fcmTokens,
        });
      } catch (_) {}
    }

    return res.status(200).json({
      ok: true,
      ride: toRideStatusResponse(
        updatedRide ?? {
          ...ride,
          studentStatusDetail: "grace_window",
          graceWindowEndsAt,
          updatedAt: now,
        }
      ),
    });
  };
}

function acceptRide({
  rides,
  workflow,
  ridePassengers,
  routeFares,
  driverLocations,
  logger,
  notificationService,
  fcmTokens,
  hybridFlags,
}) {
  return async (req, res) => {
    const startedAt = Date.now();
    const route = "POST /accept-ride";
    const body = req.body ?? {};
    const rideId = asNonEmptyString(body.rideId);
    const driverId = asNonEmptyString(body.driverId);
    const driverName = asNonEmptyString(body.driverName);
    const driverPhone = asNonEmptyString(body.driverPhone);
    const vehicleInfo = typeof body.vehicleInfo === "string" ? body.vehicleInfo.trim() : null;
    const driverLatFromClient = asNumber(body.driverLat);
    const driverLngFromClient = asNumber(body.driverLng);
    const driverSampledAtMsFromClient = asPositiveInt(body.driverSampledAtMs);
    const tokenUid = req.user?.uid ?? null;
    const flags = resolveHybridFlags(hybridFlags);

    res.locals = res.locals ?? {};
    res.locals.trace = {
      rideId,
      driverId,
      operation: "accept_ride",
    };

    function respondAcceptContract(
      code,
      options = {},
      extraMeta = {},
      reasonOverride = null
    ) {
      const contract = buildAcceptRideResult({ code, ...options });
      return respondRideWriteContract({
        res,
        logger,
        event: "ride_accept_result",
        route,
        startedAt,
        contract: {
          ...contract,
          reason: reasonOverride ?? contract.reason,
        },
        meta: {
          rideId,
          driverId,
          driverUid: tokenUid,
          workflow: shouldUseHybridWorkflow(flags) ? "hybrid" : "legacy",
          ...extraMeta,
        },
      });
    }

    if (rideId == null || driverId == null || driverName == null || driverPhone == null) {
      return respondAcceptContract(ACCEPT_RIDE_RESULT_CODES.INVALID_PAYLOAD);
    }

    if (tokenUid && tokenUid !== driverId) {
      return respondAcceptContract(ACCEPT_RIDE_RESULT_CODES.DRIVER_AUTH_MISMATCH);
    }

    const now = Date.now();

    let accepted = null;
    let acceptResult = null;
    try {
      if (shouldUseHybridWorkflow(flags) && workflow?.rides?.claimRideAcceptance) {
        acceptResult = await workflow.rides.claimRideAcceptance({
          rideId,
          driverId,
          driverName,
          driverPhone,
          vehicleInfo,
          updatedAt: now,
        });
        if (acceptResult?.ok === true) {
          accepted = await rides.getRideById(rideId);
        } else {
          accepted = null;
        }
      } else {
        accepted = await rides.acceptRide({
          rideId,
          driverId,
          driverName,
          driverPhone,
          vehicleInfo,
          updatedAt: now,
        });
      }
    } catch (e) {
      logger?.error?.({ event: "ride_accept_failed", rideId, driverId, err: String(e) });
      return respondAcceptContract(ACCEPT_RIDE_RESULT_CODES.INTERNAL_ERROR);
    }

    if (!accepted) {
      if (acceptResult?.reason === "driver_active_ride_limit_reached") {
        return respondAcceptContract(
          ACCEPT_RIDE_RESULT_CODES.DRIVER_ACTIVE_RIDE_LIMIT_REACHED,
          {
            activeRideCount: acceptResult.activeRideCount ?? null,
            maxActiveRideCount: acceptResult.maxActiveRideCount ?? null,
          },
          {
            activeRideCount: acceptResult.activeRideCount ?? null,
            maxActiveRideCount: acceptResult.maxActiveRideCount ?? null,
          },
          "driver_active_ride_limit_reached"
        );
      }

      let ride = null;
      try {
        ride = await rides.getRideById(rideId);
      } catch (_) {}
      if (!ride) {
        return respondAcceptContract(ACCEPT_RIDE_RESULT_CODES.RIDE_NOT_FOUND);
      }
      return respondAcceptContract(
        ACCEPT_RIDE_RESULT_CODES.RIDE_UNAVAILABLE,
        { rideStatus: ride.status ?? null },
        { rideStatus: ride.status ?? null },
        ride.status ? `ride_unavailable:${ride.status}` : "ride_unavailable"
      );
    }

    logger?.info?.({ event: "ride_accepted", rideId, driverId });

    let fareDetails = null;
    let acceptedStateEventQueued = false;
    try {
      const driverLoc = await driverLocations?.getByDriverId?.(driverId);
      const storedDriverLat = asNumber(driverLoc?.lat);
      const storedDriverLng = asNumber(driverLoc?.lng);
      const storedDriverSampledAt =
        asPositiveInt(driverLoc?.sampledAt) ??
        asPositiveInt(driverLoc?.updatedAt);

      const shouldPreferClientLocation =
        driverLatFromClient != null &&
        driverLngFromClient != null &&
        (storedDriverLat == null ||
          storedDriverLng == null ||
          storedDriverSampledAt == null ||
          (driverSampledAtMsFromClient != null &&
            driverSampledAtMsFromClient >= storedDriverSampledAt));

      const driverLat = shouldPreferClientLocation
        ? driverLatFromClient
        : storedDriverLat ?? driverLatFromClient;
      const driverLng = shouldPreferClientLocation
        ? driverLngFromClient
        : storedDriverLng ?? driverLngFromClient;
      const straightLineDriverToPickupMeters =
        driverLat == null || driverLng == null
          ? null
          : haversineMeters(driverLat, driverLng, accepted.pickupLat, accepted.pickupLng);
      const driverToPickupMeters =
        straightLineDriverToPickupMeters == null
          ? null
          : estimateRouteMetersFromStraightLine(straightLineDriverToPickupMeters);
      const routeFare = await routeFares?.getRouteFare?.({
        pickupId: accepted.pickupId,
        destinationId: accepted.destinationId,
      });
      const routeBaseFareNaira = asNumber(routeFare?.baseFareNaira);
      const driverPickupSurchargeNaira =
        driverToPickupMeters == null
          ? null
          : calculateDriverPickupSurchargeNaira({ driverToPickupMeters });
      const fareNaira =
        routeBaseFareNaira == null
          ? null
          : routeBaseFareNaira + (driverPickupSurchargeNaira ?? 0);

      fareDetails = {
        driverToPickupMeters,
        routeBaseFareNaira,
        driverPickupSurchargeNaira,
        fareNaira,
        fareMessage: fareNaira == null ? MANUAL_PRICING_MESSAGE : null,
        fareCalculatedAt: now,
      };

      const fareDetailsWritten = await rides?.setFareDetails?.({
        rideId,
        ...fareDetails,
      });
      acceptedStateEventQueued = fareDetailsWritten === true;

      accepted = (await rides.getRideById(rideId)) ?? {
        ...accepted,
        ...fareDetails,
      };
    } catch (e) {
      logger?.error?.({ event: "fare_calculation_failed", rideId, driverId, err: String(e) });
    }

    if (
      !acceptedStateEventQueued &&
      shouldUseHybridWorkflow(flags) &&
      typeof workflow?.outbox?.enqueueEvent === "function"
    ) {
      try {
        const acceptedAt = accepted?.updatedAt ?? now;
        await workflow.outbox.enqueueEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.accepted",
          payloadJson: {
            rideId,
            driverId,
            acceptedAt,
            fareCalculatedAt: accepted?.fareCalculatedAt ?? null,
          },
          dedupeKey: `ride.accepted:${rideId}:${driverId}`,
          availableAt: acceptedAt,
          createdAt: acceptedAt,
        });
        acceptedStateEventQueued = true;
      } catch (e) {
        logger?.error?.({
          event: "ride_accepted_outbox_enqueue_failed",
          rideId,
          driverId,
          err: String(e),
        });
      }
    }

    if (shouldRunLegacySideEffects(flags)) {
      try {
        await notifyRideAcceptedStudents({
          notifier: notificationService,
          logger,
          fcmTokens,
          ride: accepted,
          ridePassengers,
        });
      } catch (_) {}
    }

    const passengers = await loadActiveRidePassengers({
      ride: accepted,
      ridePassengers,
    });

    return respondAcceptContract(
      ACCEPT_RIDE_RESULT_CODES.RIDE_ACCEPTED,
      {
        ride: {
          status: "accepted",
          rideId: accepted.id,
          rideType: accepted.rideType ?? "private",
          seatCount: accepted.seatCount ?? 1,
          passengerCount: accepted.passengerCount ?? 1,
          seatCapacity: accepted.seatCapacity ?? 1,
          passengers,
          studentName: accepted.studentName ?? null,
          studentPhone: accepted.studentPhone ?? null,
          driverId: accepted.driverId,
          driverName: accepted.driverName,
          driverPhone: accepted.driverPhone,
          vehicleInfo: accepted.vehicleInfo ?? null,
          scheduledTimeLabel: accepted.scheduledTimeLabel ?? null,
          scheduleType: accepted.scheduleType ?? "on_demand",
          scheduledDate: accepted.scheduledDate ?? null,
          scheduledDepartureAt: accepted.scheduledDepartureAt ?? null,
          latestArrivalAt: accepted.latestArrivalAt ?? null,
          dispatchAt: accepted.dispatchAt ?? null,
          scheduleGroupKey: accepted.scheduleGroupKey ?? null,
          driverToPickupMeters: accepted.driverToPickupMeters ?? null,
          routeBaseFareNaira: accepted.routeBaseFareNaira ?? null,
          driverPickupSurchargeNaira: accepted.driverPickupSurchargeNaira ?? null,
          fareNaira: accepted.fareNaira ?? null,
          fareMessage: accepted.fareMessage ?? null,
          fareCalculatedAt: accepted.fareCalculatedAt ?? null,
          updatedAt: accepted.updatedAt ?? null,
          stateVersion: accepted.stateVersion ?? null,
        },
      },
      {
        rideType: accepted.rideType ?? "private",
        scheduleType: accepted.scheduleType ?? "on_demand",
      }
    );
  };
}

function toRadians(deg) {
  return (deg * Math.PI) / 180.0;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const aLat1 = asNumber(lat1);
  const aLng1 = asNumber(lng1);
  const aLat2 = asNumber(lat2);
  const aLng2 = asNumber(lng2);

  if (aLat1 == null || aLng1 == null || aLat2 == null || aLng2 == null) {
    throw new Error("Invalid coordinates for distance calculation.");
  }

  const R = 6371000; // meters
  const dLat = toRadians(aLat2 - aLat1);
  const dLng = toRadians(aLng2 - aLng1);
  const rLat1 = toRadians(aLat1);
  const rLat2 = toRadians(aLat2);

  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLng / 2);

  const a = s1 * s1 + Math.cos(rLat1) * Math.cos(rLat2) * s2 * s2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const meters = R * c;

  if (!Number.isFinite(meters) || meters < 0) {
    throw new Error("Distance calculation failed.");
  }

  return meters;
}

function estimateRouteMetersFromStraightLine(straightLineMeters) {
  const meters = asNumber(straightLineMeters);
  if (meters == null || meters < 0) {
    throw new Error("Invalid straightLineMeters for route distance estimation.");
  }

  return meters * 1.5;
}

function calculateDriverPickupSurchargeNaira({ driverToPickupMeters }) {
  const meters = asNumber(driverToPickupMeters);
  if (meters == null || meters < 0) {
    throw new Error("Invalid driverToPickupMeters for fare calculation.");
  }

  if (meters <= 500) return 0;
  const proportionalSurchargeNaira = (meters / 1000) * 100;
  return Math.floor(proportionalSurchargeNaira / 10) * 10;
}

async function buildRideSearchProgress({ ride, rideNotifications, workflow, hybridFlags }) {
  if (!ride || ride.status !== "waiting") return null;

  if (
    shouldUseHybridWorkflow(hybridFlags) &&
    hybridFlags?.rideProgressSource === "hybrid" &&
    workflow?.rideSearchState?.getByRideId
  ) {
    const searchState = await workflow.rideSearchState.getByRideId(ride.id);
    if (searchState) {
      return {
        notifiedDriversCount: searchState.notifiedDriversCount ?? 0,
        currentStep: searchState.currentStep ?? null,
        maxStep: searchState.maxStep ?? null,
        currentRadiusMeters: searchState.currentRadiusMeters ?? null,
        maxRadiusMeters: searchState.maxRadiusMeters ?? null,
        lastNotifiedAt: searchState.lastNotifiedAt ?? null,
        lastNotifiedStep: searchState.lastNotifiedStep ?? null,
      };
    }
  }

  const now = Date.now();
  const {
    stepMeters,
    maxMeters,
    stepIntervalMs,
  } = readMatchingConfigFromEnv();
  const createdAt = asPositiveInt(ride.createdAt) ?? now;
  const ageMs = Math.max(0, now - createdAt);
  const currentRadiusMeters = radiusForRideAgeMs({
    rideAgeMs: ageMs,
    stepMeters,
    maxMeters,
    stepIntervalMs,
  });
  const currentStep = radiusStepForRideAgeMs({
    rideAgeMs: ageMs,
    stepMeters,
    maxMeters,
    stepIntervalMs,
  });
  const maxStep = Math.max(1, Math.ceil(maxMeters / stepMeters));

  const notificationRows = await rideNotifications?.listByRideId?.(ride.id) ?? [];
  const notifiedDriversCount = notificationRows.length;
  function intMax(value, fallback) {
    const normalized = asPositiveInt(value);
    if (normalized == null) return fallback;
    return fallback == null ? normalized : Math.max(fallback, normalized);
  }

  let lastNotifiedAt = null;
  let lastNotifiedStep = null;
  for (const row of notificationRows) {
    lastNotifiedAt = intMax(row?.lastNotifiedAt, lastNotifiedAt);
    lastNotifiedStep = intMax(row?.lastNotifiedStep, lastNotifiedStep);
  }

  return {
    notifiedDriversCount,
    currentStep,
    maxStep,
    currentRadiusMeters,
    maxRadiusMeters: maxMeters,
    lastNotifiedAt,
    lastNotifiedStep,
  };
}

function toRideStatusResponse(
  ride,
  {
    searchProgress = null,
    driverLocation = null,
    passengers = null,
    includePassengers = false,
  } = {}
) {
  return buildRideStateSnapshot(ride, {
    searchProgress,
    driverLocation,
    passengers,
    includePassengers,
  });
}

function updateRideStatus({
  rides,
  workflow,
  ridePassengers,
  logger,
  notificationService,
  fcmTokens,
  hybridFlags,
}) {
  return async (req, res) => {
    const body = req.body ?? {};
    const rideId = asNonEmptyString(body.rideId);
    const status = typeof body.status === "string" ? body.status.trim() : "";
    const driverId = asNonEmptyString(body.driverId);

    if (rideId == null || status.length === 0) {
      return res.status(400).json({ error: "Expected rideId and status." });
    }

    if (!ALLOWED_STATUSES.has(status)) {
      return res.status(400).json({
        error: "Invalid status.",
        allowed: Array.from(ALLOWED_STATUSES),
      });
    }

    let ride;
    try {
      ride = await rides.getRideById(rideId);
    } catch (_) {
      return res.status(500).json({ error: "Failed to load ride." });
    }
    if (!ride) return res.status(404).json({ error: "Ride not found." });

    const currentStatus = (ride.status ?? "").toString();
    const tokenUid = req.user?.uid ?? null;
    const now = Date.now();
    const flags = resolveHybridFlags(hybridFlags);
    const matching = readMatchingConfigFromEnv();

    // Cancellation rules:
    // - Student can cancel while 'waiting' or 'accepted'.
    // - Driver cancellation after acceptance reverts back to 'waiting' (Option A) and clears driver fields.
    // - No cancellations allowed once picked up/in progress/completed.
    if (status === "cancelled") {
      if (ride.rideType === "shared") {
        return res.status(403).json({
          error: "Shared rides cannot be cancelled through this endpoint.",
          code: "SHARED_RIDE_CANCEL_NOT_ALLOWED",
        });
      }

      if (currentStatus !== "waiting" && currentStatus !== "accepted") {
        return res.status(409).json({
          error: "Ride cannot be cancelled at this stage.",
          status: currentStatus,
        });
      }

      if (ride.studentId && tokenUid && tokenUid !== ride.studentId) {
        return res.status(403).json({ error: "Only the student can cancel this ride." });
      }

      try {
        if (shouldUseHybridWorkflow(flags) && workflow?.rides?.cancelWaitingOrAcceptedRide) {
          const result = await workflow.rides.cancelWaitingOrAcceptedRide({
            rideId,
            cancelledBy: "student",
            updatedAt: now,
            cancelledAt: now,
          });
          if (result?.ok !== true) {
            return res.status(409).json({
              error: "Ride cannot be cancelled at this stage.",
              status: currentStatus,
            });
          }
        } else {
          await rides.updateRideStatus({
            rideId,
            status: "cancelled",
            updatedAt: now,
            cancelledAt: now,
          });
        }
      } catch (_) {
        return res.status(500).json({ error: "Failed to cancel ride." });
      }
      logger?.info?.({ event: "ride_cancelled", rideId, by: tokenUid });

      if (shouldRunLegacySideEffects(flags)) {
        try {
          const cancelledRide = await rides.getRideById(rideId);
          await notifyRideStatusStudents({
            notifier: notificationService,
            logger,
            fcmTokens,
            ride: cancelledRide ?? {
              ...ride,
              status: "cancelled",
              cancelledAt: now,
              updatedAt: now,
            },
            ridePassengers,
            status: "cancelled",
          });
        } catch (_) {}
      }

      return res.status(200).json({ ok: true });
    }

    if (status === "waiting") {
      if (currentStatus !== "accepted") {
        return res.status(409).json({
          error: "Ride cannot be reverted to waiting from this status.",
          status: currentStatus,
        });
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

      let ok = false;
      try {
        if (shouldUseHybridWorkflow(flags) && workflow?.rides?.requeueAcceptedRide) {
          const result = await workflow.rides.requeueAcceptedRide({
            rideId,
            driverId,
            updatedAt: now,
            stepMeters: matching.stepMeters,
            maxMeters: matching.maxMeters,
            stepIntervalMs: matching.stepIntervalMs,
          });
          ok = result?.ok === true;
        } else {
          ok = await rides.revertAcceptedToWaiting({ rideId, driverId, updatedAt: now });
        }
      } catch (_) {}
      if (!ok) return res.status(409).json({ error: "Ride is no longer accepted by this driver." });

      logger?.info?.({ event: "ride_reverted_to_waiting", rideId, driverId });
      return res.status(200).json({ ok: true, status: "waiting" });
    }

    if (status === "completed") {
      if (currentStatus !== "accepted" && currentStatus !== "picked_up" && currentStatus !== "in_progress") {
        return res.status(409).json({
          error: "Ride cannot be completed from this status.",
          status: currentStatus,
        });
      }
      if (!ride.driverId || !tokenUid || tokenUid !== ride.driverId) {
        return res.status(403).json({ error: "Only the assigned driver can complete this ride." });
      }
    }

    if (status === "missed") {
      if ((ride.scheduleType ?? "on_demand") !== "scheduled" || currentStatus !== "accepted") {
        return res.status(409).json({
          error: "Ride cannot be marked missed from this status.",
          status: currentStatus,
        });
      }
      if (!ride.driverId || !tokenUid || tokenUid !== ride.driverId) {
        return res.status(403).json({ error: "Only the assigned driver can mark this ride missed." });
      }
    }

    if ((status === "picked_up" || status === "in_progress")) {
      if (!ride.driverId || !tokenUid || tokenUid !== ride.driverId) {
        return res.status(403).json({ error: "Only the assigned driver can update this ride." });
      }
    }

    try {
      if (shouldUseHybridWorkflow(flags) && workflow?.rides) {
        let result = null;
        if (status === "completed") {
          result = await workflow.rides.completeActiveRide({
            rideId,
            driverId: ride.driverId,
            updatedAt: now,
            completedAt: now,
          });
        } else if (status === "missed") {
          await rides.updateRideStatus({
            rideId,
            status,
            updatedAt: now,
          });
          result = { ok: true, rideId, status };
        } else {
          result = await workflow.rides.updateActiveRideProgress({
            rideId,
            driverId: ride.driverId,
            status,
            updatedAt: now,
          });
        }

        if (result?.ok !== true) {
          if (status === "completed") {
            return res.status(409).json({
              error: "Ride cannot be completed from this status.",
              status: currentStatus,
            });
          }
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
    } catch (_) {
      return res.status(500).json({ error: "Failed to update ride." });
    }

    let updatedRide = null;
    try {
      updatedRide = await rides.getRideById(rideId);
    } catch (_) {}

    logger?.info?.({
      event: "ride_status_updated",
      rideId,
      status,
      driverId: updatedRide?.driverId ?? null,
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

    return res.status(200).json({ ok: true });
  };
}

module.exports = {
  getRideConfig,
  createRideRequest,
  getRideStatus,
  getCurrentRide,
  getCurrentOrLatestScheduledRide,
  getCurrentDriverRide,
  getCurrentDriverAcceptedRides,
  cancelSharedSeat,
  switchSharedSeatToPrivate,
  markStudentNoShow,
  acceptRide,
  updateRideStatus,
};

