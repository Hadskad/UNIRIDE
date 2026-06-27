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

function getPassenger(dbPath, passengerId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM ride_passengers WHERE id = ?").get(passengerId) ?? null;
  } finally {
    db.close();
  }
}

function listPassengers(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare("SELECT * FROM ride_passengers WHERE rideId = ? ORDER BY createdAt ASC")
      .all(rideId);
  } finally {
    db.close();
  }
}

function seedAcceptedSharedScheduledRide(dbPath, { rideId, now }) {
  const db = new Database(dbPath);
  try {
    const insertRide = db.prepare(`
      INSERT INTO rides (
        id, pickupId, pickupName, pickupLat, pickupLng, destinationId,
        destLat, destLng, destinationName, status, rideType, seatCount,
        seatCapacity, passengerCount, rideStateVersion, scheduleType,
        scheduledDate, scheduledDepartureAt, latestArrivalAt, dispatchAt,
        scheduleGroupKey, studentStatusDetail, studentId, studentName,
        studentPhone, driverId, driverName, driverPhone, vehicleInfo,
        scheduledTimeLabel, createdAt, updatedAt
      ) VALUES (
        @id, @pickupId, @pickupName, @pickupLat, @pickupLng, @destinationId,
        @destLat, @destLng, @destinationName, @status, @rideType, @seatCount,
        @seatCapacity, @passengerCount, @rideStateVersion, @scheduleType,
        @scheduledDate, @scheduledDepartureAt, @latestArrivalAt, @dispatchAt,
        @scheduleGroupKey, @studentStatusDetail, @studentId, @studentName,
        @studentPhone, @driverId, @driverName, @driverPhone, @vehicleInfo,
        @scheduledTimeLabel, @createdAt, @updatedAt
      )
    `);
    const insertPassenger = db.prepare(`
      INSERT INTO ride_passengers (
        id, rideId, studentId, studentName, studentPhone, seatCount, status,
        noShowGraceStartedAt, noShowGraceEndsAt, createdAt, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, NULL, ?, ?)
    `);

    db.transaction(() => {
      insertRide.run({
        id: rideId,
        pickupId: "female_hostel",
        pickupName: "Female Hostel",
        pickupLat: 11.85,
        pickupLng: 13.16,
        destinationId: "library",
        destLat: 11.86,
        destLng: 13.17,
        destinationName: "Library",
        status: "accepted",
        rideType: "shared",
        seatCount: 2,
        seatCapacity: 5,
        passengerCount: 2,
        rideStateVersion: 1,
        scheduleType: "scheduled",
        scheduledDate: "2026-06-04",
        scheduledDepartureAt: now - 60_000,
        latestArrivalAt: now + 30 * 60_000,
        dispatchAt: now - 45 * 60_000,
        scheduleGroupKey: "female_hostel:library:2026-06-04:1780550000000",
        studentStatusDetail: "driver_assigned",
        studentId: "student_1",
        studentName: "Ada",
        studentPhone: "+2348000000000",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        scheduledTimeLabel: "6:20 AM",
        createdAt: now - 120_000,
        updatedAt: now - 90_000,
      });
      insertPassenger.run(
        "passenger_1",
        rideId,
        "student_1",
        "Ada",
        "+2348000000000",
        1,
        now - 120_000,
        now - 120_000
      );
      insertPassenger.run(
        "passenger_2",
        rideId,
        "student_2",
        "Bala",
        "+2348000000001",
        1,
        now - 110_000,
        now - 110_000
      );
    })();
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

test("passenger no-show grace and confirmation are scoped to one shared passenger", async () => {
  const ctx = createTempSqliteStores();
  const now = 1_780_550_000_000;
  const originalNow = Date.now;

  try {
    seedAcceptedSharedScheduledRide(ctx.dbPath, {
      rideId: "shared_no_show_group",
      now,
    });

    const passengers = listPassengers(ctx.dbPath, "shared_no_show_group");
    assert.equal(passengers.length, 2);
    const target = passengers.find((passenger) => passenger.studentId === "student_1");
    const other = passengers.find((passenger) => passenger.studentId === "student_2");
    assert.ok(target);
    assert.ok(other);

    const notifications = [];
    const commonDeps = {
      rides: ctx.stores.rides,
      ridePassengers: ctx.stores.ridePassengers,
      workflow: ctx.stores.workflow,
      logger: { info() {} },
      notificationService: {
        async notifyStudentGraceWindowStarted(payload) {
          notifications.push({ type: "grace", ...payload });
          return { ok: true, sent: 1 };
        },
        async notifyStudentRideStatus(payload) {
          notifications.push({ type: "status", ...payload });
          return { ok: true, sent: 1 };
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: false,
        legacySideEffectsEnabled: false,
      },
    };

    Date.now = () => now;
    const startHandler = rideController.startPassengerNoShowGrace(commonDeps);
    const startRes = await invokeHandler(startHandler, {
      params: {
        rideId: "shared_no_show_group",
        passengerId: target.id,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(startRes.statusCode, 200);
    assert.equal(startRes.body?.graceWindowEndsAt, now + 5 * 60_000);
    assert.deepEqual(notifications.map((item) => [item.type, item.studentId]), [
      ["grace", "student_1"],
    ]);

    const targetInGrace = getPassenger(ctx.dbPath, target.id);
    const otherStillWaiting = getPassenger(ctx.dbPath, other.id);
    assert.equal(targetInGrace.status, "active");
    assert.equal(targetInGrace.noShowGraceEndsAt, now + 5 * 60_000);
    assert.equal(otherStillWaiting.status, "active");
    assert.equal(otherStillWaiting.noShowGraceEndsAt, null);

    const cancelHandler = rideController.cancelSharedSeat({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: { info() {}, error() {} },
    });
    const cancelDuringGrace = await invokeHandler(cancelHandler, {
      params: { rideId: "shared_no_show_group" },
      user: { uid: "student_1" },
    });
    assert.equal(cancelDuringGrace.statusCode, 409);
    assert.equal(cancelDuringGrace.body?.reason, "grace_window");
    assert.equal(getPassenger(ctx.dbPath, target.id)?.status, "active");

    const markHandler = rideController.markPassengerNoShow(commonDeps);
    Date.now = () => now + 4 * 60_000;
    const earlyRes = await invokeHandler(markHandler, {
      params: {
        rideId: "shared_no_show_group",
        passengerId: target.id,
      },
      user: { uid: "driver_1" },
    });
    assert.equal(earlyRes.statusCode, 409);

    Date.now = () => now + 5 * 60_000;
    const markRes = await invokeHandler(markHandler, {
      params: {
        rideId: "shared_no_show_group",
        passengerId: target.id,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(markRes.statusCode, 200);
    assert.equal(markRes.body?.terminalRide, false);
    assert.deepEqual(notifications.map((item) => [item.type, item.studentId]), [
      ["grace", "student_1"],
      ["status", "student_1"],
    ]);

    const missedPassenger = getPassenger(ctx.dbPath, target.id);
    const activePassenger = getPassenger(ctx.dbPath, other.id);
    const ride = getRide(ctx.dbPath, "shared_no_show_group");
    assert.equal(missedPassenger.status, "missed");
    assert.equal(activePassenger.status, "active");
    assert.equal(ride.status, "accepted");

    const studentOneActive = await ctx.stores.rides.getLatestActiveRideByStudent(
      "student_1",
      ["waiting_for_match", "scheduled_confirmed", "scheduled_dispatching", "waiting", "accepted", "picked_up", "in_progress"]
    );
    const studentTwoActive = await ctx.stores.rides.getLatestActiveRideByStudent(
      "student_2",
      ["waiting_for_match", "scheduled_confirmed", "scheduled_dispatching", "waiting", "accepted", "picked_up", "in_progress"]
    );
    assert.equal(studentOneActive, null);
    assert.equal(studentTwoActive?.id, "shared_no_show_group");
  } finally {
    Date.now = originalNow;
    ctx.cleanup();
  }
});
