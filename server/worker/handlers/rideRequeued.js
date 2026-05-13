const {
  buildNotificationSweepConfig,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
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
  const sweepConfig = buildNotificationSweepConfig();
  const candidates = await listAvailableDriversWithinRadius({
    driverLocations: context.stores.driverLocations,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    radiusMeters: searchState.currentRadiusMeters,
    nowMs,
    staleDriverMs: sweepConfig.staleDriverMs,
    limit: sweepConfig.maxDriversPerRide,
  });

  await dispatchSearchOffers({
    ride,
    searchState,
    candidates,
    currentStep: searchState.currentStep,
    currentRadiusMeters: searchState.currentRadiusMeters,
    nextExpansionAt: searchState.nextExpansionAt,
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
