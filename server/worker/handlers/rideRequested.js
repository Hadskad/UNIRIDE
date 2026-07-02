const {
  buildDispatchPolicyConfig,
  listAvailableDriversForDispatch,
} = require("../../services/matchingPlanner");
const { readMatchingConfigFromEnv } = require("../../matchingService");
const { dispatchSearchOffers } = require("./shared");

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
  const dispatchPolicy = buildDispatchPolicyConfig();
  const matchingConfig = readMatchingConfigFromEnv();
  const currentStep = 1;
  const currentRadiusMeters = Number.isFinite(Number(searchState.maxRadiusMeters))
    ? Number(searchState.maxRadiusMeters)
    : matchingConfig.maxMeters;
  const candidates = await listAvailableDriversForDispatch({
    driverLocations: context.stores.driverLocations,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    nowMs,
    staleDriverMs: dispatchPolicy.staleDriverMs,
    maxDrivers: dispatchPolicy.maxDriverOffersPerRide,
  });

  await dispatchSearchOffers({
    ride,
    searchState,
    candidates,
    currentStep,
    currentRadiusMeters,
    nextExpansionAt: nowMs + dispatchPolicy.fallbackDelayMs,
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
