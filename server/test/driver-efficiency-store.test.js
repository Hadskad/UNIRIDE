const test = require("node:test");
const assert = require("node:assert/strict");

const { createTempSqliteStores } = require("../test-support/helpers");

function ride(id, createdAt) {
  return {
    id,
    pickupName: "Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationName: "Library",
    destLat: 11.86,
    destLng: 13.17,
    status: "waiting",
    rideType: "private",
    scheduleType: "on_demand",
    studentId: `student_${id}`,
    createdAt,
    updatedAt: createdAt,
  };
}

test("SQLite driver efficiency tracks completed and cancelled assignments by acceptance cohort", async () => {
  const ctx = createTempSqliteStores();
  try {
    await ctx.stores.rides.insertRide(ride("ride_completed", 1_000));
    await ctx.stores.rides.insertRide(ride("ride_cancelled", 2_000));

    assert.equal(
      (
        await ctx.stores.rides.acceptRide({
        rideId: "ride_completed",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348000000001",
        vehicleInfo: "ABC-123",
        updatedAt: 10_000,
        })
      )?.id,
      "ride_completed"
    );
    await ctx.stores.rides.updateRideStatus({
      rideId: "ride_completed",
      status: "completed",
      updatedAt: 20_000,
      completedAt: 20_000,
    });

    assert.equal(
      (
        await ctx.stores.rides.acceptRide({
        rideId: "ride_cancelled",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348000000001",
        vehicleInfo: "ABC-123",
        updatedAt: 30_000,
        })
      )?.id,
      "ride_cancelled"
    );
    assert.equal(
      await ctx.stores.rides.revertAcceptedToWaiting({
        rideId: "ride_cancelled",
        driverId: "driver_1",
        updatedAt: 40_000,
      }),
      true
    );

    const summary = await ctx.stores.driverEfficiency.getSummary({
      from: 5_000,
      to: 35_000,
    });
    assert.equal(summary.acceptedCount, 2);
    assert.equal(summary.completedCount, 1);
    assert.equal(summary.driverCancellationCount, 1);

    const metrics =
      await ctx.stores.driverEfficiency.getMetricsForDriverIds({
        driverIds: ["driver_1", "driver_missing"],
        from: 5_000,
        to: 35_000,
      });
    assert.deepEqual(metrics, [
      {
        driverId: "driver_1",
        acceptedCount: 2,
        completedCount: 1,
        driverCancellationCount: 1,
      },
    ]);
  } finally {
    ctx.cleanup();
  }
});

test("SQLite driver assignment tracking is idempotent across later status updates", async () => {
  const ctx = createTempSqliteStores();
  try {
    await ctx.stores.rides.insertRide(ride("ride_idempotent", 1_000));
    await ctx.stores.rides.acceptRide({
      rideId: "ride_idempotent",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: null,
      vehicleInfo: null,
      updatedAt: 10_000,
    });
    await ctx.stores.rides.updateRideStatus({
      rideId: "ride_idempotent",
      status: "picked_up",
      updatedAt: 11_000,
    });
    await ctx.stores.rides.updateRideStatus({
      rideId: "ride_idempotent",
      status: "in_progress",
      updatedAt: 12_000,
    });
    await ctx.stores.rides.updateRideStatus({
      rideId: "ride_idempotent",
      status: "completed",
      updatedAt: 13_000,
      completedAt: 13_000,
    });

    const summary = await ctx.stores.driverEfficiency.getSummary({
      from: 0,
      to: 20_000,
    });
    assert.equal(summary.acceptedCount, 1);
    assert.equal(summary.completedCount, 1);
  } finally {
    ctx.cleanup();
  }
});
