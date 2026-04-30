async function rideStatusChangedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await context.realtimePublisher.publishRideState({
    rideId,
    event: "ride.status_changed",
    payload: {
      rideId,
      status: ride.status,
    },
  });
}

module.exports = rideStatusChangedHandler;
