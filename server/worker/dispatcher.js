const rideRequestedHandler = require("./handlers/rideRequested");
const searchExpansionDueHandler = require("./handlers/searchExpansionDue");
const driverAvailabilityRefreshedHandler = require("./handlers/driverAvailabilityRefreshed");
const driverOfferCreatedHandler = require("./handlers/driverOfferCreated");
const rideAcceptedHandler = require("./handlers/rideAccepted");
const rideRequeuedHandler = require("./handlers/rideRequeued");
const rideGraceWindowStartedHandler = require("./handlers/rideGraceWindowStarted");
const rideCancelledHandler = require("./handlers/rideCancelled");
const rideCompletedHandler = require("./handlers/rideCompleted");
const rideMissedHandler = require("./handlers/rideMissed");
const rideStatusChangedHandler = require("./handlers/rideStatusChanged");
const scheduledRideLifecycleHandler = require("./handlers/scheduledRideLifecycle");
const { isWorkerEventTypeEnabled } = require("../hybridFlags");

function createWorkerDispatcher(services = {}) {
  const handlers = {
    "ride.requested": rideRequestedHandler,
    "search.expansion_due": searchExpansionDueHandler,
    "driver.availability.refreshed": driverAvailabilityRefreshedHandler,
    "driver_offer.created": driverOfferCreatedHandler,
    "ride.accepted": rideAcceptedHandler,
    "ride.requeued": rideRequeuedHandler,
    "ride.grace_window_started": rideGraceWindowStartedHandler,
    "ride.cancelled": rideCancelledHandler,
    "ride.completed": rideCompletedHandler,
    "ride.missed": rideMissedHandler,
    "ride.status_changed": rideStatusChangedHandler,
    "ride.pickup_approaching_20m": scheduledRideLifecycleHandler,
    "ride.pickup_approaching_10m": scheduledRideLifecycleHandler,
    "ride.matching_failed": scheduledRideLifecycleHandler,
    "ride.driver_assignment_failed": scheduledRideLifecycleHandler,
    "ride.keep_waiting_window_closed": scheduledRideLifecycleHandler,
  };

  return async function dispatch(event, context) {
    if (!isWorkerEventTypeEnabled(context.hybridFlags, event?.eventType)) {
      throw new Error(`Worker processing for event type "${event?.eventType ?? "unknown"}" is disabled by rollout flag.`);
    }

    const handler = handlers[event?.eventType];
    if (!handler) {
      throw new Error(`Unsupported outbox event type "${event?.eventType ?? "unknown"}".`);
    }

    return handler(event, {
      ...context,
      ...services,
    });
  };
}

module.exports = {
  createWorkerDispatcher,
};
