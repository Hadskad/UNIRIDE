const {
  buildOfferWithdrawnPayload,
  buildRideStatePayload,
  mapWithConcurrency,
  publishCriticalRideState,
  publishDriverOfferBestEffort,
  runBestEffortSideEffect,
} = require("./shared");
const {
  notifyRideStatusStudents,
} = require("../../services/studentRideNotificationFanout");

const OFFER_WITHDRAWAL_CONCURRENCY = 10;

async function rideCancelledHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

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

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  const withdrawnOffers = (offers ?? []).filter((offer) => offer.status === "withdrawn");
  await mapWithConcurrency(
    withdrawnOffers,
    OFFER_WITHDRAWAL_CONCURRENCY,
    async (offer) =>
      publishDriverOfferBestEffort({
        realtimePublisher: context.realtimePublisher,
        logger: context.logger,
        logEvent: "offer_withdrawn_broadcast_failed",
        details: {
          rideId,
          driverId: offer.driverId,
          offerId: offer.id,
        },
        message: {
          driverId: offer.driverId,
          event: "offer.withdrawn",
          payload: buildOfferWithdrawnPayload(offer),
        },
      })
  );

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_cancelled_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null, rideType: ride.rideType ?? "private" },
    fn: () =>
      notifyRideStatusStudents({
        notifier: context.fcmService,
        logger: context.logger,
        ride,
        ridePassengers: context.stores.ridePassengers,
        status: "cancelled",
        fcmTokens: context.fcmTokens,
        notificationAttempts: context.stores.workflow.notificationAttempts,
        concurrency: context.fcmConcurrency,
        nowMs: context.now?.() ?? Date.now(),
      }),
  });
}

module.exports = rideCancelledHandler;
