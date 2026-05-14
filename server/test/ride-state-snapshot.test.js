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
