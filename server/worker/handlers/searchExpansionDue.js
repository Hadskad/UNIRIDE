const {
  buildNotificationSweepConfig,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
const { deriveRideSearchWindow, dispatchSearchOffers } = require("./shared");

async function searchExpansionDueHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride || ride.status !== "waiting") {
    return;
  }

  const searchState = await context.stores.workflow.rideSearchState.getByRideId(rideId);
  if (!searchState || searchState.status !== "searching") {
    return;
  }

  const nowMs = context.now();
  const searchWindow = deriveRideSearchWindow(ride, nowMs);
  if (payload.expectedStep != null && searchWindow.currentStep < payload.expectedStep) {
    return;
  }
  if (searchWindow.currentStep <= searchState.currentStep) {
    return;
  }

  const sweepConfig = buildNotificationSweepConfig();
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
    lastExpandedAt: nowMs,
    stores: context.stores,
    logger: context.logger,
    fcmService: context.fcmService,
    fcmTokens: context.fcmTokens,
    realtimePublisher: context.realtimePublisher,
    fcmConcurrency: context.fcmConcurrency,
  });
}

module.exports = searchExpansionDueHandler;
