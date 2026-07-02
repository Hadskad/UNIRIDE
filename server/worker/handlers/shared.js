const {
  summarizeRideNotificationStep,
  asNumber,
  buildDispatchPolicyConfig,
} = require("../../services/matchingPlanner");
const { readMatchingConfigFromEnv } = require("../../matchingService");
const { buildRideStateSnapshot } = require("../../services/rideStateSnapshot");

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
    rideType: ride.rideType ?? "private",
    seatCount: ride.seatCount ?? 1,
    passengerCount: ride.passengerCount ?? 1,
    seatCapacity: ride.seatCapacity ?? 1,
    scheduleType: ride.scheduleType ?? "on_demand",
    scheduledDate: ride.scheduledDate ?? null,
    scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
    latestArrivalAt: ride.latestArrivalAt ?? null,
    dispatchAt: ride.dispatchAt ?? null,
    scheduleGroupKey: ride.scheduleGroupKey ?? null,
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
    rideType: offer.rideType ?? "private",
    seatCount: offer.seatCount ?? 1,
    passengerCount: offer.passengerCount ?? 1,
    seatCapacity: offer.seatCapacity ?? 1,
    scheduleType: offer.scheduleType ?? "on_demand",
    scheduledDate: offer.scheduledDate ?? null,
    scheduledDepartureAt: offer.scheduledDepartureAt ?? null,
    latestArrivalAt: offer.latestArrivalAt ?? null,
    dispatchAt: offer.dispatchAt ?? null,
    scheduleGroupKey: offer.scheduleGroupKey ?? null,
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

function buildRideStatePayload({ ride, eventType, eventId = null, actorId = null, searchProgress = null }) {
  return buildRideStateSnapshot(ride, {
    eventType,
    eventId,
    actorId,
    searchProgress,
  });
}

function buildRideSearchProgressPayload(ride, searchState, metadata = {}) {
  return buildRideStatePayload({
    ride,
    eventType: metadata.eventType ?? "ride.search_progress",
    eventId: metadata.eventId ?? null,
    actorId: metadata.actorId ?? null,
    searchProgress: searchState,
  });
}

function buildRideWaitingPayload(ride, searchState, metadata = {}) {
  return buildRideStatePayload({
    ride,
    eventType: metadata.eventType ?? "ride.waiting",
    eventId: metadata.eventId ?? null,
    actorId: metadata.actorId ?? null,
    searchProgress: searchState,
  });
}

async function publishCriticalRideState(target, message) {
  const realtimePublisher = target?.realtimePublisher ?? target;
  const rideStateBroadcasts = target?.stores?.workflow?.rideStateBroadcasts;

  if (typeof rideStateBroadcasts?.broadcastSnapshot === "function") {
    const result = await rideStateBroadcasts.broadcastSnapshot({
      rideId: message.rideId,
      eventType: message.event,
      eventId: message.payload?.eventId ?? null,
      actorId: message.payload?.actorId ?? null,
    });
    if (result?.ok !== true) {
      throw new Error(
        `Failed to broadcast ride state ${message.event} for ride ${message.rideId}: ${result?.reason ?? "unknown"}`
      );
    }
    return result;
  }

  if (message?.payload && typeof realtimePublisher?.publishRideStateOrThrow === "function") {
    return realtimePublisher.publishRideStateOrThrow(message);
  }

  if (message?.payload && typeof realtimePublisher?.publishRideState === "function") {
    const result = await realtimePublisher.publishRideState(message);
    if (!result?.ok) {
      throw new Error(
        `Failed to publish ride state ${message.event} for ride ${message.rideId}: ${result?.error ?? "unknown"}`
      );
    }
    return result;
  }

  if (typeof realtimePublisher?.publishRideStateOrThrow === "function") {
    return realtimePublisher.publishRideStateOrThrow(message);
  }

  const result = await realtimePublisher.publishRideState(message);
  if (!result?.ok) {
    throw new Error(
      `Failed to publish ride state ${message.event} for ride ${message.rideId}: ${result?.error ?? "unknown"}`
    );
  }
  return result;
}

async function publishDriverOfferStrict(realtimePublisher, message) {
  if (typeof realtimePublisher?.publishDriverOfferOrThrow === "function") {
    return realtimePublisher.publishDriverOfferOrThrow(message);
  }

  const result = await realtimePublisher.publishDriverOffer(message);
  if (!result?.ok) {
    throw new Error(
      `Failed to publish driver offer ${message.event} for driver ${message.driverId}: ${result?.error ?? "unknown"}`
    );
  }
  return result;
}

async function publishDriverOfferBestEffort({
  realtimePublisher,
  logger,
  logEvent,
  details,
  message,
}) {
  return runBestEffortSideEffect({
    logger,
    event: logEvent,
    details,
    fn: async () => {
      const result = await realtimePublisher.publishDriverOffer(message);
      if (!result?.ok) {
        throw new Error(
          `Failed to publish driver offer ${message.event} for driver ${message.driverId}: ${result?.error ?? "unknown"}`
        );
      }
      return result;
    },
  });
}

async function runBestEffortSideEffect({ logger, event, details, fn }) {
  try {
    return await fn();
  } catch (error) {
    logger?.warn?.({
      event,
      ...details,
      err: String(error),
    });
    return null;
  }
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
  realtimePublisher,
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

  await realtimePublisher.publishRideState({
    rideId: ride.id,
    event: "ride.search_progress",
    payload: buildRideSearchProgressPayload({
      ...ride,
      stateVersion:
        dispatchResult?.rideStateVersion ??
        updatedSearchState?.rideStateVersion ??
        ride.stateVersion,
      updatedAt,
    }, updatedSearchState, {
      eventId: `ride.search_progress:${ride.id}:${updatedAt}`,
    }),
  });

  return {
    insertedOffers,
    searchState: updatedSearchState,
  };
}

function deriveRideSearchWindow(ride, nowMs, searchState = null) {
  const matching = readMatchingConfigFromEnv();
  const dispatchPolicy = buildDispatchPolicyConfig();
  const searchStartedAt = asNumber(searchState?.createdAt);
  const rideCreatedAt = asNumber(ride?.createdAt);
  const createdAt = searchStartedAt ?? rideCreatedAt ?? nowMs;

  if (!dispatchPolicy.enableIterativeRadiusDispatch) {
    return {
      currentStep: 1,
      currentRadiusMeters: matching.maxMeters,
      maxStep: 1,
      nextExpansionAt:
        asNumber(searchState?.nextExpansionAt) ?? (createdAt + dispatchPolicy.fallbackDelayMs),
    };
  }

  const summary = summarizeRideNotificationStep({
    ride: {
      ...ride,
      createdAt,
    },
    nowMs,
  });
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

function deriveRideSearchWindowForStep(ride, step, maxStepOverride = null, searchState = null) {
  const matching = readMatchingConfigFromEnv();
  const dispatchPolicy = buildDispatchPolicyConfig();
  const createdAt = asNumber(searchState?.createdAt) ?? asNumber(ride?.createdAt) ?? Date.now();

  if (!dispatchPolicy.enableIterativeRadiusDispatch) {
    return {
      currentStep: 1,
      currentRadiusMeters: matching.maxMeters,
      maxStep: 1,
      nextExpansionAt: null,
    };
  }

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
  buildRideStatePayload,
  buildRideWaitingPayload,
  deriveRideSearchWindow,
  deriveRideSearchWindowForStep,
  dispatchSearchOffers,
  mapWithConcurrency,
  publishCriticalRideState,
  publishDriverOfferBestEffort,
  publishDriverOfferStrict,
  runBestEffortSideEffect,
};
