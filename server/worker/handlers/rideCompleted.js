async function rideCompletedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await context.fcmService.notifyStudentRideStatus({
    logger: context.logger,
    studentId: ride.studentId ?? null,
    rideId,
    status: "completed",
    fcmTokens: context.fcmTokens,
  });

  await context.realtimePublisher.publishRideState({
    rideId,
    event: "ride.completed",
    payload: {
      rideId,
      status: "completed",
    },
  });
}

module.exports = rideCompletedHandler;
