const {
  buildOfferWithdrawnPayload,
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");

async function rideCancelledHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  for (const offer of offers ?? []) {
    if (offer.status !== "withdrawn") continue;
    await context.realtimePublisher.publishDriverOffer({
      driverId: offer.driverId,
      event: "offer.withdrawn",
      payload: buildOfferWithdrawnPayload(offer),
    });
  }

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.cancelled",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.cancelled",
      eventId: event?.id ?? null,
      actorId: payload.cancelledBy ?? null,
    }),
  });

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_cancelled_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null },
    fn: () =>
      context.fcmService.notifyStudentRideStatus({
        logger: context.logger,
        studentId: ride.studentId ?? null,
        rideId,
        status: "cancelled",
        fcmTokens: context.fcmTokens,
      }),
  });
}

module.exports = rideCancelledHandler;
