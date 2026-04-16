const test = require("node:test");
const assert = require("node:assert/strict");

const driverController = require("../driverController");
const {
  createTempSqliteStores,
  createTestLogger,
  createTestNotificationService,
  invokeHandler,
} = require("../test-support/helpers");

function createDriverLocationHandler(stores) {
  return driverController.postDriverLocation({
    driverLocations: stores.driverLocations,
    rides: stores.rides,
    rideNotifications: stores.rideNotifications,
    logger: createTestLogger(),
    notificationService: createTestNotificationService(),
    fcmTokens: stores.fcmTokens,
  });
}

test("postDriverLocation returns an ack payload with effective timestamps and coordinates", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = createDriverLocationHandler(ctx.stores);
    const sampledAtMs = Date.now() - 5000;

    const response = await invokeHandler(handler, {
      body: {
        driverId: "driver_1",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs,
        available: true,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.applied, true);
    assert.equal(response.body?.driverId, "driver_1");
    assert.equal(response.body?.sampledAtMs, sampledAtMs);
    assert.equal(response.body?.effectiveSampledAtMs, sampledAtMs);
    assert.equal(response.body?.effectiveLat, 11.85);
    assert.equal(response.body?.effectiveLng, 13.16);
    assert.equal(response.body?.effectiveAvailable, true);
    assert.ok(Number.isInteger(response.body?.receivedAt));
    assert.equal(response.body?.effectiveReceivedAt, response.body?.receivedAt);

    const stored = await ctx.stores.driverLocations.getByDriverId("driver_1");
    assert.equal(stored?.sampledAt, sampledAtMs);
    assert.equal(stored?.lat, 11.85);
    assert.equal(stored?.lng, 13.16);
    assert.equal(stored?.available, 1);
  } finally {
    ctx.cleanup();
  }
});

test("postDriverLocation ignores out-of-order samples and returns the effective stored location", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = createDriverLocationHandler(ctx.stores);
    const now = Date.now();

    const first = await invokeHandler(handler, {
      body: {
        driverId: "driver_1",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs: now,
        available: true,
      },
      user: { uid: "driver_1" },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body?.applied, true);

    const stale = await invokeHandler(handler, {
      body: {
        driverId: "driver_1",
        lat: 12.5,
        lng: 14.5,
        sampledAtMs: now - 15000,
        available: false,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(stale.statusCode, 200);
    assert.equal(stale.body?.applied, false);
    assert.equal(stale.body?.effectiveLat, 11.85);
    assert.equal(stale.body?.effectiveLng, 13.16);
    assert.equal(stale.body?.effectiveAvailable, true);
    assert.equal(stale.body?.effectiveSampledAtMs, now);

    const stored = await ctx.stores.driverLocations.getByDriverId("driver_1");
    assert.equal(stored?.lat, 11.85);
    assert.equal(stored?.lng, 13.16);
    assert.equal(stored?.sampledAt, now);
    assert.equal(stored?.available, 1);
  } finally {
    ctx.cleanup();
  }
});

test("postDriverLocation accepts keepalive refreshes without replacing a newer sampled position", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = createDriverLocationHandler(ctx.stores);
    const now = Date.now();
    const initialSampledAt = now - 70000;

    const first = await invokeHandler(handler, {
      body: {
        driverId: "driver_1",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs: initialSampledAt,
        available: true,
      },
      user: { uid: "driver_1" },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body?.applied, true);

    const keepalive = await invokeHandler(handler, {
      body: {
        driverId: "driver_1",
        lat: 12.5,
        lng: 14.5,
        sampledAtMs: initialSampledAt - 15000,
        available: true,
        isKeepalive: true,
        heartbeatAtMs: now,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(keepalive.statusCode, 200);
    assert.equal(keepalive.body?.applied, false);
    assert.equal(keepalive.body?.keepaliveAccepted, true);
    assert.equal(keepalive.body?.freshnessUpdated, true);
    assert.equal(keepalive.body?.effectiveLat, 11.85);
    assert.equal(keepalive.body?.effectiveLng, 13.16);
    assert.equal(keepalive.body?.effectiveSampledAtMs, initialSampledAt);
    assert.ok(keepalive.body?.effectiveReceivedAt >= first.body?.effectiveReceivedAt);

    const stored = await ctx.stores.driverLocations.getByDriverId("driver_1");
    assert.equal(stored?.lat, 11.85);
    assert.equal(stored?.lng, 13.16);
    assert.equal(stored?.sampledAt, initialSampledAt);
    assert.ok(stored?.updatedAt >= first.body?.effectiveReceivedAt);
    assert.equal(stored?.available, 1);
  } finally {
    ctx.cleanup();
  }
});
