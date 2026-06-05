const {
  buildNotificationSweepConfig,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
const { deriveRideSearchWindow, dispatchSearchOffers } = require("./shared");

async function rideRequestedHandler(event, context) {
  const rideId = event?.aggregateId ?? event?.payloadJson?.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride || ride.status !== "waiting") {
    context.logger?.info?.({
      event: "worker_ride_requested_skipped",
      workerId: context.workerId,
      rideId,
      reason: "ride_not_waiting",
    });
    return;
  }

  const searchState = await context.stores.workflow.rideSearchState.getByRideId(rideId);
  if (!searchState || searchState.status !== "searching") {
    context.logger?.info?.({
      event: "worker_ride_requested_skipped",
      workerId: context.workerId,
      rideId,
      reason: "search_state_not_searching",
    });
    return;
  }

  const nowMs = context.now();
  const sweepConfig = buildNotificationSweepConfig();
  const searchWindow = deriveRideSearchWindow(ride, nowMs, searchState);
  const candidates = await listAvailableDriversWithinRadius({
    driverLocations: context.stores.driverLocations,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    radiusMeters: searchWindow.currentRadiusMeters,
    nowMs,
    staleDriverMs: sweepConfig.staleDriverMs,
    limit: sweepConfig.maxDriversPerRide,
  });

  await dispatchSearchOffers({
    ride,
    searchState,
    candidates,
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

module.exports = rideRequestedHandler;
