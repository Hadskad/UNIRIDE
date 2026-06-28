const test = require("node:test");
const assert = require("node:assert/strict");

const rideController = require("../rideController");
const { createTempSqliteStores, invokeHandler } = require("../test-support/helpers");

function buildScheduledRideArgs({
  rideId,
  studentId,
  studentName,
  seatCount,
  createdAt,
  updatedAt,
}) {
  return {
    rideId,
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentId,
    studentName,
    studentPhone: "+2348000000000",
    rideType: "shared",
    seatCount,
    seatCapacity: 5,
    scheduleType: "scheduled",
    scheduledDate: "2026-06-25",
    scheduledDepartureAt: 1_782_349_200_000,
    latestArrivalAt: 1_782_351_600_000,
    dispatchAt: 1_782_345_600_000,
    scheduleGroupKey: "female_hostel:library:2026-06-25:1782349200000",
    scheduledTimeLabel: "8:00 AM",
    createdAt,
    updatedAt,
    stepMeters: 500,
    maxMeters: 5000,
    stepIntervalMs: 30_000,
  };
}

async function createAcceptedSharedScheduledRide(ctx) {
  const dispatchAt = 1_782_345_600_000;
  const first = await ctx.stores.workflow.rides.createRideRequest(
    buildScheduledRideArgs({
      rideId: "shared_fare_lock_pool",
      studentId: "student_a",
      studentName: "Ada",
      seatCount: 2,
      createdAt: 1_000,
      updatedAt: 1_000,
    })
  );
  assert.equal(first?.status, "waiting_for_match");

  const second = await ctx.stores.workflow.rides.createRideRequest(
    buildScheduledRideArgs({
      rideId: "shared_fare_lock_joiner",
      studentId: "student_b",
      studentName: "Bola",
      seatCount: 3,
      createdAt: 1_100,
      updatedAt: 1_100,
    })
  );
  assert.equal(second?.rideId, "shared_fare_lock_pool");
  assert.equal(second?.status, "scheduled_confirmed");

  const dispatched = await ctx.stores.workflow.scheduledDispatch.claimDue({
    now: dispatchAt,
    limit: 10,
    stepMeters: 500,
    maxMeters: 5000,
    stepIntervalMs: 30_000,
  });
  assert.equal(dispatched?.claimedCount, 1);

  const accepted = await ctx.stores.workflow.rides.claimRideAcceptance({
    rideId: "shared_fare_lock_pool",
    driverId: "driver_locked",
    driverName: "Driver Locked",
    driverPhone: "+2348011111111",
    vehicleInfo: "ABC-123",
    updatedAt: 2_000,
  });
  assert.equal(accepted?.ok, true);

  return "shared_fare_lock_pool";
}

test("shared scheduled fare lock allocates passenger payables by reserved seats and scopes recovery reads", async () => {
  const ctx = createTempSqliteStores();

  try {
    const rideId = await createAcceptedSharedScheduledRide(ctx);
    const fareWritten = await ctx.stores.rides.setFareDetails({
      rideId,
      driverToPickupMeters: 700,
      routeBaseFareNaira: 1802,
      driverPickupSurchargeNaira: 0,
      fareNaira: 1802,
      fareMessage: null,
      fareCalculatedAt: 2_100,
    });
    assert.equal(fareWritten, true);

    const storedPassengers = await ctx.stores.ridePassengers.listByRideId(rideId);
    assert.deepEqual(
      storedPassengers.map((passenger) => ({
        studentId: passenger.studentId,
        payableAmountNaira: passenger.payableAmountNaira,
        paymentStatus: passenger.paymentStatus,
      })),
      [
        {
          studentId: "student_a",
          payableAmountNaira: 722,
          paymentStatus: "pending",
        },
        {
          studentId: "student_b",
          payableAmountNaira: 1080,
          paymentStatus: "pending",
        },
      ]
    );

    const statusHandler = rideController.getRideStatus({
      rides: ctx.stores.rides,
      ridePassengers: ctx.stores.ridePassengers,
      rideNotifications: ctx.stores.rideNotifications,
      workflow: ctx.stores.workflow,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      driverLocations: ctx.stores.driverLocations,
    });
    const currentHandler = rideController.getCurrentRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });
    const recoveryHandler = rideController.getCurrentOrLatestScheduledRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });

    const firstStatus = await invokeHandler(statusHandler, {
      params: { rideId },
      user: { uid: "student_a" },
    });
    const secondStatus = await invokeHandler(statusHandler, {
      params: { rideId },
      user: { uid: "student_b" },
    });
    const currentFirst = await invokeHandler(currentHandler, {
      user: { uid: "student_a" },
    });
    const currentSecond = await invokeHandler(currentHandler, {
      user: { uid: "student_b" },
    });
    const recovered = await invokeHandler(recoveryHandler, {
      user: { uid: "student_a" },
    });

    assert.equal(firstStatus.statusCode, 200);
    assert.equal(firstStatus.body?.seatCount, 2);
    assert.equal(firstStatus.body?.payableAmountNaira, 722);
    assert.equal(firstStatus.body?.paymentStatus, "pending");
    assert.equal(secondStatus.statusCode, 200);
    assert.equal(secondStatus.body?.seatCount, 3);
    assert.equal(secondStatus.body?.payableAmountNaira, 1080);
    assert.equal(secondStatus.body?.paymentStatus, "pending");
    assert.equal(currentFirst.statusCode, 200);
    assert.equal(currentFirst.body?.ride?.seatCount, 2);
    assert.equal(currentFirst.body?.ride?.payableAmountNaira, 722);
    assert.equal(currentFirst.body?.ride?.paymentStatus, "pending");
    assert.equal(currentSecond.statusCode, 200);
    assert.equal(currentSecond.body?.ride?.seatCount, 3);
    assert.equal(currentSecond.body?.ride?.payableAmountNaira, 1080);
    assert.equal(currentSecond.body?.ride?.paymentStatus, "pending");
    assert.equal(recovered.statusCode, 200);
    assert.equal(recovered.body?.ride?.payableAmountNaira, 722);
    assert.equal(recovered.body?.ride?.paymentStatus, "pending");
  } finally {
    ctx.cleanup();
  }
});

test("shared scheduled fare lock keeps remaining passengers' payable amounts fixed after cancellation", async () => {
  const ctx = createTempSqliteStores();

  try {
    const rideId = await createAcceptedSharedScheduledRide(ctx);
    const fareWritten = await ctx.stores.rides.setFareDetails({
      rideId,
      driverToPickupMeters: 700,
      routeBaseFareNaira: 1800,
      driverPickupSurchargeNaira: 0,
      fareNaira: 1800,
      fareMessage: null,
      fareCalculatedAt: 2_100,
    });
    assert.equal(fareWritten, true);

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId,
      studentId: "student_a",
      updatedAt: 3_000,
      cancelledAt: 3_000,
    });
    assert.equal(cancelled?.ok, true);

    const secondFareWrite = await ctx.stores.rides.setFareDetails({
      rideId,
      driverToPickupMeters: 710,
      routeBaseFareNaira: 2200,
      driverPickupSurchargeNaira: 0,
      fareNaira: 2200,
      fareMessage: null,
      fareCalculatedAt: 3_100,
    });
    assert.equal(secondFareWrite, true);

    const statusHandler = rideController.getRideStatus({
      rides: ctx.stores.rides,
      ridePassengers: ctx.stores.ridePassengers,
      rideNotifications: ctx.stores.rideNotifications,
      workflow: ctx.stores.workflow,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      driverLocations: ctx.stores.driverLocations,
    });
    const currentHandler = rideController.getCurrentRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });
    const recoveryHandler = rideController.getCurrentOrLatestScheduledRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });

    const cancelledStatus = await invokeHandler(statusHandler, {
      params: { rideId },
      user: { uid: "student_a" },
    });
    const remainingStatus = await invokeHandler(statusHandler, {
      params: { rideId },
      user: { uid: "student_b" },
    });
    const cancelledRecovery = await invokeHandler(recoveryHandler, {
      user: { uid: "student_a" },
    });
    const remainingCurrent = await invokeHandler(currentHandler, {
      user: { uid: "student_b" },
    });

    assert.equal(cancelledStatus.statusCode, 200);
    assert.equal(cancelledStatus.body?.status, "cancelled");
    assert.equal(cancelledStatus.body?.seatCount, 2);
    assert.equal(cancelledStatus.body?.payableAmountNaira, 720);
    assert.equal(cancelledStatus.body?.paymentStatus, "pending");
    assert.equal(cancelledRecovery.statusCode, 200);
    assert.equal(cancelledRecovery.body?.ride?.status, "cancelled");
    assert.equal(cancelledRecovery.body?.ride?.seatCount, 2);
    assert.equal(cancelledRecovery.body?.ride?.payableAmountNaira, 720);
    assert.equal(cancelledRecovery.body?.ride?.paymentStatus, "pending");
    assert.equal(remainingStatus.statusCode, 200);
    assert.equal(remainingStatus.body?.status, "accepted");
    assert.equal(remainingStatus.body?.payableAmountNaira, 1080);
    assert.equal(remainingStatus.body?.paymentStatus, "pending");
    assert.equal(remainingCurrent.statusCode, 200);
    assert.equal(remainingCurrent.body?.ride?.seatCount, 3);
    assert.equal(remainingCurrent.body?.ride?.payableAmountNaira, 1080);
    assert.equal(remainingCurrent.body?.ride?.paymentStatus, "pending");
  } finally {
    ctx.cleanup();
  }
});
