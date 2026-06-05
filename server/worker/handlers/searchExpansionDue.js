const {
  buildNotificationSweepConfig,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
const { deriveRideSearchWindowForStep, dispatchSearchOffers } = require("./shared");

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

  if (searchState.currentStep >= searchState.maxStep) {
    return;
  }
  if (payload.expectedStep != null && Number(payload.expectedStep) <= searchState.currentStep) {
    return;
  }
  const nowMs = context.now();
  const targetStep = Math.min(searchState.maxStep, searchState.currentStep + 1);
  const searchWindow = deriveRideSearchWindowForStep(
    ride,
    targetStep,
    searchState.maxStep,
    searchState
  );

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
