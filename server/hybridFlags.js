function parseBooleanFlag(value) {
  return (value ?? "").toString().trim().toLowerCase() === "true";
}

function parseBooleanFlagWithDefault(value, defaultValue) {
  if (value == null || `${value}`.trim() === "") {
    return defaultValue;
  }
  return parseBooleanFlag(value);
}

function parseEnumFlag(value, fallback, allowedValues) {
  const normalized = (value ?? "").toString().trim().toLowerCase();
  return allowedValues.includes(normalized) ? normalized : fallback;
}

function readHybridFlags(env = process.env) {
  return {
    outboxWriteEnabled: parseBooleanFlag(env.HYBRID_OUTBOX_WRITE_ENABLED),
    workerProcessingEnabled: parseBooleanFlag(env.HYBRID_WORKER_PROCESSING_ENABLED),
    broadcastPublishEnabled: parseBooleanFlag(env.HYBRID_BROADCAST_PUBLISH_ENABLED),
    legacySideEffectsEnabled: parseBooleanFlag(env.HYBRID_LEGACY_SIDE_EFFECTS_ENABLED),
    workerFcmEnabled: parseBooleanFlagWithDefault(env.HYBRID_WORKER_FCM_ENABLED, true),
    workerRideRequestsEnabled: parseBooleanFlagWithDefault(
      env.HYBRID_WORKER_RIDE_REQUESTS_ENABLED,
      true
    ),
    scheduledDispatchEnabled: parseBooleanFlagWithDefault(
      env.HYBRID_SCHEDULED_DISPATCH_ENABLED,
      true
    ),
    workerRideStateEffectsEnabled: parseBooleanFlagWithDefault(
      env.HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED,
      true
    ),
    driverOffersRealtimeServerEnabled: parseBooleanFlag(
      env.HYBRID_DRIVER_OFFERS_REALTIME_SERVER_ENABLED
    ),
    rideStateRealtimeServerEnabled: parseBooleanFlag(
      env.HYBRID_RIDE_STATE_REALTIME_SERVER_ENABLED
    ),
    driverOffersSnapshotSource: parseEnumFlag(
      env.HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE,
      "legacy",
      ["legacy", "hybrid"]
    ),
    rideProgressSource: parseEnumFlag(
      env.HYBRID_RIDE_PROGRESS_SOURCE,
      "legacy",
      ["legacy", "hybrid"]
    ),
  };
}

function shouldUseHybridWorkflow(flags) {
  return flags?.outboxWriteEnabled === true;
}

function shouldRunLegacySideEffects(flags) {
  return flags?.legacySideEffectsEnabled === true;
}

function isWorkerFcmEnabled(flags) {
  return flags?.workerFcmEnabled === true;
}

function isScheduledDispatchEnabled(flags) {
  return (
    flags?.scheduledDispatchEnabled === true &&
    flags?.workerRideRequestsEnabled === true
  );
}

function isWorkerEventTypeEnabled(flags, eventType) {
  const normalized = (eventType ?? "").toString().trim().toLowerCase();
  if (!normalized) return false;

  if (
    normalized === "ride.requested" ||
    normalized === "search.expansion_due" ||
    normalized === "driver.availability.refreshed" ||
    normalized === "driver_offer.created"
  ) {
    return flags?.workerRideRequestsEnabled === true;
  }

  if (
    normalized === "ride.accepted" ||
    normalized === "ride.requeued" ||
    normalized === "ride.grace_window_started" ||
    normalized === "ride.cancelled" ||
    normalized === "ride.completed" ||
    normalized === "ride.missed" ||
    normalized === "ride.status_changed" ||
    normalized === "ride.pickup_approaching_20m" ||
    normalized === "ride.pickup_approaching_10m" ||
    normalized === "ride.matching_failed" ||
    normalized === "ride.driver_assignment_failed"
  ) {
    return flags?.workerRideStateEffectsEnabled === true;
  }

  return true;
}

module.exports = {
  parseBooleanFlag,
  parseBooleanFlagWithDefault,
  readHybridFlags,
  shouldUseHybridWorkflow,
  shouldRunLegacySideEffects,
  isWorkerFcmEnabled,
  isScheduledDispatchEnabled,
  isWorkerEventTypeEnabled,
};
