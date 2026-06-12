const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const rideController = require("../rideController");
const { createTempSqliteStores, invokeHandler } = require("../test-support/helpers");

function getRide(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM rides WHERE id = ?").get(rideId) ?? null;
  } finally {
    db.close();
  }
}

function listOutboxEvents(dbPath, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT eventType, payloadJson
           FROM outbox_events
          WHERE aggregateId = ?
          ORDER BY createdAt ASC, id ASC`
      )
      .all(aggregateId)
      .map((row) => ({
        eventType: row.eventType,
        payloadJson:
          typeof row.payloadJson === "string" ? JSON.parse(row.payloadJson) : row.payloadJson,
      }));
  } finally {
    db.close();
  }
}

test("markStudentNoShow opens the scheduled pickup grace window and enqueues a ride event", async () => {
  const ctx = createTempSqliteStores();
  const now = 1_780_550_000_000;
  const originalNow = Date.now;

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_no_show_ride",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "waiting",
      rideType: "shared",
      seatCount: 3,
      seatCapacity: 5,
      passengerCount: 2,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: now - 60_000,
      latestArrivalAt: now + 30 * 60_000,
      dispatchAt: now - 45 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780550000000",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: now - 120_000,
      updatedAt: now - 120_000,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "scheduled_no_show_ride",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: now - 90_000,
    });

    const handler = rideController.markStudentNoShow({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: { info() {} },
      notificationService: {},
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    Date.now = () => now;
    const res = await invokeHandler(handler, {
      params: { rideId: "scheduled_no_show_ride" },
      user: { uid: "driver_1" },
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body?.ride?.studentStatusDetail, "grace_window");
    assert.equal(res.body?.ride?.graceWindowEndsAt, now + 5 * 60_000);

    const stored = getRide(ctx.dbPath, "scheduled_no_show_ride");
    assert.equal(stored.studentStatusDetail, "grace_window");
    assert.equal(stored.graceWindowEndsAt, now + 5 * 60_000);

    const events = listOutboxEvents(ctx.dbPath, "scheduled_no_show_ride");
    assert.deepEqual(events.map((event) => event.eventType), [
      "ride.accepted",
      "ride.grace_window_started",
    ]);
    assert.equal(events[1].payloadJson.graceWindowEndsAt, now + 5 * 60_000);
  } finally {
    Date.now = originalNow;
    ctx.cleanup();
  }
});
