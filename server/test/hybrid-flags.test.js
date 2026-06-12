const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isScheduledDispatchEnabled,
  isWorkerEventTypeEnabled,
  isWorkerFcmEnabled,
  parseBooleanFlagWithDefault,
  readHybridFlags,
  shouldRunLegacySideEffects,
  shouldUseHybridWorkflow,
} = require("../hybridFlags");

test("readHybridFlags applies safe defaults for worker-owned Option 2 flags", () => {
  const flags = readHybridFlags({});

  assert.equal(flags.outboxWriteEnabled, false);
  assert.equal(flags.workerProcessingEnabled, false);
  assert.equal(flags.broadcastPublishEnabled, false);
  assert.equal(flags.legacySideEffectsEnabled, false);
  assert.equal(flags.workerFcmEnabled, true);
  assert.equal(flags.workerRideRequestsEnabled, true);
  assert.equal(flags.scheduledDispatchEnabled, true);
  assert.equal(flags.workerRideStateEffectsEnabled, true);
  assert.equal(flags.driverOffersSnapshotSource, "legacy");
  assert.equal(flags.rideProgressSource, "legacy");
});

test("hybrid flag helpers enforce explicit rollback-only legacy side effects", () => {
  const flags = readHybridFlags({
    HYBRID_OUTBOX_WRITE_ENABLED: "true",
    HYBRID_LEGACY_SIDE_EFFECTS_ENABLED: "false",
    HYBRID_WORKER_FCM_ENABLED: "",
  });

  assert.equal(shouldUseHybridWorkflow(flags), true);
  assert.equal(shouldRunLegacySideEffects(flags), false);
  assert.equal(isWorkerFcmEnabled(flags), true);
  assert.equal(isScheduledDispatchEnabled(flags), true);
  assert.equal(parseBooleanFlagWithDefault("", true), true);
  assert.equal(parseBooleanFlagWithDefault("false", true), false);
});

test("scheduled dispatch requires its flag and ride-request worker processing", () => {
  assert.equal(isScheduledDispatchEnabled(readHybridFlags({})), true);
  assert.equal(
    isScheduledDispatchEnabled(
      readHybridFlags({
        HYBRID_SCHEDULED_DISPATCH_ENABLED: "false",
      })
    ),
    false
  );
  assert.equal(
    isScheduledDispatchEnabled(
      readHybridFlags({
        HYBRID_WORKER_RIDE_REQUESTS_ENABLED: "false",
      })
    ),
    false
  );
});

test("worker event category flags gate request and ride-state handlers separately", () => {
  const flags = readHybridFlags({
    HYBRID_WORKER_RIDE_REQUESTS_ENABLED: "false",
    HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED: "false",
  });

  assert.equal(isWorkerEventTypeEnabled(flags, "ride.requested"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "search.expansion_due"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "driver.availability.refreshed"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "driver_offer.created"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.accepted"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.requeued"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.grace_window_started"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.cancelled"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.completed"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.missed"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "ride.status_changed"), false);
  assert.equal(isWorkerEventTypeEnabled(flags, "custom.event"), true);
});
