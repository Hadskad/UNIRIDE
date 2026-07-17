const {
  buildOfferWithdrawnPayload,
  buildRideStatePayload,
  mapWithConcurrency,
  publishCriticalRideState,
  publishDriverOfferBestEffort,
  runCriticalSideEffect,
} = require("./shared");
const {
  notifyRideAcceptedStudents,
  notifyScheduledRideEventStudents,
} = require("../../services/studentRideNotificationFanout");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
} = require("../../services/scheduledRideNotificationContract");
const {
  normalizeSharedScheduledPolicy,
} = require("../../services/sharedScheduledPolicy");

const OFFER_WITHDRAWAL_CONCURRENCY = 10;

async function rideAcceptedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  const isScheduledRide = (ride.scheduleType ?? "on_demand") === "scheduled";
  const scheduledEvent = SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED;
  const scheduledPolicy = isScheduledRide
    ? normalizeSharedScheduledPolicy(
        await (context.sharedScheduledPolicyReader?.() ?? Promise.resolve({}))
      )
    : null;
  if (
    isScheduledRide &&
    ride.scheduledDepartureAt != null &&
    typeof context.stores.workflow.scheduledRideLifecycle?.scheduleReminderJobs === 'function'
  ) {
    const scheduleResult =
      await context.stores.workflow.scheduledRideLifecycle.scheduleReminderJobs({
        rideId,
        scheduledDepartureAt: ride.scheduledDepartureAt,
        now: context.now?.() ?? Date.now(),
        pickupReminderLeadMinutes: scheduledPolicy.pickupReminderLeadMinutes,
        finalReminderLeadMinutes: scheduledPolicy.finalReminderLeadMinutes,
      });
    if (scheduleResult?.ok !== true) {
      throw new Error(`Failed to schedule reminder jobs for ride ${rideId}.`);
    }
  }
  const fcmResult = await runCriticalSideEffect({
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
          notificationAttempts: context.stores.workflow.notificationAttempts,
          ride,
        ridePassengers: context.stores.ridePassengers,
          concurrency: context.fcmConcurrency,
          nowMs: context.now?.() ?? Date.now(),
        });
    },
  });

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

  if (isScheduledRide) {
    context.logger?.info?.({
      event: "scheduled_ride_lifecycle_event_fcm_sent",
      rideId,
      scheduledEvent,
      studentCount: Number(fcmResult?.count ?? 0),
    });
  }
}

module.exports = rideAcceptedHandler;
