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
  notifyScheduledRideEventStudents,
} = require("../../services/studentRideNotificationFanout");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  isScheduledRideNotificationCurrent,
} = require("../../services/scheduledRideNotificationContract");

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

  const isScheduledRide = (ride.scheduleType ?? "on_demand") === "scheduled";
  const scheduledEvent = SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED;
  const fcmResult = await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_accepted_student_fcm_failed",
    details: {
      rideId,
      studentId: ride.studentId ?? null,
      rideType: ride.rideType ?? "private",
      scheduledEvent: isScheduledRide ? scheduledEvent : null,
    },
    fn: () => {
      if (isScheduledRide) {
        if (!isScheduledRideNotificationCurrent({ ride, eventType: scheduledEvent })) {
          context.logger?.info?.({
            event: "scheduled_ride_lifecycle_event_stale_skipped",
            rideId,
            scheduledEvent,
            currentStatus: ride.status ?? null,
            currentStudentStatusDetail: ride.studentStatusDetail ?? null,
          });
          return { studentIds: [], count: 0, skipped: true };
        }
        return notifyScheduledRideEventStudents({
          notifier: context.fcmService,
          logger: context.logger,
          fcmTokens: context.fcmTokens,
          notificationAttempts: context.stores.workflow.notificationAttempts,
          ride,
          ridePassengers: context.stores.ridePassengers,
          eventType: scheduledEvent,
          concurrency: context.fcmConcurrency,
          nowMs: context.now?.() ?? Date.now(),
        });
      }
      return notifyRideAcceptedStudents({
        notifier: context.fcmService,
        logger: context.logger,
        fcmTokens: context.fcmTokens,
        ride,
        ridePassengers: context.stores.ridePassengers,
        concurrency: context.fcmConcurrency,
      });
    },
  });
  if (isScheduledRide && !fcmResult?.skipped) {
    context.logger?.info?.({
      event: "scheduled_ride_lifecycle_event_fcm_sent",
      rideId,
      scheduledEvent,
      studentCount: Number(fcmResult?.count ?? 0),
    });
  }
}

module.exports = rideAcceptedHandler;
