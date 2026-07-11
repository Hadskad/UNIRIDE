const { readMatchingConfigFromEnv } = require("../../matchingService");
const { dispatchSearchOffers } = require("./shared");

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

  if (searchState.nextExpansionAt == null) {
    return;
  }

  const nowMs = context.now();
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
  const registeredDrivers = await context.driverDirectory.listRegisteredDrivers();
  const candidates = registeredDrivers
    .filter(({ driverId }) => !alreadyOfferedDriverIds.has(driverId))
    .map(({ driverId }) => ({ driverId, distanceMeters: null }));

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
