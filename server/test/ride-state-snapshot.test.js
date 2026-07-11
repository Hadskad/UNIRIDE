const test = require("node:test");
const assert = require("node:assert/strict");

const { buildRideStateSnapshot } = require("../services/rideStateSnapshot");

function buildRide(overrides = {}) {
  return {
    id: "ride_1",
    pickupName: "Park",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    status: "accepted",
    studentId: "student_1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    driverId: "driver_1",
    driverName: "Driver One",
    driverPhone: "+2348011111111",
    vehicleInfo: "ABC-123",
    createdAt: 1000,
    updatedAt: 2000,
    stateVersion: 3,
    ...overrides,
  };
}

const driverLocation = {
  driverId: "driver_1",
  lat: 11.851,
  lng: 13.161,
  sampledAt: 3000,
  updatedAt: 3500,
};

test("buildRideStateSnapshot exposes assigned driver location for active assigned statuses only", () => {
  for (const status of ["accepted", "picked_up", "in_progress"]) {
    const snapshot = buildRideStateSnapshot(buildRide({ status }), {
      driverLocation,
    });
    assert.equal(snapshot.driverLocation?.driverId, "driver_1");
    assert.equal(snapshot.driverLocation?.lat, 11.851);
  }

  for (const status of ["waiting", "completed", "cancelled", "arriving"]) {
    const snapshot = buildRideStateSnapshot(buildRide({ status }), {
      driverLocation,
    });
    assert.equal(snapshot.driverLocation, null);
  }
});

test("buildRideStateSnapshot does not expose a non-assigned driver location", () => {
  const snapshot = buildRideStateSnapshot(buildRide(), {
    driverLocation: {
      ...driverLocation,
      driverId: "other_driver",
    },
  });

  assert.equal(snapshot.driverLocation, null);
});

test("buildRideStateSnapshot includes shared scheduled contract fields", () => {
  const snapshot = buildRideStateSnapshot(
    buildRide({
      status: "scheduled_confirmed",
      rideType: "shared",
      scheduledTimeLabel: "6:20 AM",
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_547_100_000,
      scheduleGroupKey: "park:library:2026-06-04:1780548000000",
    })
  );

  assert.equal(snapshot.matchingStatus, "scheduled_confirmed");
  assert.equal(snapshot.studentStatusDetail, "driver_assignment_pending");
  assert.equal(snapshot.scheduleType, "scheduled");
  assert.equal(snapshot.scheduledDate, "2026-06-04");
  assert.equal(snapshot.scheduledDepartureAt, 1_780_548_000_000);
  assert.equal(snapshot.latestArrivalAt, 1_780_550_400_000);
  assert.equal(snapshot.dispatchAt, 1_780_547_100_000);
  assert.equal(
    snapshot.scheduleGroupKey,
    "park:library:2026-06-04:1780548000000"
  );
});

test("buildRideStateSnapshot keeps matchingStatus visible for scheduled waiting rides", () => {
  const snapshot = buildRideStateSnapshot(
    buildRide({
      status: "waiting",
      rideType: "shared",
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      dispatchAt: 1_780_547_100_000,
    })
  );

  assert.equal(snapshot.matchingStatus, "waiting");
  assert.equal(snapshot.studentStatusDetail, "assigning_driver");
  assert.equal(snapshot.studentName, null);
  assert.equal(snapshot.studentPhone, null);
});

test("buildRideStateSnapshot derives scheduled student detail fields for assigned and terminal states", () => {
  const assigned = buildRideStateSnapshot(
    buildRide({
      status: "accepted",
      rideType: "shared",
      scheduleType: "scheduled",
      canChangeTime: false,
      canRequestPrivateRide: true,
      paymentStatus: "pending",
      payableAmountNaira: 2400,
      graceWindowEndsAt: 1_780_547_700_000,
      suggestedAlternatives: [
        {
          scheduledDate: "2026-06-04",
          scheduledTimeLabel: "6:40 AM",
          scheduledDepartureAt: 1_780_549_200_000,
          availableSeats: 2,
        },
      ],
    })
  );
  const completed = buildRideStateSnapshot(
    buildRide({
      status: "completed",
      rideType: "shared",
      scheduleType: "scheduled",
    })
  );
  const missed = buildRideStateSnapshot(
    buildRide({
      status: "missed",
      rideType: "shared",
      scheduleType: "scheduled",
    })
  );
  const graceWindow = buildRideStateSnapshot(
    buildRide({
      status: "accepted",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "grace_window",
    })
  );

  assert.equal(assigned.studentStatusDetail, "driver_assigned");
  assert.equal(assigned.canCancel, true);
  assert.equal(assigned.canChangeTime, false);
  assert.equal(assigned.canRequestPrivateRide, false);
  assert.equal(assigned.paymentStatus, "pending");
  assert.equal(assigned.payableAmountNaira, 2400);
  assert.equal(assigned.graceWindowEndsAt, 1_780_547_700_000);
  assert.equal(assigned.suggestedAlternatives?.length, 1);
  assert.equal(graceWindow.studentStatusDetail, "grace_window");
  assert.equal(graceWindow.canCancel, false);
  assert.equal(completed.studentStatusDetail, "ride_completed");
  assert.equal(completed.canCancel, false);
  assert.equal(missed.studentStatusDetail, "missed_ride");
  assert.equal(missed.canCancel, false);
});

test("buildRideStateSnapshot prefers passenger-scoped fields for shared scheduled student views", () => {
  const snapshot = buildRideStateSnapshot(
    buildRide({
      status: "accepted",
      rideType: "shared",
      scheduleType: "scheduled",
      seatCount: 5,
      passengerCount: 2,
      paymentStatus: "group_pending",
      payableAmountNaira: 1802,
      graceWindowEndsAt: 1_780_547_700_000,
      passengerId: "passenger_1",
      passengerStatus: "active",
      passengerSeatCount: 2,
      passengerPaymentStatus: "pending",
      passengerPayableAmountNaira: 722,
      passengerNoShowGraceEndsAt: 1_780_547_800_000,
    })
  );

  assert.equal(snapshot.seatCount, 2);
  assert.equal(snapshot.passengerCount, 2);
  assert.equal(snapshot.paymentStatus, "pending");
  assert.equal(snapshot.payableAmountNaira, 722);
  assert.equal(snapshot.graceWindowEndsAt, 1_780_547_800_000);
});

test("buildRideStateSnapshot overrides stale scheduled details after pickup and completion", () => {
  const acceptedReminder = buildRideStateSnapshot(
    buildRide({
      status: "accepted",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "pickup_approaching_10m",
    })
  );
  const pickedUp = buildRideStateSnapshot(
    buildRide({
      status: "picked_up",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "pickup_approaching_10m",
    })
  );
  const inProgress = buildRideStateSnapshot(
    buildRide({
      status: "in_progress",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "pickup_approaching_10m",
    })
  );
  const completed = buildRideStateSnapshot(
    buildRide({
      status: "completed",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "pickup_approaching_10m",
    })
  );

  assert.equal(acceptedReminder.studentStatusDetail, "pickup_approaching_10m");
  assert.equal(pickedUp.studentStatusDetail, "ride_active");
  assert.equal(inProgress.studentStatusDetail, "ride_active");
  assert.equal(completed.studentStatusDetail, "ride_completed");
});

test("buildRideStateSnapshot ignores scheduled failure details after driver assignment", () => {
  const accepted = buildRideStateSnapshot(
    buildRide({
      status: "accepted",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "driver_assignment_failed",
    })
  );

  assert.equal(accepted.studentStatusDetail, "driver_assigned");
  assert.equal(accepted.canRequestPrivateRide, false);
});

test("buildRideStateSnapshot derives scheduled failure action flags from durable timing fields", () => {
  const failure = buildRideStateSnapshot(
    buildRide({
      status: "waiting",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "driver_assignment_failed",
      dispatchAt: 1_780_544_400_000,
      scheduledDepartureAt: 1_780_548_000_000,
      driverAssignmentFailureStartedAt: 1_780_546_200_000,
      keepWaitingUntil: 1_780_546_800_000,
    }),
    {
      nowMs: 1_780_546_500_000,
    }
  );
  const preDispatchHealthy = buildRideStateSnapshot(
    buildRide({
      status: "scheduled_confirmed",
      rideType: "shared",
      scheduleType: "scheduled",
      dispatchAt: 1_780_547_100_000,
    }),
    {
      nowMs: 1_780_546_000_000,
    }
  );
  const postDispatchHealthy = buildRideStateSnapshot(
    buildRide({
      status: "scheduled_confirmed",
      rideType: "shared",
      scheduleType: "scheduled",
      dispatchAt: 1_780_547_100_000,
    }),
    {
      nowMs: 1_780_547_100_000,
    }
  );

  assert.equal(failure.canCancel, true);
  assert.equal(failure.canChangeTime, true);
  assert.equal(failure.canKeepWaiting, true);
  assert.equal(failure.keepWaitingUntil, 1_780_546_800_000);
  assert.equal(
    failure.driverAssignmentFailureStartedAt,
    1_780_546_200_000
  );
  assert.equal(failure.canRequestPrivateRide, true);
  assert.equal(preDispatchHealthy.canChangeTime, true);
  assert.equal(preDispatchHealthy.canRequestPrivateRide, false);
  assert.equal(preDispatchHealthy.canKeepWaiting, false);
  assert.equal(postDispatchHealthy.canChangeTime, false);
});

test("buildRideStateSnapshot suppresses keep waiting after close marker", () => {
  const failure = buildRideStateSnapshot(
    buildRide({
      status: "waiting",
      rideType: "shared",
      scheduleType: "scheduled",
      studentStatusDetail: "driver_assignment_failed",
      scheduledDepartureAt: 1_780_548_000_000,
      driverAssignmentFailureStartedAt: 1_780_546_200_000,
      keepWaitingUntil: 1_780_546_800_000,
      keepWaitingClosedAt: 1_780_546_500_000,
    }),
    {
      nowMs: 1_780_546_500_000,
    }
  );

  assert.equal(failure.canKeepWaiting, false);
});

test("buildRideStateSnapshot derives scheduled action flags from status and student detail matrix", () => {
  const cases = [
    {
      status: "waiting_for_match",
      detail: "seat_reserved",
      canCancel: true,
      canChangeTime: true,
      canRequestPrivateRide: false,
    },
    {
      status: "scheduled_confirmed",
      detail: "driver_assignment_pending",
      canCancel: true,
      canChangeTime: true,
      canRequestPrivateRide: false,
    },
    {
      status: "scheduled_dispatching",
      detail: "assigning_driver",
      canCancel: true,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "waiting",
      detail: "assigning_driver",
      canCancel: true,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "accepted",
      detail: "driver_assigned",
      canCancel: true,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "accepted",
      detail: "pickup_approaching_20m",
      canCancel: true,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "accepted",
      detail: "pickup_approaching_10m",
      canCancel: true,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "accepted",
      detail: "grace_window",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "waiting_for_match",
      detail: "matching_failed",
      canCancel: true,
      canChangeTime: true,
      canRequestPrivateRide: true,
    },
    {
      status: "waiting",
      detail: "driver_assignment_failed",
      canCancel: true,
      canChangeTime: true,
      canRequestPrivateRide: true,
    },
    {
      status: "picked_up",
      detail: "ride_active",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "in_progress",
      detail: "ride_active",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "completed",
      detail: "ride_completed",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "cancelled",
      detail: "cancelled",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
    {
      status: "missed",
      detail: "missed_ride",
      canCancel: false,
      canChangeTime: false,
      canRequestPrivateRide: false,
    },
  ];

  for (const item of cases) {
    const snapshot = buildRideStateSnapshot(
      buildRide({
        status: item.status,
        rideType: "shared",
        scheduleType: "scheduled",
        studentStatusDetail: item.detail,
        dispatchAt: 1_780_547_100_000,
        scheduledDepartureAt: 1_780_548_000_000,
      }),
      { nowMs: 1_780_546_000_000 }
    );

    assert.equal(snapshot.studentStatusDetail, item.detail, item.detail);
    assert.equal(snapshot.canCancel, item.canCancel, `${item.detail}: canCancel`);
    assert.equal(
      snapshot.canChangeTime,
      item.canChangeTime,
      `${item.detail}: canChangeTime`
    );
    assert.equal(
      snapshot.canRequestPrivateRide,
      item.canRequestPrivateRide,
      `${item.detail}: canRequestPrivateRide`
    );
  }
});
