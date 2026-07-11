const test = require("node:test");
const assert = require("node:assert/strict");

const { createStores } = require("../storage");

function restoreEnv(snapshot) {
  for (const key of Object.keys(snapshot)) {
    if (snapshot[key] == null) {
      delete process.env[key];
    } else {
      process.env[key] = snapshot[key];
    }
  }
}

test("createStores rejects production startup when Supabase credentials are missing", async () => {
  const snapshot = {
    NODE_ENV: process.env.NODE_ENV,
    UNIRIDE_STORAGE: process.env.UNIRIDE_STORAGE,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  process.env.NODE_ENV = "production";
  delete process.env.UNIRIDE_STORAGE;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    await assert.rejects(
      createStores(),
      /Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY for UNIRIDE_STORAGE=supabase\./
    );
  } finally {
    restoreEnv(snapshot);
  }
});

test("createStores allows supabase mode in production", async () => {
  const snapshot = {
    NODE_ENV: process.env.NODE_ENV,
    UNIRIDE_STORAGE: process.env.UNIRIDE_STORAGE,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  process.env.NODE_ENV = "production";
  process.env.UNIRIDE_STORAGE = "supabase";
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

  try {
    const result = await createStores();
    assert.equal(result.mode, "supabase");
    assert.ok(result.stores);
    assert.equal(typeof result.stores.runtime?.ping, "function");
    assert.equal(typeof result.stores.runtime?.getOutboxMetrics, "function");
    assert.equal(typeof result.stores.runtime?.getWorkerHealthMetrics, "function");
    assert.equal(typeof result.stores.runtime?.listWorkerStatuses, "function");
    assert.equal(typeof result.stores.runtime?.upsertWorkerStatus, "function");
    assert.equal(typeof result.stores.runtime?.upsertWorkerHealthSnapshot, "function");
    assert.equal(typeof result.stores.runtime?.recordWorkerEventTypeMetric, "function");
    assert.equal(typeof result.stores.runtime?.recordWorkerClaimConflict, "function");
    assert.equal(typeof result.stores.workflow?.rides?.createRideRequest, "function");
    assert.equal(typeof result.stores.workflow?.rides?.claimRideAcceptance, "function");
    assert.equal(typeof result.stores.workflow?.outbox?.enqueueEvent, "function");
    assert.equal(typeof result.stores.workflow?.outbox?.claimBatch, "function");
    assert.equal(typeof result.stores.workflow?.outbox?.completeEvent, "function");
    assert.equal(typeof result.stores.workflow?.outbox?.failEvent, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.enqueueAttempt, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.claimDue, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.claimByDedupeKey, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.markSent, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.scheduleRetry, "function");
    assert.equal(typeof result.stores.workflow?.notificationAttempts?.markFailed, "function");
    assert.equal(typeof result.stores.workflow?.driverOffers?.getById, "function");
    assert.equal(typeof result.stores.workflow?.driverOffers?.listByRideId, "function");
    assert.equal(typeof result.stores.workflow?.driverOffers?.enqueueMissingCreatedEvents, "function");
    assert.equal(typeof result.stores.workflow?.rideSearchState?.getByRideId, "function");
    assert.equal(typeof result.stores.workflow?.rideSearchState?.listDue, "function");
    assert.equal(typeof result.stores.workflow?.rideSearchState?.applyDispatch, "function");
    result.stores.close?.();
  } finally {
    restoreEnv(snapshot);
  }
});

