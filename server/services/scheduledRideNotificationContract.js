const SCHEDULED_RIDE_NOTIFICATION_EVENTS = Object.freeze({
  DRIVER_ASSIGNED: "scheduled.driver_assigned",
  PICKUP_APPROACHING_20M: "scheduled.pickup_approaching_20m",
  PICKUP_APPROACHING_10M: "scheduled.pickup_approaching_10m",
  GRACE_WINDOW_STARTED: "scheduled.grace_window_started",
  MATCHING_FAILED: "scheduled.matching_failed",
  DRIVER_ASSIGNMENT_FAILED: "scheduled.driver_assignment_failed",
  COMPLETED: "scheduled.completed",
  CANCELLED: "scheduled.cancelled",
  MISSED: "scheduled.missed",
});

const STUDENT_STATUS_BY_NOTIFICATION_EVENT = Object.freeze({
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED]: "driver_assigned",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M]:
    "pickup_approaching_20m",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M]:
    "pickup_approaching_10m",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED]: "grace_window",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED]: "matching_failed",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED]:
    "driver_assignment_failed",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED]: "ride_completed",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.CANCELLED]: "cancelled",
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED]: "missed_ride",
});

const SCHEDULED_RIDE_NOTIFICATION_SPEC = Object.freeze({
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED]: {
    title: "Driver assigned",
    body: "Your driver has been assigned. Tap to see details.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M]: {
    title: "Pickup is almost time",
    body: "Please be at your pickup point promptly.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M]: {
    title: "Pickup is in 10 minutes",
    body: "Please head to your pickup point now.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED]: {
    title: "Pickup time reached",
    body: "Your driver will wait 5 more minutes.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED]: {
    title: "Shared ride update",
    body: "We couldn't find enough riders for this trip. Check your ride status for next steps.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED]: {
    title: "Driver assignment update",
    body: "We couldn't find a driver yet. Check your ride status for next steps.",
    notificationPriority: "high",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED]: {
    title: "Ride completed",
    body: "Your trip has been marked completed.",
    notificationPriority: "default",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.CANCELLED]: {
    title: "Ride cancelled",
    body: "Your trip has been cancelled.",
    notificationPriority: "default",
  },
  [SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED]: {
    title: "Ride missed",
    body: "Your pickup grace window expired before boarding.",
    notificationPriority: "high",
  },
});

const HIGH_URGENCY_SCHEDULED_RIDE_NOTIFICATION_EVENTS = new Set([
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED,
]);

function normalizeScheduledRideNotificationEvent(eventType) {
  const normalized = (eventType ?? "").toString().trim().toLowerCase();
  return Object.values(SCHEDULED_RIDE_NOTIFICATION_EVENTS).includes(normalized)
    ? normalized
    : null;
}

function scheduledRideNotificationDedupeKey({ rideId, eventType }) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  const normalizedRideId = (rideId ?? "").toString().trim();
  if (!normalizedEvent || !normalizedRideId) return null;
  return `ride.${normalizedEvent}:${normalizedRideId}`;
}

function scheduledRideNotificationAndroidTag({ rideId, eventType }) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  const normalizedRideId = (rideId ?? "").toString().trim();
  if (!normalizedEvent || !normalizedRideId) return null;
  return `ride_update_${normalizedRideId}_${normalizedEvent.replace(/[^a-z0-9]+/g, "_")}`;
}

function isHighUrgencyScheduledRideNotification(eventType) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  return normalizedEvent != null
    ? HIGH_URGENCY_SCHEDULED_RIDE_NOTIFICATION_EVENTS.has(normalizedEvent)
    : false;
}

function scheduledRideNotificationAndroidChannelId(eventType) {
  return isHighUrgencyScheduledRideNotification(eventType)
    ? "ride_updates_urgent_v2"
    : "ride_updates_v2";
}

function normalizedRideStatus(value) {
  return (value ?? "").toString().trim().toLowerCase();
}

function expectedStudentStatusDetailForScheduledEvent(eventType) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  return normalizedEvent
    ? STUDENT_STATUS_BY_NOTIFICATION_EVENT[normalizedEvent] ?? null
    : null;
}

function isScheduledRideNotificationCurrent({ ride, eventType }) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  if (!ride || !normalizedEvent) return false;
  if ((ride.scheduleType ?? "on_demand") !== "scheduled") return false;

  const status = normalizedRideStatus(ride.status);
  const detail = normalizedRideStatus(ride.studentStatusDetail);
  const expectedDetail =
    STUDENT_STATUS_BY_NOTIFICATION_EVENT[normalizedEvent] ?? null;

  switch (normalizedEvent) {
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED:
      return status === "accepted" && (!detail || detail === expectedDetail);
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M:
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M:
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED:
      return status === "accepted" && detail === expectedDetail;
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED:
      return status === "waiting_for_match" && detail === expectedDetail;
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED:
      return (
        (status === "scheduled_dispatching" || status === "waiting") &&
        detail === expectedDetail
      );
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED:
      return status === "completed";
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.CANCELLED:
      return status === "cancelled";
    case SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED:
      return status === "missed";
    default:
      return false;
  }
}

function buildScheduledRideNotificationPayload({
  rideId,
  eventType,
  graceWindowEndsAt = null,
  scheduledDepartureAt = null,
}) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  const normalizedRideId = (rideId ?? "").toString().trim();
  if (!normalizedEvent || !normalizedRideId) return null;

  const studentStatusDetail =
    STUDENT_STATUS_BY_NOTIFICATION_EVENT[normalizedEvent] ?? "";

  return {
    rideId: normalizedRideId,
    type: "scheduled_ride_status",
    route: "ScheduledRideStatusScreen",
    status: studentStatusDetail,
    studentStatusDetail,
    scheduledEvent: normalizedEvent,
    graceWindowEndsAt:
      graceWindowEndsAt == null ? "" : graceWindowEndsAt.toString(),
    scheduledDepartureAt:
      scheduledDepartureAt == null ? "" : scheduledDepartureAt.toString(),
  };
}

function getScheduledRideNotificationSpec(eventType) {
  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  return normalizedEvent
    ? SCHEDULED_RIDE_NOTIFICATION_SPEC[normalizedEvent] ?? null
    : null;
}

module.exports = {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  STUDENT_STATUS_BY_NOTIFICATION_EVENT,
  buildScheduledRideNotificationPayload,
  expectedStudentStatusDetailForScheduledEvent,
  getScheduledRideNotificationSpec,
  isHighUrgencyScheduledRideNotification,
  isScheduledRideNotificationCurrent,
  normalizeScheduledRideNotificationEvent,
  scheduledRideNotificationAndroidChannelId,
  scheduledRideNotificationAndroidTag,
  scheduledRideNotificationDedupeKey,
};
