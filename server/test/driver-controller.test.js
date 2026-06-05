const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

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

function countOutboxEvents(dbPath, eventType, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM outbox_events WHERE eventType = ? AND aggregateId = ?"
        )
        .get(eventType, aggregateId)?.c ?? 0
    );
  } finally {
    db.close();
  }
}

function listOutboxEvents(dbPath, eventType, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        "SELECT eventType, aggregateId, payloadJson, dedupeKey FROM outbox_events WHERE eventType = ? AND aggregateId = ? ORDER BY createdAt ASC"
      )
      .all(eventType, aggregateId)
      .map((row) => ({
        ...row,
        payloadJson: JSON.parse(row.payloadJson ?? "{}"),
      }));
  } finally {
    db.close();
  }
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

test("postDriverLocation in worker-primary mode suppresses legacy catch-up and enqueues availability refresh", async () => {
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
    assert.equal(
      countOutboxEvents(ctx.dbPath, "driver.availability.refreshed", "driver_option2"),
      1
    );
  } finally {
    ctx.cleanup();
  }
});

test("postDriverLocation throttles ordinary availability refresh events but preserves periodic catch-up and movement", async () => {
  const ctx = createTempSqliteStores();
  const originalDateNow = Date.now;
  let currentNow = 1_000_000;

  try {
    Date.now = () => currentNow;
    const handler = driverController.postDriverLocation({
      driverLocations: ctx.stores.driverLocations,
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      rideNotifications: ctx.stores.rideNotifications,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const post = async ({ lat, lng, offsetMs = 0 }) => {
      currentNow += offsetMs;
      return invokeHandler(handler, {
        body: {
          driverId: "driver_throttle",
          lat,
          lng,
          sampledAtMs: currentNow,
          available: true,
        },
        user: { uid: "driver_throttle" },
      });
    };

    const first = await post({ lat: 11.85, lng: 13.16 });
    assert.equal(first.statusCode, 200);

    const ordinary = await post({ lat: 11.85001, lng: 13.16001, offsetMs: 10_000 });
    assert.equal(ordinary.statusCode, 200);

    const periodic = await post({ lat: 11.85002, lng: 13.16002, offsetMs: 21_000 });
    assert.equal(periodic.statusCode, 200);

    const movement = await post({ lat: 11.852, lng: 13.162, offsetMs: 1_000 });
    assert.equal(movement.statusCode, 200);

    const events = listOutboxEvents(
      ctx.dbPath,
      "driver.availability.refreshed",
      "driver_throttle"
    );
    assert.equal(events.length, 3);
    assert.deepEqual(
      events.map((event) => event.payloadJson.refreshReason),
      ["first_valid_location", "periodic_catchup", "significant_movement"]
    );
    assert.ok(events.every((event) => event.dedupeKey.includes("driver_throttle")));
  } finally {
    Date.now = originalDateNow;
    ctx.cleanup();
  }
});

test("postDriverLocation enqueues availability refresh when a driver goes online", async () => {
  const ctx = createTempSqliteStores();
  const originalDateNow = Date.now;
  let currentNow = 2_000_000;

  try {
    Date.now = () => currentNow;
    const handler = driverController.postDriverLocation({
      driverLocations: ctx.stores.driverLocations,
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      rideNotifications: ctx.stores.rideNotifications,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const offline = await invokeHandler(handler, {
      body: {
        driverId: "driver_online_transition",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs: currentNow,
        available: false,
      },
      user: { uid: "driver_online_transition" },
    });
    assert.equal(offline.statusCode, 200);
    assert.equal(
      countOutboxEvents(
        ctx.dbPath,
        "driver.availability.refreshed",
        "driver_online_transition"
      ),
      0
    );

    currentNow += 5_000;
    const online = await invokeHandler(handler, {
      body: {
        driverId: "driver_online_transition",
        lat: 11.85,
        lng: 13.16,
        sampledAtMs: currentNow,
        available: true,
      },
      user: { uid: "driver_online_transition" },
    });
    assert.equal(online.statusCode, 200);

    const [event] = listOutboxEvents(
      ctx.dbPath,
      "driver.availability.refreshed",
      "driver_online_transition"
    );
    assert.equal(event?.payloadJson?.refreshReason, "went_online");
  } finally {
    Date.now = originalDateNow;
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
