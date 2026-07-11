const {
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");
const {
  notifyScheduledRideEventStudents,
} = require("../../services/studentRideNotificationFanout");
const {
  expectedStudentStatusDetailForScheduledEvent,
  isScheduledRideNotificationCurrent,
  normalizeScheduledRideNotificationEvent,
} = require("../../services/scheduledRideNotificationContract");

async function scheduledRideLifecycleHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const scheduledEvent = normalizeScheduledRideNotificationEvent(
    payload.scheduledEvent ?? payload.eventType
  );
  if (!rideId) return;

  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await publishCriticalRideState(context, {
    rideId,
    event: event.eventType,
    payload: buildRideStatePayload({
      ride,
      eventType: event.eventType,
      eventId: event?.id ?? null,
      actorId: payload.actorId ?? null,
    }),
  });

  if (!scheduledEvent) return;

  if (!isScheduledRideNotificationCurrent({ ride, eventType: scheduledEvent })) {
    context.logger?.info?.({
      event: "scheduled_ride_lifecycle_event_stale_skipped",
      rideId,
      scheduledEvent,
      currentStatus: ride.status ?? null,
      currentStudentStatusDetail: ride.studentStatusDetail ?? null,
      expectedStudentStatusDetail:
        expectedStudentStatusDetailForScheduledEvent(scheduledEvent),
    });
    return;
  }

  const result = await runBestEffortSideEffect({
    logger: context.logger,
    event: "scheduled_ride_student_fcm_failed",
    details: {
      rideId,
      scheduledEvent,
      rideType: ride.rideType ?? "private",
    },
    fn: () =>
      notifyScheduledRideEventStudents({
        notifier: context.fcmService,
        logger: context.logger,
        fcmTokens: context.fcmTokens,
        notificationAttempts: context.stores.workflow.notificationAttempts,
        ride,
        ridePassengers: context.stores.ridePassengers,
        eventType: scheduledEvent,
        concurrency: context.fcmConcurrency,
        nowMs: context.now?.() ?? Date.now(),
      }),
  });
  context.logger?.info?.({
    event: "scheduled_ride_lifecycle_event_fcm_sent",
    rideId,
    scheduledEvent,
    studentCount: Number(result?.count ?? 0),
  });
}

module.exports = scheduledRideLifecycleHandler;
