const test = require("node:test");
const assert = require("node:assert/strict");

const rideController = require("../rideController");
const { createTempSqliteStores, invokeHandler } = require("../test-support/helpers");

test("scheduled recovery endpoint returns the student's latest terminal shared scheduled ride", async () => {
  const ctx = createTempSqliteStores();

  try {
    const created = await ctx.stores.workflow.rides.createRideRequest({
      rideId: "scheduled_terminal_shared",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      studentId: "student_terminal",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      rideType: "shared",
      seatCount: 2,
      seatCapacity: 5,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_547_100_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: 1_000,
      updatedAt: 1_000,
      stepMeters: 500,
      maxMeters: 5000,
      stepIntervalMs: 30_000,
    });
    assert.equal(created?.status, "waiting_for_match");

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: "scheduled_terminal_shared",
      studentId: "student_terminal",
      updatedAt: 2_000,
      cancelledAt: 2_000,
    });
    assert.equal(cancelled?.ok, true);

    const currentHandler = rideController.getCurrentRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });
    const recoveryHandler = rideController.getCurrentOrLatestScheduledRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });

    const currentRes = await invokeHandler(currentHandler, {
      user: { uid: "student_terminal" },
    });
    const recoveryRes = await invokeHandler(recoveryHandler, {
      user: { uid: "student_terminal" },
    });

    assert.equal(currentRes.statusCode, 200);
    assert.equal(currentRes.body?.ride, null);
    assert.equal(recoveryRes.statusCode, 200);
    assert.equal(recoveryRes.body?.ride?.id, "scheduled_terminal_shared");
    assert.equal(recoveryRes.body?.ride?.status, "cancelled");
    assert.equal(recoveryRes.body?.ride?.scheduleType, "scheduled");
  } finally {
    ctx.cleanup();
  }
});

test("scheduled recovery endpoint preserves canCancel for driver_assignment_failed rides", async () => {
  const ctx = createTempSqliteStores();

  try {
    const scheduledDepartureAt = 1_780_548_000_000;
    const dispatchAt = scheduledDepartureAt - 60 * 60 * 1000;
    const failureAt = scheduledDepartureAt - 30 * 60 * 1000;
    const created = await ctx.stores.workflow.rides.createRideRequest({
      rideId: "scheduled_driver_failure_recovery",
      pickupId: "gate_5",
      pickupName: "Gate 5",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "arid_zone",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Arid Zone",
      studentId: "student_failure",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      rideType: "shared",
      seatCount: 6,
      seatCapacity: 6,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt,
      scheduleGroupKey: "gate_5:arid_zone:2026-06-04:1780548000000",
      scheduledTimeLabel: "6:00 AM",
      createdAt: 1_000,
      updatedAt: 1_000,
      stepMeters: 500,
      maxMeters: 5000,
      stepIntervalMs: 30_000,
    });
    assert.equal(created?.status, "scheduled_confirmed");

    await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: dispatchAt,
      limit: 10,
      stepMeters: 500,
      maxMeters: 5000,
      stepIntervalMs: 30_000,
    });
    await ctx.stores.workflow.scheduledRideLifecycle.advanceDue({
      now: failureAt,
      limit: 10,
      scheduledBatchCapacity: 50,
      scheduledDispatchLeadMinutes: 60,
    });

    const recoveryHandler = rideController.getCurrentOrLatestScheduledRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });

    const recoveryRes = await invokeHandler(recoveryHandler, {
      user: { uid: "student_failure" },
    });

    assert.equal(recoveryRes.statusCode, 200);
    assert.equal(
      recoveryRes.body?.ride?.studentStatusDetail,
      "driver_assignment_failed"
    );
    assert.equal(recoveryRes.body?.ride?.status, "waiting");
    assert.equal(recoveryRes.body?.ride?.canCancel, true);
  } finally {
    ctx.cleanup();
  }
});
