const {
  buildOfferWithdrawnPayload,
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");

async function rideAcceptedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  for (const offer of offers ?? []) {
    if (offer.driverId === ride.driverId || offer.status !== "withdrawn") continue;
    await context.realtimePublisher.publishDriverOffer({
      driverId: offer.driverId,
      event: "offer.accepted_elsewhere",
      payload: buildOfferWithdrawnPayload(offer),
    });
  }

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.accepted",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.accepted",
      eventId: event?.id ?? null,
      actorId: payload.driverId ?? ride.driverId ?? null,
    }),
  });

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_accepted_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null },
    fn: () =>
      context.fcmService.notifyStudentRideAccepted({
        logger: context.logger,
        studentId: ride.studentId ?? null,
        rideId,
        fcmTokens: context.fcmTokens,
      }),
  });
}

module.exports = rideAcceptedHandler;
