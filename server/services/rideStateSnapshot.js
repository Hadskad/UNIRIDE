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
  }));
}

const DRIVER_LOCATION_VISIBLE_STATUSES = new Set([
  "accepted",
  "picked_up",
  "in_progress",
]);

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
    seatCount: ride.seatCount ?? 1,
    seatCapacity: ride.seatCapacity ?? 1,
    passengerCount: ride.passengerCount ?? 1,
    matchingStatus: isMatchingStatus || isScheduledWaiting ? ride.status : null,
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
