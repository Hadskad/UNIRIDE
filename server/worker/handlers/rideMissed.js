const {
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");
const {
  notifyRideStatusStudents,
} = require("../../services/studentRideNotificationFanout");

async function rideMissedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.missed",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.missed",
      eventId: event?.id ?? null,
      actorId: payload.actorId ?? ride.driverId ?? null,
    }),
  });

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_missed_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null, rideType: ride.rideType ?? "private" },
    fn: () =>
      notifyRideStatusStudents({
        notifier: context.fcmService,
        logger: context.logger,
        ride,
        ridePassengers: context.stores.ridePassengers,
        status: "missed",
        fcmTokens: context.fcmTokens,
        notificationAttempts: context.stores.workflow.notificationAttempts,
        concurrency: context.fcmConcurrency,
        nowMs: context.now?.() ?? Date.now(),
      }),
  });
}

module.exports = rideMissedHandler;
