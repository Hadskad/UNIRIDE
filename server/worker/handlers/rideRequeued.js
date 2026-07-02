const {
  buildDispatchPolicyConfig,
  buildNotificationSweepConfig,
  listAvailableDriversForDispatch,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
const { readMatchingConfigFromEnv } = require("../../matchingService");
const {
  buildRideWaitingPayload,
  dispatchSearchOffers,
  publishCriticalRideState,
} = require("./shared");

async function rideRequeuedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride || ride.status !== "waiting") return;

  const searchState = await context.stores.workflow.rideSearchState.getByRideId(rideId);
  if (!searchState || searchState.status !== "searching") return;

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.waiting",
    payload: buildRideWaitingPayload(ride, searchState, {
      eventId: event?.id ?? null,
      actorId: payload.driverId ?? null,
    }),
  });

  const nowMs = context.now();
  const dispatchPolicy = buildDispatchPolicyConfig();

  let candidates;
  let currentStep;
  let currentRadiusMeters;
  let nextExpansionAt;

  if (dispatchPolicy.enableIterativeRadiusDispatch) {
    const sweepConfig = buildNotificationSweepConfig();
    candidates = await listAvailableDriversWithinRadius({
      driverLocations: context.stores.driverLocations,
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      radiusMeters: searchState.currentRadiusMeters,
      nowMs,
      staleDriverMs: sweepConfig.staleDriverMs,
      limit: sweepConfig.maxDriversPerRide,
    });
    currentStep = searchState.currentStep;
    currentRadiusMeters = searchState.currentRadiusMeters;
    nextExpansionAt = searchState.nextExpansionAt;
  } else {
    const matchingConfig = readMatchingConfigFromEnv();
    currentStep = 1;
    currentRadiusMeters = Number.isFinite(Number(searchState.maxRadiusMeters))
      ? Number(searchState.maxRadiusMeters)
      : matchingConfig.maxMeters;
    candidates = await listAvailableDriversForDispatch({
      driverLocations: context.stores.driverLocations,
      pickupLat: ride.pickupLat,
      pickupLng: ride.pickupLng,
      nowMs,
      staleDriverMs: dispatchPolicy.staleDriverMs,
      maxDrivers: dispatchPolicy.maxDriverOffersPerRide,
    });
    nextExpansionAt = nowMs + dispatchPolicy.fallbackDelayMs;
  }

  await dispatchSearchOffers({
    ride,
    searchState,
    candidates,
    currentStep,
    currentRadiusMeters,
    nextExpansionAt,
    updatedAt: nowMs,
    stores: context.stores,
    logger: context.logger,
    fcmService: context.fcmService,
    fcmTokens: context.fcmTokens,
    realtimePublisher: context.realtimePublisher,
    fcmConcurrency: context.fcmConcurrency,
  });
}

module.exports = rideRequeuedHandler;
