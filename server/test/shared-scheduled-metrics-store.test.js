const assert = require("node:assert/strict");
const test = require("node:test");

const { createTempSqliteStores } = require("../test-support/helpers");

function scheduledRequest({
  rideId,
  studentId,
  pickupId,
  destinationId,
  createdAt,
  scheduledDepartureAt,
  seatCapacity,
  batchCapacity,
}) {
  return {
    rideId,
    pickupId,
    pickupName: pickupId,
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId,
    destLat: 11.86,
    destLng: 13.17,
    destinationName: destinationId,
    studentId,
    studentName: studentId,
    studentPhone: null,
    scheduledTimeLabel: "10:00 AM",
    rideType: "shared",
    seatCount: 1,
    seatCapacity,
    scheduleType: "scheduled",
    scheduledDate: "2099-01-01",
    scheduledDepartureAt,
    latestArrivalAt: scheduledDepartureAt + 40 * 60 * 1000,
    dispatchAt: scheduledDepartureAt - 60 * 60 * 1000,
    scheduleGroupKey: `${pickupId}:${destinationId}:${scheduledDepartureAt}`,
    scheduledBatchCapacity: batchCapacity,
    scheduledDispatchLeadMinutes: 60,
    scheduledBookingCutoffBufferMinutes: 5,
    scheduledLatestArrivalWindowMinutes: 40,
    createdAt,
    updatedAt: createdAt,
    stepMeters: 1000,
    maxMeters: 5000,
    stepIntervalMs: 10_000,
  };
}

test("SQLite metrics count admitted and every final Batch Full response", async () => {
  const ctx = createTempSqliteStores();
  const slotMs = 20 * 60 * 1000;
  const departureAt = Math.ceil((Date.now() + 2 * 60 * 60 * 1000) / slotMs) * slotMs;
  const attemptedAt = departureAt - 2 * 60 * 60 * 1000;
  try {
    const admitted = await ctx.stores.workflow.rides.createRideRequest(
      scheduledRequest({
        rideId: "request_admitted",
        studentId: "student_admitted",
        pickupId: "gate",
        destinationId: "library",
        createdAt: attemptedAt,
        scheduledDepartureAt: departureAt,
        seatCapacity: 1,
        batchCapacity: 1,
      })
    );
    assert.equal(admitted.ok, true);
    assert.equal(admitted.status, "scheduled_confirmed");

    const fullRequest = scheduledRequest({
      rideId: "request_full",
      studentId: "student_full",
      pickupId: "hostel",
      destinationId: "engineering",
      createdAt: attemptedAt + 1,
      scheduledDepartureAt: departureAt,
      seatCapacity: 1,
      batchCapacity: 1,
    });
    assert.equal(
      (await ctx.stores.workflow.rides.createRideRequest(fullRequest)).reason,
      "scheduled_batch_full"
    );
    assert.equal(
      (
        await ctx.stores.workflow.rides.createRideRequest({
          ...fullRequest,
          createdAt: attemptedAt + 2,
          updatedAt: attemptedAt + 2,
        })
      ).reason,
      "scheduled_batch_full"
    );

    const summary = await ctx.stores.sharedScheduledMetrics.getSummary({
      from: attemptedAt - 1,
      to: attemptedAt + 100,
      asOf: attemptedAt + 100,
    });
    assert.deepEqual(
      {
        totalRideRequests: summary.totalRideRequests,
        servedCount: summary.servedCount,
        groupedCount: summary.groupedCount,
        groupingFailureCount: summary.groupingFailureCount,
        batchFullErrorCount: summary.batchFullErrorCount,
        notGroupedCount: summary.notGroupedCount,
      },
      {
        totalRideRequests: 3,
        servedCount: 0,
        groupedCount: 1,
        groupingFailureCount: 0,
        batchFullErrorCount: 2,
        notGroupedCount: 2,
      }
    );

    const dashboard = await ctx.stores.sharedScheduledMetrics.getDashboard({
      from: attemptedAt - 1,
      to: attemptedAt + 100,
      asOf: attemptedAt + 100,
      routeOffset: 0,
      routeLimit: 50,
    });
    assert.equal(dashboard.routeTotalRows, 2);
    assert.equal(dashboard.unattributedRequestCount, 0);
    assert.deepEqual(
      dashboard.demandByRoute.map((row) => ({
        pickupName: row.pickupName,
        destinationName: row.destinationName,
        requested: row.requested,
        grouped: row.grouped,
        notGrouped: row.notGrouped,
      })),
      [
        {
          pickupName: "gate",
          destinationName: "library",
          requested: 1,
          grouped: 1,
          notGrouped: 0,
        },
        {
          pickupName: "hostel",
          destinationName: "engineering",
          requested: 2,
          grouped: 0,
          notGrouped: 2,
        },
      ]
    );
    assert.deepEqual(
      dashboard.demandByTime.map((row) => ({
        requested: row.requested,
        served: row.served,
        batchFull: row.batchFull,
      })),
      [{ requested: 3, served: 0, batchFull: 2 }]
    );

    const routeState = async () => {
      const snapshot = await ctx.stores.sharedScheduledMetrics.getDashboard({
        from: attemptedAt - 1,
        to: attemptedAt + 100,
        asOf: attemptedAt + 100,
        routeOffset: 0,
        routeLimit: 50,
      });
      return snapshot.demandByRoute.find((row) => row.pickupId === "gate");
    };

    await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: departureAt - 60 * 60 * 1000,
      limit: 10,
      stepMeters: 1000,
      maxMeters: 5000,
      stepIntervalMs: 10_000,
    });
    assert.deepEqual(
      {
        assigningDriver: (await routeState()).assigningDriver,
        driverAssigned: (await routeState()).driverAssigned,
      },
      { assigningDriver: 1, driverAssigned: 0 }
    );

    await ctx.stores.rides.acceptRide({
      rideId: admitted.rideId,
      driverId: "driver_metrics",
      driverName: "Metrics Driver",
      driverPhone: "+2348000000099",
      vehicleInfo: "MET-001",
      updatedAt: attemptedAt + 10,
    });
    assert.deepEqual(
      {
        assigningDriver: (await routeState()).assigningDriver,
        driverAssigned: (await routeState()).driverAssigned,
      },
      { assigningDriver: 0, driverAssigned: 1 }
    );

    await ctx.stores.rides.revertAcceptedToWaiting({
      rideId: admitted.rideId,
      driverId: "driver_metrics",
      updatedAt: attemptedAt + 20,
    });
    assert.deepEqual(
      {
        assigningDriver: (await routeState()).assigningDriver,
        driverAssigned: (await routeState()).driverAssigned,
      },
      { assigningDriver: 1, driverAssigned: 0 }
    );

    await ctx.stores.rides.acceptRide({
      rideId: admitted.rideId,
      driverId: "driver_metrics",
      driverName: "Metrics Driver",
      driverPhone: "+2348000000099",
      vehicleInfo: "MET-001",
      updatedAt: attemptedAt + 30,
    });
    await ctx.stores.rides.updateRideStatus({
      rideId: admitted.rideId,
      status: "completed",
      updatedAt: attemptedAt + 40,
      completedAt: attemptedAt + 40,
    });
    assert.deepEqual(
      {
        assigningDriver: (await routeState()).assigningDriver,
        driverAssigned: (await routeState()).driverAssigned,
      },
      { assigningDriver: 0, driverAssigned: 0 }
    );
  } finally {
    ctx.cleanup();
  }
});

test("SQLite metrics classify expired ungrouped requests but exclude pre-group cancellation", async () => {
  const ctx = createTempSqliteStores();
  const attemptedAt = Date.now() + 1000;
  const departureAt = attemptedAt + 2 * 60 * 60 * 1000;
  try {
    const admitted = await ctx.stores.workflow.rides.createRideRequest(
      scheduledRequest({
        rideId: "request_pending",
        studentId: "student_pending",
        pickupId: "gate",
        destinationId: "library",
        createdAt: attemptedAt,
        scheduledDepartureAt: departureAt,
        seatCapacity: 2,
        batchCapacity: 2,
      })
    );
    assert.equal(admitted.ok, true);
    assert.equal(admitted.status, "waiting_for_match");

    const expired = await ctx.stores.sharedScheduledMetrics.getSummary({
      from: attemptedAt - 1,
      to: attemptedAt + 100,
      asOf: departureAt + 1,
    });
    assert.equal(expired.groupingFailureCount, 1);

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: admitted.rideId,
      studentId: "student_pending",
      updatedAt: attemptedAt + 100,
      cancelledAt: attemptedAt + 100,
    });
    assert.equal(cancelled.ok, true);

    const afterCancellation =
      await ctx.stores.sharedScheduledMetrics.getSummary({
        from: attemptedAt - 1,
        to: attemptedAt + 200,
        asOf: departureAt + 1,
      });
    assert.equal(afterCancellation.totalRideRequests, 1);
    assert.equal(afterCancellation.groupedCount, 0);
    assert.equal(afterCancellation.groupingFailureCount, 0);
    assert.equal(afterCancellation.notGroupedCount, 1);
  } finally {
    ctx.cleanup();
  }
});
test("SQLite metrics do not regroup a passenger cancelled before pool confirmation", async () => {
  const ctx = createTempSqliteStores();
  const attemptedAt = Date.now() + 1000;
  const departureAt = attemptedAt + 2 * 60 * 60 * 1000;
  const request = (rideId, studentId, createdAt) =>
    scheduledRequest({
      rideId,
      studentId,
      pickupId: "gate",
      destinationId: "library",
      createdAt,
      scheduledDepartureAt: departureAt,
      seatCapacity: 3,
      batchCapacity: 3,
    });

  try {
    const first = await ctx.stores.workflow.rides.createRideRequest(
      request("request_first", "student_first", attemptedAt)
    );
    const second = await ctx.stores.workflow.rides.createRideRequest(
      request("request_second", "student_second", attemptedAt + 1)
    );
    assert.equal(first.status, "waiting_for_match");
    assert.equal(second.status, "waiting_for_match");
    assert.equal(second.rideId, first.rideId);

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: first.rideId,
      studentId: "student_first",
      updatedAt: attemptedAt + 2,
      cancelledAt: attemptedAt + 2,
    });
    assert.equal(cancelled.ok, true);

    const third = await ctx.stores.workflow.rides.createRideRequest(
      request("request_third", "student_third", attemptedAt + 3)
    );
    const fourth = await ctx.stores.workflow.rides.createRideRequest(
      request("request_fourth", "student_fourth", attemptedAt + 4)
    );
    assert.equal(third.status, "waiting_for_match");
    assert.equal(fourth.status, "scheduled_confirmed");
    assert.equal(fourth.rideId, first.rideId);

    const summary = await ctx.stores.sharedScheduledMetrics.getSummary({
      from: attemptedAt - 1,
      to: attemptedAt + 100,
      asOf: departureAt + 1,
    });
    assert.deepEqual(
      {
        totalRideRequests: summary.totalRideRequests,
        groupedCount: summary.groupedCount,
        groupingFailureCount: summary.groupingFailureCount,
        notGroupedCount: summary.notGroupedCount,
      },
      {
        totalRideRequests: 4,
        groupedCount: 3,
        groupingFailureCount: 0,
        notGroupedCount: 1,
      }
    );
  } finally {
    ctx.cleanup();
  }
});
