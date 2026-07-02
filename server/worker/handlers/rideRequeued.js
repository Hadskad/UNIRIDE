const {
  buildDispatchPolicyConfig,
  listAvailableDriversForDispatch,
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

module.exports = rideRequeuedHandler;
