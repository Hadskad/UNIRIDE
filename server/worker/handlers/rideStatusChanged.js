const { buildRideStatePayload, publishCriticalRideState } = require("./shared");

async function rideStatusChangedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await publishCriticalRideState(context, {
    rideId,
    event: "ride.status_changed",
    payload: buildRideStatePayload({
      ride,
      eventType: "ride.status_changed",
      eventId: event?.id ?? null,
      actorId: payload.driverId ?? ride.driverId ?? null,
    }),
  });
}

module.exports = rideStatusChangedHandler;
