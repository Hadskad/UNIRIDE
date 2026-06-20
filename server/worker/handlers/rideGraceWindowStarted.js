const {
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");
const {
  notifyScheduledRideEventStudents,
} = require("../../services/studentRideNotificationFanout");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  isScheduledRideNotificationCurrent,
} = require("../../services/scheduledRideNotificationContract");

async function rideGraceWindowStartedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.grace_window_started",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.grace_window_started",
      eventId: event?.id ?? null,
      actorId: payload.driverId ?? ride.driverId ?? null,
    }),
  });

  const isScheduledRide = (ride.scheduleType ?? "on_demand") === "scheduled";
  const scheduledEvent = SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED;
  const fcmResult = await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_grace_window_student_fcm_failed",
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
      return context.fcmService.notifyStudentGraceWindowStarted({
        logger: context.logger,
        studentId: ride.studentId,
        rideId,
        graceWindowEndsAt: ride.graceWindowEndsAt ?? payload.graceWindowEndsAt ?? null,
        fcmTokens: context.fcmTokens,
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

module.exports = rideGraceWindowStartedHandler;
