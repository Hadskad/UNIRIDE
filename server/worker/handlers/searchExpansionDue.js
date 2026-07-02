const {
  buildDispatchPolicyConfig,
  buildNotificationSweepConfig,
  listAvailableDriversForDispatch,
  listAvailableDriversWithinRadius,
} = require("../../services/matchingPlanner");
const { readMatchingConfigFromEnv } = require("../../matchingService");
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

  const nowMs = context.now();
  const dispatchPolicy = buildDispatchPolicyConfig();

  if (dispatchPolicy.enableIterativeRadiusDispatch) {
    if (searchState.currentStep >= searchState.maxStep) {
      return;
    }
    if (payload.expectedStep != null && Number(payload.expectedStep) <= searchState.currentStep) {
      return;
    }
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
    return;
  }

  if (searchState.nextExpansionAt == null) {
    return;
  }

  const alreadyOfferedDriverIds = new Set();
  const [notifications, existingOffers] = await Promise.all([
    context.stores.rideNotifications.listByRideId(rideId),
    context.stores.workflow.driverOffers.listByRideId(rideId),
  ]);
  for (const item of notifications ?? []) {
    const driverId = (item?.driverId ?? "").toString().trim();
    if (driverId) alreadyOfferedDriverIds.add(driverId);
  }
  for (const item of existingOffers ?? []) {
    const driverId = (item?.driverId ?? "").toString().trim();
    if (driverId) alreadyOfferedDriverIds.add(driverId);
  }

  const matchingConfig = readMatchingConfigFromEnv();
  const currentStep = 1;
  const currentRadiusMeters = Number.isFinite(Number(searchState.maxRadiusMeters))
    ? Number(searchState.maxRadiusMeters)
    : matchingConfig.maxMeters;
  const fallbackCandidateLimit = Math.max(
    dispatchPolicy.maxDriverOffersPerRide,
    dispatchPolicy.maxDriverOffersPerRide + alreadyOfferedDriverIds.size
  );
  const candidates = (await listAvailableDriversForDispatch({
    driverLocations: context.stores.driverLocations,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    nowMs,
    staleDriverMs: dispatchPolicy.staleDriverMs,
    maxDrivers: fallbackCandidateLimit,
  }))
    .filter((candidate) => !alreadyOfferedDriverIds.has(candidate.driverId))
    .slice(0, dispatchPolicy.maxDriverOffersPerRide);

  await dispatchSearchOffers({
    ride,
    searchState,
    candidates,
    currentStep,
    currentRadiusMeters,
    nextExpansionAt: null,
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
