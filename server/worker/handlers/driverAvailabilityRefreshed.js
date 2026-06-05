const { haversineMeters } = require("../../matchingService");
const { buildNotificationSweepConfig, asNumber } = require("../../services/matchingPlanner");
const { deriveRideSearchWindow, dispatchSearchOffers } = require("./shared");

async function driverAvailabilityRefreshedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const driverId = payload.driverId ?? event?.aggregateId;
  const available = payload.available === true || payload.available === 1;
  const updatedAt = Number(payload.updatedAt);

  if (!driverId || !available) {
    return;
  }

  const driverLocation = await context.stores.driverLocations.getByDriverId(driverId);
  const storedAvailable = driverLocation?.available === true || driverLocation?.available === 1;
  const driverLat = asNumber(driverLocation?.lat) ?? Number(payload.lat);
  const driverLng = asNumber(driverLocation?.lng) ?? Number(payload.lng);
  const sweepConfig = buildNotificationSweepConfig();
  const currentNow = context.now();

  if (!driverLocation || !storedAvailable) {
    return;
  }
  if (!Number.isFinite(driverLat) || !Number.isFinite(driverLng)) {
    return;
  }
  if (driverLocation.updatedAt != null && updatedAt && driverLocation.updatedAt > updatedAt) {
    return;
  }
  if (driverLocation.updatedAt != null && driverLocation.updatedAt < currentNow - sweepConfig.staleDriverMs) {
    return;
  }

  const waitingRides = await context.stores.rides.listRidesByStatuses({
    statuses: ["waiting"],
    limit: sweepConfig.rideLimit,
  });
  const nowMs = currentNow;

  for (const ride of waitingRides ?? []) {
    const searchState = await context.stores.workflow.rideSearchState.getByRideId(ride.id);
    if (!searchState || searchState.status !== "searching") {
      continue;
    }

    const searchWindow = deriveRideSearchWindow(ride, nowMs, searchState);
    const distanceMeters = haversineMeters(driverLat, driverLng, ride.pickupLat, ride.pickupLng);
    if (distanceMeters > searchWindow.currentRadiusMeters) {
      continue;
    }

    await dispatchSearchOffers({
      ride,
      searchState,
      candidates: [
        {
          driverId,
          distanceMeters,
        },
      ],
      currentStep: searchWindow.currentStep,
      currentRadiusMeters: searchWindow.currentRadiusMeters,
      nextExpansionAt: searchWindow.nextExpansionAt,
      updatedAt: nowMs,
      stores: context.stores,
      logger: context.logger,
      fcmService: context.fcmService,
      fcmTokens: context.fcmTokens,
      realtimePublisher: context.realtimePublisher,
      fcmConcurrency: context.fcmConcurrency,
    });
  }
}

module.exports = driverAvailabilityRefreshedHandler;
