const {
  buildOfferWithdrawnPayload,
  buildRideStatePayload,
  mapWithConcurrency,
  publishCriticalRideState,
  publishDriverOfferBestEffort,
  runBestEffortSideEffect,
} = require("./shared");
const {
  notifyRideAcceptedStudents,
} = require("../../services/studentRideNotificationFanout");

const OFFER_WITHDRAWAL_CONCURRENCY = 10;

async function rideAcceptedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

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

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  const withdrawnOffers = (offers ?? []).filter(
    (offer) => offer.driverId !== ride.driverId && offer.status === "withdrawn"
  );
  await mapWithConcurrency(
    withdrawnOffers,
    OFFER_WITHDRAWAL_CONCURRENCY,
    async (offer) =>
      publishDriverOfferBestEffort({
        realtimePublisher: context.realtimePublisher,
        logger: context.logger,
        logEvent: "offer_accepted_elsewhere_broadcast_failed",
        details: {
          rideId,
          driverId: offer.driverId,
          offerId: offer.id,
        },
        message: {
          driverId: offer.driverId,
          event: "offer.accepted_elsewhere",
          payload: buildOfferWithdrawnPayload(offer),
        },
      })
  );

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_accepted_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null, rideType: ride.rideType ?? "private" },
    fn: () =>
      notifyRideAcceptedStudents({
        notifier: context.fcmService,
        logger: context.logger,
        fcmTokens: context.fcmTokens,
        ride,
        ridePassengers: context.stores.ridePassengers,
        concurrency: context.fcmConcurrency,
      }),
  });
}

module.exports = rideAcceptedHandler;
