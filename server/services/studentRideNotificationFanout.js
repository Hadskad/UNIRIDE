const DEFAULT_STUDENT_NOTIFICATION_CONCURRENCY = 5;
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
} = require("./scheduledRideNotificationContract");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asFiniteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function uniqueStudentIds(ids) {
  const seen = new Set();
  const result = [];
  for (const id of ids ?? []) {
    const studentId = asNonEmptyString(id);
    if (!studentId || seen.has(studentId)) continue;
    seen.add(studentId);
    result.push(studentId);
  }
  return result;
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) return [];

  const limit = Math.max(
    1,
    Math.min(
      safeItems.length,
      Math.trunc(Number(concurrency) || DEFAULT_STUDENT_NOTIFICATION_CONCURRENCY)
    )
  );
  const results = new Array(safeItems.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= safeItems.length) return;
      results[index] = await mapper(safeItems[index], index);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function timestampMatches(value, reference) {
  const left = asFiniteNumber(value);
  const right = asFiniteNumber(reference);
  return left != null && right != null && left === right;
}

function passengerWasClosedWithRide(passenger, ride, status) {
  if (passenger?.status !== status) return false;

  const reference =
    status === "completed"
      ? ride?.completedAt ?? ride?.updatedAt
      : ride?.cancelledAt ?? ride?.updatedAt;
  if (reference == null) return true;
  return timestampMatches(passenger?.updatedAt, reference);
}

async function loadSharedStudentIds({ ride, ridePassengers, event }) {
  if (!ride || ride.rideType !== "shared") return [];

  if (event === "accepted") {
    const passengers =
      typeof ridePassengers?.listActiveByRideId === "function"
        ? await ridePassengers.listActiveByRideId(ride.id)
        : typeof ridePassengers?.listByRideId === "function"
          ? (await ridePassengers.listByRideId(ride.id)).filter(
              (passenger) => passenger?.status === "active"
            )
          : [];
    return uniqueStudentIds(passengers.map((passenger) => passenger?.studentId));
  }

  const terminalStatus =
    event === "completed"
      ? "completed"
      : event === "missed"
        ? "missed"
        : "cancelled";
  const passengers =
    typeof ridePassengers?.listByRideId === "function"
      ? await ridePassengers.listByRideId(ride.id)
      : [];
  return uniqueStudentIds(
    passengers
      .filter((passenger) => passengerWasClosedWithRide(passenger, ride, terminalStatus))
      .map((passenger) => passenger?.studentId)
  );
}

async function resolveRideNotificationStudentIds({ ride, ridePassengers, event }) {
  if (!ride) return [];
  if (ride.rideType === "shared") {
    return loadSharedStudentIds({ ride, ridePassengers, event });
  }
  return uniqueStudentIds([ride.studentId]);
}

async function notifyRideAcceptedStudents({
  notifier,
  logger,
  fcmTokens,
  notificationAttempts,
  ride,
  ridePassengers,
  concurrency,
  nowMs,
}) {
  const studentIds = await resolveRideNotificationStudentIds({
    ride,
    ridePassengers,
    event: "accepted",
  });
  await mapWithConcurrency(studentIds, concurrency, async (studentId) => {
    try {
      const result = await notifier?.notifyStudentRideAccepted?.({
        logger,
        fcmTokens,
        notificationAttempts,
        studentId,
        rideId: ride.id,
        nowMs,
        expiresAt: ride.scheduledDepartureAt ?? null,
      });
      if (result?.ok !== true) {
        throw new Error(`Failed to enqueue accepted notification for student ${studentId}.`);
      }
    } catch (error) {
      logger?.warn?.({
        event: "student_ride_notification_fanout_failed",
        rideId: ride.id,
        studentId,
        status: "accepted",
        err: String(error),
      });
      throw error;
    }
  });
  return { studentIds, count: studentIds.length };
}

async function notifyRideStatusStudents({
  notifier,
  logger,
  fcmTokens,
  notificationAttempts,
  ride,
  ridePassengers,
  status,
  concurrency,
  nowMs,
}) {
  const normalizedStatus = asNonEmptyString(status)?.toLowerCase();
  if (
    normalizedStatus !== "completed" &&
    normalizedStatus !== "cancelled" &&
    normalizedStatus !== "missed"
  ) {
    return { studentIds: [], count: 0 };
  }

  const studentIds = await resolveRideNotificationStudentIds({
    ride,
    ridePassengers,
    event: normalizedStatus,
  });
  const scheduledEvent =
    (ride?.scheduleType ?? "on_demand") === "scheduled"
      ? {
          completed: SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED,
          cancelled: SCHEDULED_RIDE_NOTIFICATION_EVENTS.CANCELLED,
          missed: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED,
        }[normalizedStatus]
      : null;
  await mapWithConcurrency(studentIds, concurrency, async (studentId) => {
    try {
      if (scheduledEvent) {
        await notifier?.notifyStudentScheduledRideEvent?.({
          logger,
          fcmTokens,
          notificationAttempts,
          studentId,
          rideId: ride.id,
          eventType: scheduledEvent,
          graceWindowEndsAt: ride.graceWindowEndsAt ?? null,
          scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
          nowMs,
        });
      } else {
        await notifier?.notifyStudentRideStatus?.({
          logger,
          fcmTokens,
          studentId,
          rideId: ride.id,
          status: normalizedStatus,
        });
      }
    } catch (error) {
      logger?.warn?.({
        event: "student_ride_notification_fanout_failed",
        rideId: ride.id,
        studentId,
        status: normalizedStatus,
        err: String(error),
      });
    }
  });
  return { studentIds, count: studentIds.length };
}

async function notifyScheduledRideEventStudents({
  notifier,
  logger,
  fcmTokens,
  notificationAttempts,
  ride,
  ridePassengers,
  eventType,
  concurrency,
  nowMs,
  reminderLeadMinutes = null,
  notificationExpiresAt = null,
}) {
  const normalizedEventType = asNonEmptyString(eventType);
  if (!normalizedEventType) return { studentIds: [], count: 0 };

  const studentIds = await resolveRideNotificationStudentIds({
    ride,
    ridePassengers,
    event: "accepted",
  });
  await mapWithConcurrency(studentIds, concurrency, async (studentId) => {
    try {
      const result = await notifier?.notifyStudentScheduledRideEvent?.({
        logger,
        fcmTokens,
        notificationAttempts,
        studentId,
        rideId: ride.id,
        eventType: normalizedEventType,
        graceWindowEndsAt: ride.graceWindowEndsAt ?? null,
        scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
        reminderLeadMinutes,
        notificationExpiresAt,
        nowMs,
      });
      if (result?.ok !== true) {
        throw new Error(
          `Failed to enqueue ${normalizedEventType} notification for student ${studentId}.`
        );
      }
    } catch (error) {
      logger?.warn?.({
        event: "scheduled_student_ride_notification_fanout_failed",
        rideId: ride.id,
        studentId,
        scheduledEvent: normalizedEventType,
        err: String(error),
      });
      throw error;
    }
  });
  return { studentIds, count: studentIds.length };
}

module.exports = {
  notifyRideAcceptedStudents,
  notifyRideStatusStudents,
  notifyScheduledRideEventStudents,
  resolveRideNotificationStudentIds,
};
