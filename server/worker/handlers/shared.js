const {
  summarizeRideNotificationStep,
  asNumber,
} = require("../../services/matchingPlanner");
const { readMatchingConfigFromEnv } = require("../../matchingService");

async function mapWithConcurrency(items, concurrency, mapper) {
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) return [];

  const limit = Math.max(1, Math.min(concurrency, safeItems.length));
  const results = new Array(safeItems.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= safeItems.length) return;
      results[currentIndex] = await mapper(safeItems[currentIndex], currentIndex);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function buildOfferDraft({ ride, driverId, distanceMeters, searchStep }) {
  return {
    driverId,
    searchStep,
    distanceMeters,
    pickupName: ride.pickupName,
    pickupLat: ride.pickupLat,
    pickupLng: ride.pickupLng,
    destinationName: ride.destinationName,
    destLat: ride.destLat,
    destLng: ride.destLng,
    scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
    farePreviewNaira: null,
    farePreviewMessage: null,
  };
}

function buildOfferCreatedPayload(offer) {
  return {
    eventId: `offer.created:${offer.id}`,
    offerId: offer.id,
    rideId: offer.rideId,
    driverId: offer.driverId,
    notificationIdentity: offer.id,
    offerIdentitySource: "worker",
    status: offer.status,
    pickupName: offer.pickupName,
    pickupLat: offer.pickupLat,
    pickupLng: offer.pickupLng,
    destinationName: offer.destinationName,
    destLat: offer.destLat,
    destLng: offer.destLng,
    scheduledTimeLabel: offer.scheduledTimeLabel ?? null,
    distanceMeters: offer.distanceMeters,
    farePreviewNaira: offer.farePreviewNaira ?? null,
    farePreviewMessage: offer.farePreviewMessage ?? null,
    searchStep: offer.searchStep,
    createdAt: offer.createdAt,
  };
}

function buildOfferWithdrawnPayload(offer) {
  return {
    offerId: offer.id,
    rideId: offer.rideId,
    status: "withdrawn",
  };
}

function buildRideSearchProgressPayload(rideId, searchState) {
  return {
    rideId,
    status: "waiting",
    searchProgress: {
      notifiedDriversCount: searchState?.notifiedDriversCount ?? 0,
      currentStep: searchState?.currentStep ?? null,
      maxStep: searchState?.maxStep ?? null,
      currentRadiusMeters: searchState?.currentRadiusMeters ?? null,
      maxRadiusMeters: searchState?.maxRadiusMeters ?? null,
      lastNotifiedAt: searchState?.lastNotifiedAt ?? null,
      lastNotifiedStep: searchState?.lastNotifiedStep ?? null,
    },
  };
}

function buildRideWaitingPayload(rideId, searchState) {
  return {
    rideId,
    status: "waiting",
    searchProgress: buildRideSearchProgressPayload(rideId, searchState).searchProgress,
  };
}

async function dispatchSearchOffers({
  ride,
  searchState,
  candidates,
  currentStep,
  currentRadiusMeters,
  nextExpansionAt,
  updatedAt,
  lastExpandedAt = null,
  stores,
  logger,
  fcmService,
  fcmTokens,
  realtimePublisher,
  fcmConcurrency,
}) {
  const offerDrafts = (candidates ?? []).map((candidate) =>
    buildOfferDraft({
      ride,
      driverId: candidate.driverId,
      distanceMeters: candidate.distanceMeters,
      searchStep: currentStep,
    })
  );

  const dispatchResult = await stores.workflow.rideSearchState.applyDispatch({
    rideId: ride.id,
    searchStatus: searchState?.status ?? "searching",
    currentStep,
    currentRadiusMeters,
    nextExpansionAt,
    updatedAt,
    lastExpandedAt,
    notificationStep: currentStep,
    notificationAt: updatedAt,
    offers: offerDrafts,
  });

  const insertedOffers = dispatchResult?.insertedOffers ?? [];
  const updatedSearchState = dispatchResult?.searchState ?? searchState;

  if (insertedOffers.length > 0) {
    await stores.rideNotifications.upsertMany(
      insertedOffers.map((offer) => ({
        rideId: offer.rideId,
        driverId: offer.driverId,
        lastNotifiedStep: offer.searchStep,
        lastNotifiedAt: updatedAt,
      }))
    );
  }

  await mapWithConcurrency(insertedOffers, fcmConcurrency, async (offer) => {
    const offerPayload = buildOfferCreatedPayload(offer);
    await fcmService.sendRideRequestNotificationToDriver({
      driverId: offer.driverId,
      rideId: ride.id,
      offerId: offer.id,
      eventId: offerPayload.eventId,
      pickupName: ride.pickupName,
      destinationName: ride.destinationName,
      createdAt: offer.createdAt,
      logger,
      fcmTokens,
    });

    await realtimePublisher.publishDriverOffer({
      driverId: offer.driverId,
      event: "offer.created",
      payload: offerPayload,
    });
  });

  await realtimePublisher.publishRideState({
    rideId: ride.id,
    event: "ride.search_progress",
    payload: buildRideSearchProgressPayload(ride.id, updatedSearchState),
  });

  return {
    insertedOffers,
    searchState: updatedSearchState,
  };
}

function deriveRideSearchWindow(ride, nowMs) {
  const matching = readMatchingConfigFromEnv();
  const summary = summarizeRideNotificationStep({
    ride,
    nowMs,
  });
  const createdAt = asNumber(ride?.createdAt) ?? nowMs;
  const maxStep = Math.max(1, Math.ceil(matching.maxMeters / matching.stepMeters));
  const nextExpansionAt =
    summary.step < maxStep
      ? createdAt + (summary.step * matching.stepIntervalMs)
      : null;

  return {
    currentStep: Math.min(summary.step, maxStep),
    currentRadiusMeters: Math.min(summary.radiusMeters, matching.maxMeters),
    maxStep,
    nextExpansionAt,
  };
}

function deriveRideSearchWindowForStep(ride, step, maxStepOverride = null) {
  const matching = readMatchingConfigFromEnv();
  const createdAt = asNumber(ride?.createdAt) ?? Date.now();
  const configuredMaxStep = Math.max(1, Math.ceil(matching.maxMeters / matching.stepMeters));
  const maxStep =
    Number.isFinite(Number(maxStepOverride)) && Number(maxStepOverride) > 0
      ? Math.max(1, Math.trunc(Number(maxStepOverride)))
      : configuredMaxStep;
  const safeStep =
    Number.isFinite(Number(step)) && Number(step) > 0
      ? Math.min(maxStep, Math.max(1, Math.trunc(Number(step))))
      : 1;
  const nextExpansionAt =
    safeStep < maxStep
      ? createdAt + (safeStep * matching.stepIntervalMs)
      : null;

  return {
    currentStep: safeStep,
    currentRadiusMeters: Math.min(safeStep * matching.stepMeters, matching.maxMeters),
    maxStep,
    nextExpansionAt,
  };
}

module.exports = {
  buildOfferCreatedPayload,
  buildOfferWithdrawnPayload,
  buildRideSearchProgressPayload,
  buildRideWaitingPayload,
  deriveRideSearchWindow,
  deriveRideSearchWindowForStep,
  dispatchSearchOffers,
  mapWithConcurrency,
};
