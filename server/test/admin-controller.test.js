const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const adminController = require("../adminController");
const {
  createTempSqliteStores,
  createTestLogger,
  invokeHandler,
} = require("../test-support/helpers");

function countOutboxEvents(dbPath, eventType, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM outbox_events WHERE eventType = ? AND aggregateId = ?"
        )
        .get(eventType, aggregateId)?.c ?? 0
    );
  } finally {
    db.close();
  }
}

test("updateAdminRideStatus in worker-primary mode suppresses legacy student push and enqueues ride.cancelled", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  let legacyStatusNotifications = 0;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_cancel",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "waiting",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      driverId: null,
      driverName: null,
      driverPhone: null,
      vehicleInfo: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.updateAdminRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: {
        async notifyStudentRideStatus() {
          legacyStatusNotifications += 1;
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_cancel" },
      body: { status: "cancelled" },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.ride?.status, "cancelled");
    assert.equal(legacyStatusNotifications, 0);
    assert.equal(countOutboxEvents(ctx.dbPath, "ride.cancelled", "ride_admin_cancel"), 1);
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    ctx.cleanup();
  }
});

test("updateAdminRideStatus cancels scheduled confirmed rides", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_scheduled_cancel",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "scheduled_confirmed",
      rideType: "shared",
      seatCount: 5,
      seatCapacity: 5,
      passengerCount: 2,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_547_100_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentId: null,
      studentName: null,
      studentPhone: null,
      driverId: null,
      driverName: null,
      driverPhone: null,
      vehicleInfo: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.updateAdminRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: {
        async notifyStudentRideStatus() {},
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_scheduled_cancel" },
      body: { status: "cancelled" },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.ride?.status, "cancelled");
    assert.equal(
      countOutboxEvents(ctx.dbPath, "ride.cancelled", "ride_admin_scheduled_cancel"),
      1
    );
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    ctx.cleanup();
  }
});
