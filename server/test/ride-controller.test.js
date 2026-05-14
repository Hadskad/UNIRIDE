const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const rideController = require("../rideController");
const {
  createTempSqliteStores,
  createTestLogger,
  createTestNotificationService,
  invokeHandler,
} = require("../test-support/helpers");

function createRideHandlers(stores) {
  const logger = createTestLogger();
  const notificationService = createTestNotificationService();

  return {
    createRideRequest: rideController.createRideRequest({
      rides: stores.rides,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      fcmTokens: stores.fcmTokens,
    }),
    acceptRide: rideController.acceptRide({
      rides: stores.rides,
      routeFares: stores.routeFares,
      driverLocations: stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    }),
    getRideStatus: rideController.getRideStatus({
      rides: stores.rides,
      driverLocations: stores.driverLocations,
    }),
  };
}

function buildRideBody(overrides = {}) {
  return {
    id: "ride_001",
    pickupId: "female_hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    pickupName: "Female Hostel",
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    ...overrides,
  };
}

function listOutboxEventTypes(dbPath, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        "SELECT eventType FROM outbox_events WHERE aggregateId = ? ORDER BY createdAt ASC, id ASC"
      )
      .all(aggregateId)
      .map((row) => row.eventType);
  } finally {
    db.close();
  }
}

test("createRideRequest is idempotent for the same student and ride id", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

    const first = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody(),
      user: { uid: "student_1" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.id, "ride_001");

    const second = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody(),
      user: { uid: "student_1" },
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.body?.rideId, "ride_001");

    const activeRide = await ctx.stores.rides.getLatestActiveRideByStudent("student_1", [
      "waiting",
      "accepted",
      "picked_up",
      "in_progress",
    ]);
    assert.ok(activeRide);
    assert.equal(activeRide.id, "ride_001");
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest rejects a second active ride for the same student", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

    const first = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_primary" }),
      user: { uid: "student_1" },
    });
    assert.equal(first.statusCode, 201);

    const second = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({
        id: "ride_secondary",
        pickupName: "Main Gate",
        destinationName: "Senate Building",
      }),
      user: { uid: "student_1" },
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.body?.code, "ACTIVE_RIDE_EXISTS");
    assert.equal(second.body?.ride?.rideId, "ride_primary");
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest does not wait for initial driver notifications", async () => {
  const ctx = createTempSqliteStores();
  let notifyStarted = false;
  let notifyFinished = false;
  let releaseNotification;
  const notificationReleased = new Promise((resolve) => {
    releaseNotification = resolve;
  });

  try {
    const logger = createTestLogger();
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger,
      notificationService: {
        async notifyNearbyRidersNewRequest() {
          notifyStarted = true;
          await notificationReleased;
          notifyFinished = true;
          return { notifiedCount: 0, eligibleCount: 0 };
        },
      },
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: false,
        legacySideEffectsEnabled: true,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_fire_forget" }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(response.body?.id, "ride_fire_forget");
    assert.equal(notifyStarted, false);
    assert.equal(notifyFinished, false);

    releaseNotification();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(notifyStarted, true);
    assert.equal(notifyFinished, true);
  } finally {
    releaseNotification?.();
    ctx.cleanup();
  }
});

test("acceptRide yields exactly one winner when two drivers race for the same ride", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_race" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const [first, second] = await Promise.all([
      invokeHandler(handlers.acceptRide, {
        body: {
          rideId: "ride_race",
          driverId: "driver_a",
          driverName: "Driver A",
          driverPhone: "+2348011111111",
          vehicleInfo: "ABC-123",
          driverLat: 11.851,
          driverLng: 13.161,
        },
        user: { uid: "driver_a" },
      }),
      invokeHandler(handlers.acceptRide, {
        body: {
          rideId: "ride_race",
          driverId: "driver_b",
          driverName: "Driver B",
          driverPhone: "+2348022222222",
          vehicleInfo: "XYZ-987",
          driverLat: 11.852,
          driverLng: 13.162,
        },
        user: { uid: "driver_b" },
      }),
    ]);

    const winners = [first, second].filter((result) => result.statusCode === 200);
    const losers = [first, second].filter((result) => result.statusCode === 409);

    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].body?.error, "Ride already accepted or no longer available.");

    const stored = await ctx.stores.rides.getRideById("ride_race");
    assert.ok(stored);
    assert.equal(stored.status, "accepted");
    assert.ok(stored.driverId === "driver_a" || stored.driverId === "driver_b");
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide calculates fare from stored route fare plus driver pickup surcharge", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_priced" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_priced",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.851,
        driverLng: 13.161,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.routeBaseFareNaira, 1800);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
    assert.equal(accepted.body?.fareMessage, null);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide falls back to manual pricing when route fare is missing", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_manual_price" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_manual_price",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.90,
        driverLng: 13.20,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.fareNaira, null);
    assert.equal(accepted.body?.fareMessage, "Please call driver for pricing");
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide prefers fresher client coordinates over older stored driver location", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: now,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.90,
      lng: 13.20,
      sampledAt: now - 15000,
      updatedAt: now - 14000,
      available: true,
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_fresh_client" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_fresh_client",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.851,
        driverLng: 13.161,
        driverSampledAtMs: now,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide keeps newer stored coordinates when client coordinates are older", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: now,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.851,
      lng: 13.161,
      sampledAt: now,
      updatedAt: now,
      available: true,
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_fresh_server" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_fresh_server",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.90,
        driverLng: 13.20,
        driverSampledAtMs: now - 20000,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
  } finally {
    ctx.cleanup();
  }
});

test("getRideStatus hides fare while waiting and reveals manual pricing after acceptance", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_visibility" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const waiting = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_visibility" },
      user: { uid: "student_1" },
    });
    assert.equal(waiting.statusCode, 200);
    assert.equal(waiting.body?.fareNaira, null);
    assert.equal(waiting.body?.fareMessage, null);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_visibility",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
      },
      user: { uid: "driver_1" },
    });
    assert.equal(accepted.statusCode, 200);

    const afterAcceptance = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_visibility" },
      user: { uid: "student_1" },
    });
    assert.equal(afterAcceptance.statusCode, 200);
    assert.equal(afterAcceptance.body?.fareNaira, null);
    assert.equal(afterAcceptance.body?.fareMessage, "Please call driver for pricing");
  } finally {
    ctx.cleanup();
  }
});

test("getRideStatus includes the assigned driver's latest location after acceptance", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_driver_location_snapshot" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.851,
      lng: 13.161,
      sampledAt: now - 5000,
      updatedAt: now - 4000,
      available: true,
    });

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_driver_location_snapshot",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
      },
      user: { uid: "driver_1" },
    });
    assert.equal(accepted.statusCode, 200);

    const afterAcceptance = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_driver_location_snapshot" },
      user: { uid: "student_1" },
    });
    assert.equal(afterAcceptance.statusCode, 200);
    assert.equal(afterAcceptance.body?.driverLocation?.driverId, "driver_1");
    assert.equal(afterAcceptance.body?.driverLocation?.lat, 11.851);
    assert.equal(afterAcceptance.body?.driverLocation?.lng, 13.161);
    assert.equal(afterAcceptance.body?.driverLocation?.sampledAt, now - 5000);
    assert.equal(afterAcceptance.body?.driverLocation?.updatedAt, now - 4000);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest in worker-primary mode suppresses legacy fanout and enqueues ride.requested", async () => {
  const ctx = createTempSqliteStores();
  let legacyNotificationCalls = 0;

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: {
        async notifyNearbyRidersNewRequest() {
          legacyNotificationCalls += 1;
        },
      },
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_worker_primary_create" }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(legacyNotificationCalls, 0);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "ride_worker_primary_create"), [
      "ride.requested",
    ]);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide in worker-primary mode suppresses legacy student push and enqueues ride.accepted", async () => {
  const ctx = createTempSqliteStores();
  let acceptedNotificationCalls = 0;

  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: createTestLogger(),
      notificationService: {
        async notifyStudentRideAccepted() {
          acceptedNotificationCalls += 1;
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const created = await invokeHandler(createHandler, {
      body: buildRideBody({ id: "ride_worker_primary_accept" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "ride_worker_primary_accept",
        driverId: "driver_option2",
        driverName: "Driver Option2",
        driverPhone: "+2348011111111",
      },
      user: { uid: "driver_option2" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(acceptedNotificationCalls, 0);
    assert.ok(
      listOutboxEventTypes(ctx.dbPath, "ride_worker_primary_accept").includes("ride.accepted")
    );
  } finally {
    ctx.cleanup();
  }
});
