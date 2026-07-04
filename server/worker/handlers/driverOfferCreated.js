const {
  buildOfferCreatedPayload,
  publishDriverOfferStrict,
  runBestEffortSideEffect,
} = require("./shared");

async function driverOfferCreatedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const offerId = event?.aggregateId ?? payload.offerId;
  if (!offerId) {
    context.logger?.warn?.({
      event: "worker_driver_offer_created_skipped",
      workerId: context.workerId,
      reason: "missing_offer_id",
    });
    return;
  }

  const offer = await context.stores.workflow.driverOffers.getById(offerId);
  if (!offer) {
    context.logger?.info?.({
      event: "worker_driver_offer_created_skipped",
      workerId: context.workerId,
      offerId,
      reason: "offer_not_found",
    });
    return;
  }
  if (offer.status !== "pending") {
    context.logger?.info?.({
      event: "worker_driver_offer_created_skipped",
      workerId: context.workerId,
      offerId,
      rideId: offer.rideId,
      driverId: offer.driverId,
      status: offer.status,
      reason: "offer_not_pending",
    });
    return;
  }

  const ride = await context.stores.rides.getRideById(offer.rideId);
  if (!ride || ride.status !== "waiting") {
    context.logger?.info?.({
      event: "worker_driver_offer_created_skipped",
      workerId: context.workerId,
      offerId,
      rideId: offer.rideId,
      driverId: offer.driverId,
      rideStatus: ride?.status ?? null,
      reason: "ride_not_waiting",
    });
    return;
  }

  const offerPayload = buildOfferCreatedPayload(offer);
  const logDetails = {
    rideId: offer.rideId,
    driverId: offer.driverId,
    offerId: offer.id,
    eventId: offerPayload.eventId,
  };

  const [notificationOutcome] = await Promise.allSettled([
    context.fcmService.notifyDriverRideRequest({
      logger: context.logger,
      driverId: offer.driverId,
      rideId: offer.rideId,
      offerId: offer.id,
      eventId: offerPayload.eventId,
      pickupName: offer.pickupName,
      destinationName: offer.destinationName,
      createdAt: offer.createdAt,
      fcmTokens: context.fcmTokens,
      notificationAttempts: context.stores.workflow.notificationAttempts,
      nowMs: context.now?.() ?? Date.now(),
    }),
    runBestEffortSideEffect({
      logger: context.logger,
      event: "driver_offer_realtime_publish_failed",
      details: logDetails,
      fn: () =>
        publishDriverOfferStrict(context.realtimePublisher, {
          driverId: offer.driverId,
          event: "offer.created",
          payload: offerPayload,
        }),
    }),
    runBestEffortSideEffect({
      logger: context.logger,
      event: "driver_offer_notification_tracking_failed",
      details: logDetails,
      fn: () =>
        context.stores.rideNotifications.upsertMany([
          {
            rideId: offer.rideId,
            driverId: offer.driverId,
            lastNotifiedStep: offer.searchStep,
            lastNotifiedAt: offer.createdAt ?? context.now(),
          },
        ]),
    }),
  ]);

  if (notificationOutcome.status === "rejected") {
    context.logger?.error?.({
      event: "driver_offer_notification_attempt_enqueue_failed",
      ...logDetails,
      err: String(notificationOutcome.reason),
    });
    throw notificationOutcome.reason;
  }
  if (notificationOutcome.value?.ok !== true) {
    context.logger?.error?.({
      event: "driver_offer_notification_attempt_enqueue_failed",
      ...logDetails,
      result: notificationOutcome.value ?? null,
    });
    throw new Error(
      `Failed to enqueue driver notification attempt for offer ${offer.id}.`
    );
  }
}

module.exports = driverOfferCreatedHandler;
