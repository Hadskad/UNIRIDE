function buildSearchProgress(searchProgress) {
  if (!searchProgress) return null;
  return {
    notifiedDriversCount: searchProgress.notifiedDriversCount ?? 0,
    currentStep: searchProgress.currentStep ?? null,
    maxStep: searchProgress.maxStep ?? null,
    currentRadiusMeters: searchProgress.currentRadiusMeters ?? null,
    maxRadiusMeters: searchProgress.maxRadiusMeters ?? null,
    lastNotifiedAt: searchProgress.lastNotifiedAt ?? null,
    lastNotifiedStep: searchProgress.lastNotifiedStep ?? null,
  };
}

function buildDriverLocation(driverLocation) {
  if (!driverLocation) return null;
  return {
    driverId: driverLocation.driverId ?? null,
    lat: driverLocation.lat ?? null,
    lng: driverLocation.lng ?? null,
    sampledAt: driverLocation.sampledAt ?? null,
    updatedAt: driverLocation.updatedAt ?? null,
    accuracyMeters: driverLocation.accuracyMeters ?? null,
  };
}

function buildPassengers(passengers) {
  return (passengers ?? []).map((passenger) => ({
    id: passenger.id ?? null,
    rideId: passenger.rideId ?? null,
    studentId: passenger.studentId ?? null,
    studentName: passenger.studentName ?? null,
    studentPhone: passenger.studentPhone ?? null,
    seatCount: passenger.seatCount ?? 1,
    status: passenger.status ?? null,
    noShowGraceStartedAt: passenger.noShowGraceStartedAt ?? null,
    noShowGraceEndsAt: passenger.noShowGraceEndsAt ?? null,
  }));
}

function buildSuggestedAlternatives(alternatives) {
  if (typeof alternatives === "string" && alternatives.trim()) {
    try {
      return buildSuggestedAlternatives(JSON.parse(alternatives));
    } catch (_) {
      return [];
    }
  }
  if (!Array.isArray(alternatives)) return [];
  return alternatives
    .map((alternative) => {
      if (!alternative || typeof alternative !== "object") return null;
      return {
        scheduledDate: alternative.scheduledDate ?? null,
        scheduledTimeLabel: alternative.scheduledTimeLabel ?? null,
        scheduledDepartureAt: alternative.scheduledDepartureAt ?? null,
        latestArrivalAt: alternative.latestArrivalAt ?? null,
        dispatchAt: alternative.dispatchAt ?? null,
        batchCapacity: alternative.batchCapacity ?? null,
        bookedSeats: alternative.bookedSeats ?? null,
        availableSeats: alternative.availableSeats ?? null,
      };
    })
    .filter(Boolean);
}

const DRIVER_LOCATION_VISIBLE_STATUSES = new Set([
  "accepted",
  "picked_up",
  "in_progress",
]);
const SCHEDULED_DRIVER_ASSIGNMENT_FAILURE_START_OFFSET_MS = 30 * 60 * 1000;
const SCHEDULED_KEEP_WAITING_END_OFFSET_MS = 20 * 60 * 1000;
const SCHEDULED_PRE_DISPATCH_STATUSES = new Set([
  "waiting_for_match",
  "scheduled_confirmed",
]);
const SCHEDULED_FAILURE_STUDENT_STATUSES = new Set([
  "matching_failed",
  "driver_assignment_failed",
]);
const SCHEDULED_CANCELLABLE_STATUSES = new Set([
  "waiting_for_match",
  "scheduled_confirmed",
  "scheduled_dispatching",
  "waiting",
  "accepted",
  "arriving",
]);
const SCHEDULED_CANCEL_BLOCKING_STUDENT_STATUSES = new Set([
  "grace_window",
  "ride_active",
  "ride_completed",
  "cancelled",
  "missed_ride",
]);
const SCHEDULED_TERMINAL_OR_STARTED_STATUSES = new Set([
  "picked_up",
  "in_progress",
  "completed",
  "cancelled",
  "missed",
]);

function asFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedStatus(value) {
  return (value ?? "").toString().trim().toLowerCase();
}

function isScheduledRide(ride) {
  return (ride?.scheduleType ?? "on_demand") === "scheduled";
}

function isSharedScheduledRide(ride) {
  return isScheduledRide(ride) && (ride?.rideType ?? "private") === "shared";
}

function hasPassengerScopedSharedScheduledView(ride) {
  return isSharedScheduledRide(ride) && (
    ride?.passengerId != null ||
    ride?.passengerStatus != null ||
    ride?.passengerSeatCount != null ||
    ride?.passengerPaymentStatus != null ||
    ride?.passengerPayableAmountNaira != null ||
    ride?.passengerNoShowGraceStartedAt != null ||
    ride?.passengerNoShowGraceEndsAt != null
  );
}

function fallbackStudentStatusDetailForStatus(status) {
  switch (status) {
    case "waiting_for_match":
      return "seat_reserved";
    case "scheduled_confirmed":
      return "driver_assignment_pending";
    case "scheduled_dispatching":
    case "waiting":
      return "assigning_driver";
    case "accepted":
    case "arriving":
      return "driver_assigned";
    case "picked_up":
    case "in_progress":
      return "ride_active";
    case "completed":
      return "ride_completed";
    case "cancelled":
      return "cancelled";
    case "missed":
      return "missed_ride";
    default:
      return null;
  }
}

function isStudentStatusDetailCompatible(status, detail) {
  if (!detail) return false;
  switch (status) {
    case "waiting_for_match":
      return detail === "seat_reserved" || detail === "matching_failed";
    case "scheduled_confirmed":
      return detail === "driver_assignment_pending";
    case "scheduled_dispatching":
    case "waiting":
      return detail === "assigning_driver" || detail === "driver_assignment_failed";
    case "accepted":
    case "arriving":
      return (
        detail === "driver_assigned" ||
        detail === "pickup_approaching_20m" ||
        detail === "pickup_approaching_10m" ||
        detail === "grace_window"
      );
    case "picked_up":
    case "in_progress":
      return detail === "ride_active";
    case "completed":
      return detail === "ride_completed";
    case "cancelled":
      return detail === "cancelled";
    case "missed":
      return detail === "missed_ride";
    default:
      return false;
  }
}

function deriveStudentStatusDetail(ride) {
  if (!isScheduledRide(ride)) {
    return null;
  }
  const status = normalizedStatus(ride?.status);
  const explicit = (ride?.studentStatusDetail ?? "").toString().trim();
  if (isStudentStatusDetailCompatible(status, explicit)) {
    return explicit;
  }
  return fallbackStudentStatusDetailForStatus(status);
}

function isScheduledActionableRideStatus(status) {
  return SCHEDULED_CANCELLABLE_STATUSES.has(status);
}

function deriveCanCancel(ride, studentStatusDetail = deriveStudentStatusDetail(ride)) {
  if (!isScheduledRide(ride)) {
    return null;
  }
  const status = normalizedStatus(ride?.status);
  if (SCHEDULED_TERMINAL_OR_STARTED_STATUSES.has(status)) {
    return false;
  }
  if (SCHEDULED_CANCEL_BLOCKING_STUDENT_STATUSES.has(studentStatusDetail)) {
    return false;
  }
  const statusAllowsCancel = isScheduledActionableRideStatus(status);
  if ((ride?.rideType ?? "private") === "shared") {
    return statusAllowsCancel;
  }
  return statusAllowsCancel;
}

function deriveDriverAssignmentFailureStartedAt(ride, studentStatusDetail) {
  if (!isScheduledRide(ride) || studentStatusDetail !== "driver_assignment_failed") {
    return null;
  }
  const explicit = asFiniteNumber(ride?.driverAssignmentFailureStartedAt);
  if (explicit != null) return explicit;
  const scheduledDepartureAt = asFiniteNumber(ride?.scheduledDepartureAt);
  if (scheduledDepartureAt == null) return null;
  return scheduledDepartureAt - SCHEDULED_DRIVER_ASSIGNMENT_FAILURE_START_OFFSET_MS;
}

function deriveKeepWaitingUntil(ride, studentStatusDetail) {
  if (!isScheduledRide(ride) || studentStatusDetail !== "driver_assignment_failed") {
    return null;
  }
  const explicit = asFiniteNumber(ride?.keepWaitingUntil);
  if (explicit != null) return explicit;
  const scheduledDepartureAt = asFiniteNumber(ride?.scheduledDepartureAt);
  if (scheduledDepartureAt == null) return null;
  return scheduledDepartureAt - SCHEDULED_KEEP_WAITING_END_OFFSET_MS;
}

function deriveCanKeepWaiting(
  ride,
  studentStatusDetail,
  { nowMs = Date.now() } = {}
) {
  if (!isScheduledRide(ride)) {
    return null;
  }
  if (!isScheduledActionableRideStatus(normalizedStatus(ride?.status))) {
    return false;
  }
  if (studentStatusDetail !== "driver_assignment_failed") {
    return false;
  }

  const failureStartedAt = deriveDriverAssignmentFailureStartedAt(
    ride,
    studentStatusDetail
  );
  const keepWaitingUntil = deriveKeepWaitingUntil(ride, studentStatusDetail);
  if (failureStartedAt == null || keepWaitingUntil == null) {
    return false;
  }
  if (asFiniteNumber(ride?.keepWaitingClosedAt) != null) {
    return false;
  }

  return nowMs >= failureStartedAt && nowMs < keepWaitingUntil;
}

function deriveCanRequestPrivateRide(ride, studentStatusDetail) {
  if (!isScheduledRide(ride)) {
    return null;
  }
  return (
    isScheduledActionableRideStatus(normalizedStatus(ride?.status)) &&
    SCHEDULED_FAILURE_STUDENT_STATUSES.has(studentStatusDetail)
  );
}

function deriveCanChangeTime(
  ride,
  studentStatusDetail,
  { nowMs = Date.now() } = {}
) {
  if (!isScheduledRide(ride)) {
    return null;
  }
  if (SCHEDULED_FAILURE_STUDENT_STATUSES.has(studentStatusDetail)) {
    return isScheduledActionableRideStatus(normalizedStatus(ride?.status));
  }

  const status = normalizedStatus(ride?.status);
  const dispatchAt = asFiniteNumber(ride?.dispatchAt);
  if (!SCHEDULED_PRE_DISPATCH_STATUSES.has(status)) {
    return false;
  }
  return dispatchAt != null && nowMs < dispatchAt;
}

function buildRideStateSnapshot(
  ride,
  {
    searchProgress = null,
    eventType = null,
    eventId = null,
    actorId = null,
    driverLocation = null,
    passengers = null,
    includePassengers = false,
    nowMs = Date.now(),
  } = {}
) {
  const revealStudent =
    (ride?.rideType ?? "private") !== "shared" && ride?.status !== "waiting";
  const revealFare = ride?.status !== "waiting";
  const isScheduledWaiting =
    (ride?.scheduleType ?? "on_demand") === "scheduled" &&
    ride?.status === "waiting";
  const isMatchingStatus = [
    "waiting_for_match",
    "scheduled_confirmed",
    "scheduled_dispatching",
  ].includes(ride?.status);
  const studentStatusDetail = deriveStudentStatusDetail(ride);
  const driverAssignmentFailureStartedAt =
    deriveDriverAssignmentFailureStartedAt(ride, studentStatusDetail);
  const keepWaitingUntil = deriveKeepWaitingUntil(ride, studentStatusDetail);
  const revealDriverLocation =
    DRIVER_LOCATION_VISIBLE_STATUSES.has(ride?.status) &&
    driverLocation &&
    ride?.driverId &&
    driverLocation.driverId === ride.driverId;

  return {
    id: ride.id,
    rideId: ride.id,
    pickupId: ride.pickupId ?? null,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    pickupName: ride.pickupName,
    destinationId: ride.destinationId ?? null,
    destLat: ride.destLat,
    destLng: ride.destLng,
    destinationName: ride.destinationName,
    status: ride.status,
    rideType: ride.rideType ?? "private",
    seatCount: hasPassengerScopedSharedScheduledView(ride)
      ? (ride.passengerSeatCount ?? ride.seatCount ?? 1)
      : (ride.seatCount ?? 1),
    seatCapacity: ride.seatCapacity ?? 1,
    passengerCount: ride.passengerCount ?? 1,
    matchingStatus: isMatchingStatus || isScheduledWaiting ? ride.status : null,
    studentStatusDetail,
    studentName: revealStudent ? (ride.studentName ?? null) : null,
    studentPhone: revealStudent ? (ride.studentPhone ?? null) : null,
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
    driverToPickupMeters: revealFare ? (ride.driverToPickupMeters ?? null) : null,
    pickupToDestinationMeters: revealFare
      ? (ride.pickupToDestinationMeters ?? null)
      : null,
    totalMeters: revealFare ? (ride.totalMeters ?? null) : null,
    routeBaseFareNaira: revealFare ? (ride.routeBaseFareNaira ?? null) : null,
    driverPickupSurchargeNaira: revealFare
      ? (ride.driverPickupSurchargeNaira ?? null)
      : null,
    fareNaira: revealFare ? (ride.fareNaira ?? null) : null,
    fareMessage: revealFare ? (ride.fareMessage ?? null) : null,
    fareCalculatedAt: revealFare ? (ride.fareCalculatedAt ?? null) : null,
    graceWindowEndsAt: hasPassengerScopedSharedScheduledView(ride)
      ? (ride.passengerNoShowGraceEndsAt ?? ride.graceWindowEndsAt ?? null)
      : (ride.graceWindowEndsAt ?? null),
    canCancel: deriveCanCancel(ride, studentStatusDetail),
    canChangeTime: deriveCanChangeTime(ride, studentStatusDetail, { nowMs }),
    canKeepWaiting: deriveCanKeepWaiting(ride, studentStatusDetail, { nowMs }),
    keepWaitingUntil,
    driverAssignmentFailureStartedAt,
    canRequestPrivateRide: deriveCanRequestPrivateRide(
      ride,
      studentStatusDetail
    ),
    suggestedAlternatives: buildSuggestedAlternatives(
      ride.suggestedAlternatives
    ),
    paymentStatus: hasPassengerScopedSharedScheduledView(ride)
      ? (ride.passengerPaymentStatus ?? ride.paymentStatus ?? null)
      : (ride.paymentStatus ?? null),
    payableAmountNaira: hasPassengerScopedSharedScheduledView(ride)
      ? (ride.passengerPayableAmountNaira ?? ride.payableAmountNaira ?? null)
      : (ride.payableAmountNaira ?? null),
    completedAt: ride.completedAt ?? null,
    cancelledAt: ride.cancelledAt ?? null,
    createdAt: ride.createdAt ?? null,
    updatedAt: ride.updatedAt ?? null,
    stateVersion: ride.stateVersion ?? ride.rideStateVersion ?? 0,
    eventId,
    eventType,
    actorId,
    driverLocation: revealDriverLocation
      ? buildDriverLocation(driverLocation)
      : null,
    passengers: includePassengers ? buildPassengers(passengers) : null,
    searchProgress:
      ride.status === "waiting" ? buildSearchProgress(searchProgress) : null,
  };
}

module.exports = {
  buildRideStateSnapshot,
  buildDriverLocation,
};
