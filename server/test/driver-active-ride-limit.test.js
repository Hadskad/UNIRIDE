const test = require("node:test");
const assert = require("node:assert/strict");

const rideController = require("../rideController");
const {
  ACCEPT_RIDE_RESULT_CODES,
  buildAcceptRideResult,
} = require("../services/rideWriteContracts");
const { createTempSqliteStores, invokeHandler } = require("../test-support/helpers");

function buildRide(overrides = {}) {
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

test("buildAcceptRideResult preserves the driver active ride limit contract shape", () => {
  const result = buildAcceptRideResult({
    code: ACCEPT_RIDE_RESULT_CODES.DRIVER_ACTIVE_RIDE_LIMIT_REACHED,
    activeRideCount: 3,
    maxActiveRideCount: 3,
  });

  assert.equal(result.outcome, "business_reject");
  assert.equal(result.httpStatus, 409);
  assert.equal(result.payload?.code, "DRIVER_ACTIVE_RIDE_LIMIT_REACHED");
  assert.equal(result.payload?.activeRideCount, 3);
  assert.equal(result.payload?.maxActiveRideCount, 3);
});

test("claimRideAcceptance rejects a fourth active ride for the same driver", async () => {
  const ctx = createTempSqliteStores();
  const driverId = "driver_limit";
  const now = Date.now();

  try {
    await ctx.stores.rides.insertRide(
      buildRide({
        id: "ride_limit_waiting",
        status: "waiting",
        createdAt: now - 1_000,
        updatedAt: now - 1_000,
      })
    );

    const activeStatuses = ["accepted", "picked_up", "in_progress"];
    for (const [index, status] of activeStatuses.entries()) {
      await ctx.stores.rides.insertRide(
        buildRide({
          id: `ride_limit_active_${index + 1}`,
          status,
          driverId,
          driverName: "Driver Limit",
          driverPhone: "+2348011111111",
          createdAt: now - 5_000 - index,
          updatedAt: now - 5_000 - index,
        })
      );
    }

    const result = await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_limit_waiting",
      driverId,
      driverName: "Driver Limit",
      driverPhone: "+2348011111111",
      vehicleInfo: "Keke 1",
      updatedAt: now,
    });

    assert.deepEqual(result, {
      ok: false,
      reason: "driver_active_ride_limit_reached",
      rideId: "ride_limit_waiting",
      driverId,
      activeRideCount: 3,
      maxActiveRideCount: 3,
    });

    const waitingRide = await ctx.stores.rides.getRideById("ride_limit_waiting");
    assert.equal(waitingRide?.status, "waiting");
    assert.equal(waitingRide?.driverId ?? null, null);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide returns the driver active ride limit contract without mutating the waiting ride", async () => {
  const ctx = createTempSqliteStores();
  const driverId = "driver_limit";
  const now = Date.now();

  try {
    await ctx.stores.rides.insertRide(
      buildRide({
        id: "ride_limit_waiting_handler",
        status: "waiting",
        createdAt: now - 1_000,
        updatedAt: now - 1_000,
      })
    );

    for (const [index, status] of ["accepted", "picked_up", "in_progress"].entries()) {
      await ctx.stores.rides.insertRide(
        buildRide({
          id: `ride_limit_handler_active_${index + 1}`,
          status,
          driverId,
          driverName: "Driver Limit",
          driverPhone: "+2348011111111",
          createdAt: now - 5_000 - index,
          updatedAt: now - 5_000 - index,
        })
      );
    }

    const handler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: { info() {}, error() {} },
      notificationService: {},
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: {
        rideId: "ride_limit_waiting_handler",
        driverId,
        driverName: "Driver Limit",
        driverPhone: "+2348011111111",
        vehicleInfo: "Keke 1",
      },
      user: { uid: driverId },
    });

    assert.equal(response.statusCode, 409);
    assert.equal(response.body?.code, "DRIVER_ACTIVE_RIDE_LIMIT_REACHED");
    assert.equal(response.body?.activeRideCount, 3);
    assert.equal(response.body?.maxActiveRideCount, 3);

    const waitingRide = await ctx.stores.rides.getRideById("ride_limit_waiting_handler");
    assert.equal(waitingRide?.status, "waiting");
    assert.equal(waitingRide?.driverId ?? null, null);
  } finally {
    ctx.cleanup();
  }
});
