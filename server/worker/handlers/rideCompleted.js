const {
  buildRideStatePayload,
  publishCriticalRideState,
  runBestEffortSideEffect,
} = require("./shared");

async function rideCompletedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.completed",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.completed",
      eventId: event?.id ?? null,
      actorId: payload.driverId ?? ride.driverId ?? null,
    }),
  });

  await runBestEffortSideEffect({
    logger: context.logger,
    event: "ride_completed_student_fcm_failed",
    details: { rideId, studentId: ride.studentId ?? null },
    fn: () =>
      context.fcmService.notifyStudentRideStatus({
        logger: context.logger,
        studentId: ride.studentId ?? null,
        rideId,
        status: "completed",
        fcmTokens: context.fcmTokens,
      }),
  });
}

module.exports = rideCompletedHandler;
