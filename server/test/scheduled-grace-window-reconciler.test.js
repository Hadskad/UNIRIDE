const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const { createScheduledGraceWindowReconciler } = require("../services/scheduledGraceWindowReconciler");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");

function getRide(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM rides WHERE id = ?").get(rideId) ?? null;
  } finally {
    db.close();
  }
}

function listOutboxEventTypes(dbPath, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare("SELECT eventType FROM outbox_events WHERE aggregateId = ? ORDER BY createdAt ASC, id ASC")
      .all(aggregateId)
      .map((row) => row.eventType);
  } finally {
    db.close();
  }
}

test("scheduled grace-window reconciler marks expired rides as missed", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledGraceWindowReconciler({ limit: 10 });
  const now = 1_780_550_000_000;

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_grace_expired",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "accepted",
      rideType: "private",
      seatCount: 1,
      seatCapacity: 1,
      passengerCount: 1,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: now - 10 * 60_000,
      latestArrivalAt: now + 30 * 60_000,
      dispatchAt: now - 45 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780550000000",
      studentStatusDetail: "grace_window",
      graceWindowEndsAt: now - 1_000,
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      scheduledTimeLabel: "6:20 AM",
      createdAt: now - 120_000,
      updatedAt: now - 60_000,
    });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });

    assert.equal(result.claimedCount, 1);
    assert.equal(result.missedCount, 1);
    assert.deepEqual(result.rideIds, ["scheduled_grace_expired"]);

    const ride = getRide(ctx.dbPath, "scheduled_grace_expired");
    assert.equal(ride.status, "missed");
    assert.equal(ride.studentStatusDetail, "missed_ride");
    assert.equal(ride.graceWindowEndsAt, null);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "scheduled_grace_expired"), ["ride.missed"]);
  } finally {
    ctx.cleanup();
  }
});
