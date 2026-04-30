const { buildOfferWithdrawnPayload } = require("./shared");

async function rideCancelledHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await context.fcmService.notifyStudentRideStatus({
    logger: context.logger,
    studentId: ride.studentId ?? null,
    rideId,
    status: "cancelled",
    fcmTokens: context.fcmTokens,
  });

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  for (const offer of offers ?? []) {
    if (offer.status !== "withdrawn") continue;
    await context.realtimePublisher.publishDriverOffer({
      driverId: offer.driverId,
      event: "offer.withdrawn",
      payload: buildOfferWithdrawnPayload(offer),
    });
  }

  await context.realtimePublisher.publishRideState({
    rideId,
    event: "ride.cancelled",
    payload: {
      rideId,
      status: "cancelled",
    },
  });
}

module.exports = rideCancelledHandler;
