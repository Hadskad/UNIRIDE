const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const {
  createScheduledRideLifecycleReconciler,
} = require("../services/scheduledRideLifecycleReconciler");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");

function getRide(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM rides WHERE id = ?").get(rideId) ?? null;
  } finally {
    db.close();
  }
}

function listOutboxEvents(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT *
           FROM outbox_events
          WHERE aggregateId = ?
          ORDER BY createdAt ASC, id ASC`
      )
      .all(rideId)
      .map((event) => ({
        ...event,
        payloadJson:
          typeof event.payloadJson === "string"
            ? JSON.parse(event.payloadJson)
            : event.payloadJson,
      }));
  } finally {
    db.close();
  }
}

async function insertScheduledRide(stores, overrides = {}) {
  const now = overrides.now ?? 1_780_548_000_000;
  await stores.rides.insertRide({
    id: overrides.id ?? "scheduled_lifecycle_ride",
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    status: overrides.status ?? "accepted",
    rideType: overrides.rideType ?? "shared",
    seatCount: overrides.seatCount ?? 1,
    seatCapacity: overrides.seatCapacity ?? 5,
    passengerCount: overrides.passengerCount ?? 1,
    scheduleType: "scheduled",
    scheduledDate: "2026-06-04",
    scheduledDepartureAt: overrides.scheduledDepartureAt ?? now + 19 * 60_000,
    latestArrivalAt: overrides.latestArrivalAt ?? now + 59 * 60_000,
    dispatchAt: overrides.dispatchAt ?? now - 41 * 60_000,
    scheduleGroupKey:
      overrides.scheduleGroupKey ?? "female_hostel:library:2026-06-04:1780548000000",
    studentStatusDetail: overrides.studentStatusDetail ?? null,
    graceWindowEndsAt: overrides.graceWindowEndsAt ?? null,
    keepWaitingUntil: overrides.keepWaitingUntil ?? null,
    driverAssignmentFailureStartedAt:
      overrides.driverAssignmentFailureStartedAt ?? null,
    studentId: overrides.studentId ?? "student_1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    driverId: overrides.driverId ?? "driver_1",
    driverName: "Driver One",
    driverPhone: "+2348011111111",
    scheduledTimeLabel: "6:20 AM",
    createdAt: now - 120_000,
    updatedAt: now - 60_000,
  });
}

test("scheduled lifecycle emits T-20 and T-10 pickup reminders once", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledRideLifecycleReconciler({ limit: 10 });
  const now = 1_780_548_000_000;

  try {
    await insertScheduledRide(ctx.stores, {
      id: "scheduled_pickup_reminders",
      now,
      scheduledDepartureAt: now + 19 * 60_000,
    });

    const first = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });
    assert.equal(first.pickupApproaching20mCount, 1);
    assert.equal(first.pickupApproaching10mCount, 0);
    assert.equal(
      getRide(ctx.dbPath, "scheduled_pickup_reminders").studentStatusDetail,
      "pickup_approaching_20m"
    );

    const duplicate = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });
    assert.equal(duplicate.claimedCount, 0);

    const second = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now + 10 * 60_000,
    });
    assert.equal(second.pickupApproaching10mCount, 1);
    assert.equal(
      getRide(ctx.dbPath, "scheduled_pickup_reminders").studentStatusDetail,
      "pickup_approaching_10m"
    );

    const events = listOutboxEvents(ctx.dbPath, "scheduled_pickup_reminders");
    assert.deepEqual(
      events.map((event) => event.eventType),
      ["ride.pickup_approaching_20m", "ride.pickup_approaching_10m"]
    );
    assert.deepEqual(
      events.map((event) => event.dedupeKey),
      [
        "ride.scheduled.pickup_approaching_20m:scheduled_pickup_reminders",
        "ride.scheduled.pickup_approaching_10m:scheduled_pickup_reminders",
      ]
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle marks ungrouped pools matching_failed at T-30", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledRideLifecycleReconciler({ limit: 10 });
  const now = 1_780_548_000_000;

  try {
    await insertScheduledRide(ctx.stores, {
      id: "scheduled_matching_failed",
      now,
      status: "waiting_for_match",
      driverId: null,
      scheduledDepartureAt: now + 29 * 60_000,
    });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });

    assert.equal(result.matchingFailedCount, 1);
    const ride = getRide(ctx.dbPath, "scheduled_matching_failed");
    assert.equal(ride.studentStatusDetail, "matching_failed");
    assert.ok(JSON.parse(ride.suggestedAlternatives).length > 0);
    assert.deepEqual(
      listOutboxEvents(ctx.dbPath, "scheduled_matching_failed").map(
        (event) => event.eventType
      ),
      ["ride.matching_failed"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle marks dispatched rides driver_assignment_failed at T-30", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledRideLifecycleReconciler({ limit: 10 });
  const now = 1_780_548_000_000;
  const departure = now + 29 * 60_000;

  try {
    await insertScheduledRide(ctx.stores, {
      id: "scheduled_driver_assignment_failed",
      now,
      status: "waiting",
      driverId: null,
      scheduledDepartureAt: departure,
      dispatchAt: departure - 60 * 60_000,
    });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });

    const ride = getRide(ctx.dbPath, "scheduled_driver_assignment_failed");
    assert.equal(result.driverAssignmentFailedCount, 1);
    assert.equal(ride.studentStatusDetail, "driver_assignment_failed");
    assert.equal(ride.driverAssignmentFailureStartedAt, departure - 30 * 60_000);
    assert.equal(ride.keepWaitingUntil, departure - 20 * 60_000);
    assert.ok(JSON.parse(ride.suggestedAlternatives).length > 0);
    assert.deepEqual(
      listOutboxEvents(ctx.dbPath, "scheduled_driver_assignment_failed").map(
        (event) => event.eventType
      ),
      ["ride.driver_assignment_failed"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle closes keep waiting window once at T-20", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledRideLifecycleReconciler({ limit: 10 });
  const now = 1_780_548_000_000;
  const departure = now + 19 * 60_000;

  try {
    await insertScheduledRide(ctx.stores, {
      id: "scheduled_keep_waiting_closed",
      now,
      status: "waiting",
      driverId: null,
      scheduledDepartureAt: departure,
      dispatchAt: departure - 60 * 60_000,
      studentStatusDetail: "driver_assignment_failed",
      driverAssignmentFailureStartedAt: departure - 30 * 60_000,
      keepWaitingUntil: departure - 20 * 60_000,
    });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });

    assert.equal(result.keepWaitingClosedCount, 1);
    assert.equal(
      getRide(ctx.dbPath, "scheduled_keep_waiting_closed").keepWaitingClosedAt,
      now
    );
    assert.deepEqual(
      listOutboxEvents(ctx.dbPath, "scheduled_keep_waiting_closed").map(
        (event) => event.eventType
      ),
      ["ride.keep_waiting_window_closed"]
    );

    const duplicate = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now + 1,
    });
    assert.equal(duplicate.keepWaitingClosedCount, 0);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle does not emit pickup reminders before driver assignment", async () => {
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledRideLifecycleReconciler({ limit: 10 });
  const now = 1_780_548_000_000;

  try {
    await insertScheduledRide(ctx.stores, {
      id: "scheduled_waiting_no_pickup_reminder",
      now,
      status: "scheduled_confirmed",
      driverId: null,
      scheduledDepartureAt: now + 9 * 60_000,
    });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => now,
    });

    assert.equal(result.pickupApproaching10mCount, 0);
    assert.equal(result.pickupApproaching20mCount, 0);
    assert.deepEqual(listOutboxEvents(ctx.dbPath, "scheduled_waiting_no_pickup_reminder"), []);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle uses the shared policy reader", async () => {
  let payload;
  const reconciler = createScheduledRideLifecycleReconciler({
    limit: 12,
    policyReader: async () => ({
      sharedRideSeatCapacity: 6,
      maxDriversPerDeparture: 8,
      dispatchLeadMinutes: 45,
    }),
  });
  const result = await reconciler({
    stores: {
      workflow: {
        scheduledRideLifecycle: {
          async advanceDue(next) {
            payload = next;
            return { claimedCount: 0, enqueuedCount: 0 };
          },
        },
      },
    },
    logger: createTestLogger(),
    now: () => 1234,
  });

  assert.equal(result.claimedCount, 0);
  assert.deepEqual(payload, {
    now: 1234,
    limit: 12,
    scheduledBatchCapacity: 48,
    scheduledDispatchLeadMinutes: 45,
  });
});
