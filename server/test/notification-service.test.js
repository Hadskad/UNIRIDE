const test = require("node:test");
const assert = require("node:assert/strict");

const notificationService = require("../notificationService");
const {
  createTempSqliteStores,
  createTestLogger,
} = require("../test-support/helpers");

const ORIGINAL_ENV = {
  DRIVER_STALE_MS: process.env.DRIVER_STALE_MS,
  MATCH_STEP_METERS: process.env.MATCH_STEP_METERS,
  MATCH_MAX_METERS: process.env.MATCH_MAX_METERS,
  MATCH_STEP_INTERVAL_MS: process.env.MATCH_STEP_INTERVAL_MS,
  NOTIFICATION_SWEEP_RIDE_LIMIT: process.env.NOTIFICATION_SWEEP_RIDE_LIMIT,
  NOTIFICATION_SWEEP_DRIVER_LIMIT: process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT,
};

function setMatchingEnv() {
  process.env.DRIVER_STALE_MS = "90000";
  process.env.MATCH_STEP_METERS = "1000";
  process.env.MATCH_MAX_METERS = "13000";
  process.env.MATCH_STEP_INTERVAL_MS = "25000";
  process.env.NOTIFICATION_SWEEP_RIDE_LIMIT = "100";
  process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT = "100";
}

function restoreMatchingEnv() {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value == null) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function metersToLatDegrees(meters) {
  return meters / 111320;
}

function buildRide(overrides = {}) {
  return {
    id: "ride_1",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    status: "waiting",
    studentId: "student_1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

test.after(() => {
  restoreMatchingEnv();
});

test("notifyNearbyRidersNewRequest uses the current first-step radius", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const sentToDrivers = [];
  try {
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_near",
      lat: 11.85 + metersToLatDegrees(600),
      lng: 13.16,
      updatedAt: Date.now(),
      available: true,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_far",
      lat: 11.85 + metersToLatDegrees(1600),
      lng: 13.16,
      updatedAt: Date.now(),
      available: true,
    });

    const result = await notificationService.notifyNearbyRidersNewRequest({
      logger: createTestLogger(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      pickupLat: 11.85,
      pickupLng: 13.16,
      pickupName: "Female Hostel",
      destinationName: "Library",
      rideId: "ride_new",
      createdAt: Date.now(),
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(result.step, 1);
    assert.deepEqual(sentToDrivers, ["driver_near"]);
  } finally {
    ctx.cleanup();
  }
});

test("notification sweep expands to wider steps without re-notifying earlier drivers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const sentToDrivers = [];
  const now = Date.now();
  try {
    await ctx.stores.rides.insertRide(
      buildRide({
        id: "ride_expand",
        createdAt: now - 26000,
        updatedAt: now - 26000,
      })
    );

    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_near",
      lat: 11.85 + metersToLatDegrees(500),
      lng: 13.16,
      updatedAt: now,
      available: true,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_far",
      lat: 11.85 + metersToLatDegrees(1500),
      lng: 13.16,
      updatedAt: now,
      available: true,
    });
    await ctx.stores.rideNotifications.upsertMany([
      {
        rideId: "ride_expand",
        driverId: "driver_near",
        lastNotifiedStep: 1,
        lastNotifiedAt: now - 1000,
      },
    ]);

    const firstSweep = await notificationService.sweepWaitingRideNotifications({
      rides: ctx.stores.rides,
      rideNotifications: ctx.stores.rideNotifications,
      driverLocations: ctx.stores.driverLocations,
      fcmTokens: ctx.stores.fcmTokens,
      logger: createTestLogger(),
      nowMs: now,
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(firstSweep.notifiedCount, 1);
    assert.deepEqual(sentToDrivers, ["driver_far"]);

    const secondSweep = await notificationService.sweepWaitingRideNotifications({
      rides: ctx.stores.rides,
      rideNotifications: ctx.stores.rideNotifications,
      driverLocations: ctx.stores.driverLocations,
      fcmTokens: ctx.stores.fcmTokens,
      logger: createTestLogger(),
      nowMs: now,
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(secondSweep.notifiedCount, 0);
    assert.deepEqual(sentToDrivers, ["driver_far"]);
  } finally {
    ctx.cleanup();
  }
});

test("driver availability catch-up notifies newly online drivers inside the current radius", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const sentToDrivers = [];
  const now = Date.now();
  try {
    await ctx.stores.rides.insertRide(
      buildRide({
        id: "ride_catchup",
        createdAt: now - 9 * 25000,
        updatedAt: now - 9 * 25000,
      })
    );

    const result = await notificationService.notifyDriverAvailabilityCatchUp({
      rides: ctx.stores.rides,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      logger: createTestLogger(),
      driverId: "driver_late",
      lat: 11.85 + metersToLatDegrees(3000),
      lng: 13.16,
      nowMs: now,
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(result.notifiedCount, 1);
    assert.deepEqual(sentToDrivers, ["driver_late"]);
  } finally {
    ctx.cleanup();
  }
});

test("notification sweep excludes drivers whose server ack is older than 90 seconds", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const sentToDrivers = [];
  const now = Date.now();
  try {
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_fresh",
      lat: 11.85 + metersToLatDegrees(400),
      lng: 13.16,
      sampledAt: now - 5000,
      updatedAt: now - 5000,
      available: true,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_stale",
      lat: 11.85 + metersToLatDegrees(450),
      lng: 13.16,
      sampledAt: now - 95000,
      updatedAt: now - 95000,
      available: true,
    });

    const result = await notificationService.notifyNearbyRidersNewRequest({
      logger: createTestLogger(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      pickupLat: 11.85,
      pickupLng: 13.16,
      pickupName: "Female Hostel",
      destinationName: "Library",
      rideId: "ride_freshness",
      createdAt: now,
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(result.notifiedCount, 1);
    assert.deepEqual(sentToDrivers, ["driver_fresh"]);
  } finally {
    ctx.cleanup();
  }
});

test("fresh keepalive updatedAt keeps a stationary driver discoverable even when sampledAt is older", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const sentToDrivers = [];
  const now = Date.now();
  try {
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_keepalive",
      lat: 11.85 + metersToLatDegrees(350),
      lng: 13.16,
      sampledAt: now - 120000,
      updatedAt: now - 5000,
      available: true,
    });

    const result = await notificationService.notifyNearbyRidersNewRequest({
      logger: createTestLogger(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      pickupLat: 11.85,
      pickupLng: 13.16,
      pickupName: "Female Hostel",
      destinationName: "Library",
      rideId: "ride_keepalive_freshness",
      createdAt: now,
      sendRideRequestNotification: async ({ driverId }) => {
        sentToDrivers.push(driverId);
        return { ok: true, sent: 1 };
      },
    });

    assert.equal(result.notifiedCount, 1);
    assert.deepEqual(sentToDrivers, ["driver_keepalive"]);
  } finally {
    ctx.cleanup();
  }
});
