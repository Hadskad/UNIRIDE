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

test("postDriverLocation only updates driver location state in worker-primary mode", async () => {
  const ctx = createTempSqliteStores();
  let catchUpCalls = 0;

  try {
    const handler = driverController.postDriverLocation({
      driverLocations: ctx.stores.driverLocations,
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      rideNotifications: ctx.stores.rideNotifications,
      logger: createTestLogger(),
      notificationService: {
        async notifyDriverAvailabilityCatchUp() {
          catchUpCalls += 1;
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: {
        driverId: "driver_option2",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs: Date.now(),
        available: true,
      },
      user: { uid: "driver_option2" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(catchUpCalls, 0);

    const stored = await ctx.stores.driverLocations.getByDriverId("driver_option2");
    assert.equal(stored?.lat, 11.85);
    assert.equal(stored?.lng, 13.16);
    assert.equal(stored?.available, 1);
  } finally {
    ctx.cleanup();
  }
});

test("postDriverLocation publishes assigned active ride driver locations to ride realtime", async () => {
  const ctx = createTempSqliteStores();
  const published = [];
  const originalDateNow = Date.now;
  let currentNow = 3_000_000;

  try {
    Date.now = () => currentNow;
    await ctx.stores.rides.insertRide({
      id: "ride_active_location",
      pickupId: "park",
      pickupLat: 11.85,
      pickupLng: 13.16,
      pickupName: "Park",
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "waiting",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: currentNow - 20_000,
      updatedAt: currentNow - 20_000,
    });
    await ctx.stores.rides.acceptRide({
      rideId: "ride_active_location",
      driverId: "driver_live",
      driverName: "Driver Live",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: currentNow - 10_000,
    });

    const handler = driverController.postDriverLocation({
      driverLocations: ctx.stores.driverLocations,
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      rideNotifications: ctx.stores.rideNotifications,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        broadcastPublishEnabled: true,
        rideStateRealtimeServerEnabled: true,
      },
      realtimePublisher: {
        async publishRideState(message) {
          published.push(message);
          return { ok: true };
        },
      },
    });

    const response = await invokeHandler(handler, {
      body: {
        driverId: "driver_live",
        lat: 11.855,
        lng: 13.165,
        accuracyMeters: 12,
        sampledAtMs: currentNow - 500,
        available: true,
      },
      user: { uid: "driver_live" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(published.length, 1);
    assert.equal(published[0]?.rideId, "ride_active_location");
    assert.equal(published[0]?.event, "driver.location_updated");
    assert.deepEqual(published[0]?.payload, {
      rideId: "ride_active_location",
      driverId: "driver_live",
      lat: 11.855,
      lng: 13.165,
      accuracyMeters: 12,
      sampledAt: currentNow - 500,
      updatedAt: currentNow,
    });
  } finally {
    Date.now = originalDateNow;
    ctx.cleanup();
  }
});

test("getAvailableRides returns hybrid driver offer snapshots without spatial scanning", async () => {
  let listWaitingRidesCalled = false;
  const handler = driverController.getAvailableRides({
    rides: {
      async listWaitingRides() {
        listWaitingRidesCalled = true;
        return [];
      },
    },
    workflow: {
      driverOffers: {
        async listPendingByDriverId({ driverId, limit }) {
          assert.equal(driverId, "driver_snapshot");
          assert.equal(limit, 100);
          return [
            {
              id: "offer_snapshot_1",
              rideId: "ride_snapshot_1",
              driverId,
              status: "pending",
              searchStep: 1,
              distanceMeters: 250,
              pickupName: "Female Hostel",
              pickupLat: 11.855,
              pickupLng: 13.152,
              destinationName: "Library",
              destLat: 11.86,
              destLng: 13.16,
              scheduledTimeLabel: "6:20 AM",
              rideType: "shared",
              seatCount: 5,
              passengerCount: 5,
              seatCapacity: 5,
              scheduleType: "scheduled",
              scheduledDate: "2026-06-04",
              scheduledDepartureAt: 1_780_548_000_000,
              latestArrivalAt: 1_780_550_400_000,
              dispatchAt: 1_780_547_100_000,
              scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
              createdAt: 1234,
              updatedAt: 1234,
            },
          ];
        },
      },
    },
    hybridFlags: {
      driverOffersSnapshotSource: "hybrid",
    },
    logger: createTestLogger(),
  });

  const response = await invokeHandler(handler, {
    query: {},
    user: { uid: "driver_snapshot" },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(listWaitingRidesCalled, false);
  assert.deepEqual(response.body, [
    {
      id: "ride_snapshot_1",
      offerId: "offer_snapshot_1",
      pickupName: "Female Hostel",
      pickupLat: 11.855,
      pickupLng: 13.152,
      destLat: 11.86,
      destLng: 13.16,
      destinationName: "Library",
      scheduledTimeLabel: "6:20 AM",
      rideType: "shared",
      seatCount: 5,
      passengerCount: 5,
      seatCapacity: 5,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_547_100_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      driverId: "driver_snapshot",
      eventId: "snapshot:offer_snapshot_1",
      notificationIdentity: "offer_snapshot_1",
      offerIdentitySource: "hybrid_snapshot",
      createdAt: 1234,
    },
  ]);
});

test("driverOfferToAvailableRideSnapshot rejects malformed offers", () => {
  assert.equal(driverController.driverOfferToAvailableRideSnapshot(null), null);
  assert.equal(
    driverController.driverOfferToAvailableRideSnapshot({
      id: "",
      rideId: "ride_1",
    }),
    null
  );
});
