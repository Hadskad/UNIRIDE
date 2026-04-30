const { buildOfferWithdrawnPayload } = require("./shared");

async function rideAcceptedHandler(event, context) {
  const payload = event?.payloadJson ?? {};
  const rideId = event?.aggregateId ?? payload.rideId;
  const ride = await context.stores.rides.getRideById(rideId);
  if (!ride) return;

  await context.fcmService.notifyStudentRideAccepted({
    logger: context.logger,
    studentId: ride.studentId ?? null,
    rideId,
    fcmTokens: context.fcmTokens,
  });

  const offers = await context.stores.workflow.driverOffers.listByRideId(rideId);
  for (const offer of offers ?? []) {
    if (offer.driverId === ride.driverId || offer.status !== "withdrawn") continue;
    await context.realtimePublisher.publishDriverOffer({
      driverId: offer.driverId,
      event: "offer.accepted_elsewhere",
      payload: buildOfferWithdrawnPayload(offer),
    });
  }

  await context.realtimePublisher.publishRideState({
    rideId,
    event: "ride.accepted",
    payload: {
      rideId,
      status: "accepted",
      driverId: ride.driverId ?? null,
      driverName: ride.driverName ?? null,
      driverPhone: ride.driverPhone ?? null,
      vehicleInfo: ride.vehicleInfo ?? null,
      scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
      driverToPickupMeters: ride.driverToPickupMeters ?? null,
      routeBaseFareNaira: ride.routeBaseFareNaira ?? null,
      driverPickupSurchargeNaira: ride.driverPickupSurchargeNaira ?? null,
      fareNaira: ride.fareNaira ?? null,
      fareMessage: ride.fareMessage ?? null,
    },
  });
}

module.exports = rideAcceptedHandler;
