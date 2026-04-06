const test = require("node:test");
const assert = require("node:assert/strict");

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
      driverLocations: stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    }),
  };
}

function buildRideBody(overrides = {}) {
  return {
    id: "ride_001",
    pickupLat: 11.85,
    pickupLng: 13.16,
    pickupName: "Female Hostel",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    ...overrides,
  };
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

test("acceptRide yields exactly one winner when two drivers race for the same ride", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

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
