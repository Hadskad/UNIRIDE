const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const { createScheduledDispatchReconciler } = require("../services/scheduledDispatchReconciler");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");
const rideRequestedHandler = require("../worker/handlers/rideRequested");

const ORIGINAL_ENV = {
  DRIVER_STALE_MS: process.env.DRIVER_STALE_MS,
  MATCH_STEP_METERS: process.env.MATCH_STEP_METERS,
  MATCH_MAX_METERS: process.env.MATCH_MAX_METERS,
  MATCH_STEP_INTERVAL_MS: process.env.MATCH_STEP_INTERVAL_MS,
  NOTIFICATION_SWEEP_DRIVER_LIMIT: process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT,
  NOTIFICATION_SEND_CONCURRENCY: process.env.NOTIFICATION_SEND_CONCURRENCY,
};

function setMatchingEnv() {
  process.env.DRIVER_STALE_MS = "90000";
  process.env.MATCH_STEP_METERS = "1000";
  process.env.MATCH_MAX_METERS = "13000";
  process.env.MATCH_STEP_INTERVAL_MS = "25000";
  process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT = "100";
  process.env.NOTIFICATION_SEND_CONCURRENCY = "1";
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

async function createConfirmedScheduledPool(stores, { createdAt, dispatchAt }) {
  const schedule = {
    scheduleType: "scheduled",
    scheduledDate: "2026-06-04",
    scheduledTimeLabel: "6:20 AM",
    scheduledDepartureAt: dispatchAt + 60 * 60 * 1000,
    latestArrivalAt: dispatchAt + 100 * 60 * 1000,
    dispatchAt,
  };

  const first = await stores.workflow.rides.createRideRequest({
    rideId: "scheduled_dispatch_pool",
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentId: "student_scheduled_dispatch_a",
    studentName: "Ada",
    studentPhone: "+2348000000001",
    rideType: "shared",
    seatCount: 3,
    seatCapacity: 5,
    ...schedule,
    createdAt,
    updatedAt: createdAt,
    stepMeters: 1000,
    maxMeters: 13000,
    stepIntervalMs: 25000,
  });
  assert.equal(first?.status, "waiting_for_match");

  const second = await stores.workflow.rides.createRideRequest({
    rideId: "scheduled_dispatch_joiner",
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentId: "student_scheduled_dispatch_b",
    studentName: "Bola",
    studentPhone: "+2348000000002",
    rideType: "shared",
    seatCount: 2,
    seatCapacity: 5,
    ...schedule,
    createdAt: createdAt + 1,
    updatedAt: createdAt + 1,
    stepMeters: 1000,
    maxMeters: 13000,
    stepIntervalMs: 25000,
  });
  assert.equal(second?.rideId, "scheduled_dispatch_pool");
  assert.equal(second?.status, "scheduled_confirmed");
}

function getRide(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare("SELECT * FROM rides WHERE id = ?").get(rideId) ?? null;
  } finally {
    db.close();
  }
}

function listOutboxEvents(dbPath, eventType, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT *
           FROM outbox_events
          WHERE eventType = ?
            AND aggregateId = ?
          ORDER BY createdAt ASC, id ASC`
      )
      .all(eventType, aggregateId)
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

function metersToLatDegrees(meters) {
  return meters / 111320;
}

async function upsertDriver(stores, { driverId, metersFromPickup, updatedAt }) {
  await stores.driverLocations.upsertLocation({
    driverId,
    lat: 11.85 + metersToLatDegrees(metersFromPickup),
    lng: 13.16,
    sampledAt: updatedAt,
    updatedAt,
    available: true,
  });
}

test.after(() => {
  restoreMatchingEnv();
});

test("scheduled dispatch reconciler claims due pools once and enqueues ride.requested", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledDispatchReconciler({ limit: 10 });
  const createdAt = 1_000;
  const dispatchAt = 1_000_000;
  const nowMs = dispatchAt + 1;

  try {
    await createConfirmedScheduledPool(ctx.stores, { createdAt, dispatchAt });

    const early = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => dispatchAt - 1,
    });
    assert.equal(early.dispatchedCount, 0);

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs,
    });
    assert.equal(result.dueCount, 1);
    assert.equal(result.dispatchedCount, 1);
    assert.equal(result.enqueuedCount, 1);
    assert.deepEqual(result.rideIds, ["scheduled_dispatch_pool"]);

    const ride = getRide(ctx.dbPath, "scheduled_dispatch_pool");
    assert.equal(ride.status, "waiting");
    assert.equal(ride.updatedAt, nowMs);

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "scheduled_dispatch_pool"
    );
    assert.equal(searchState.status, "searching");
    assert.equal(searchState.currentStep, 1);
    assert.equal(searchState.currentRadiusMeters, 13000);
    assert.equal(searchState.createdAt, nowMs);
    assert.equal(searchState.nextExpansionAt, nowMs + 15_000);

    const requestedEvents = listOutboxEvents(
      ctx.dbPath,
      "ride.requested",
      "scheduled_dispatch_pool"
    );
    assert.equal(requestedEvents.length, 1);
    assert.equal(requestedEvents[0].dedupeKey, "ride.requested:scheduled_dispatch_pool");
    assert.equal(requestedEvents[0].payloadJson.createdAt, nowMs);
    assert.equal(requestedEvents[0].payloadJson.scheduleType, "scheduled");

    const replayed = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs + 60_000,
    });
    assert.equal(replayed.dispatchedCount, 0);
    assert.equal(
      listOutboxEvents(ctx.dbPath, "ride.requested", "scheduled_dispatch_pool").length,
      1
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled dispatch waits when driver-request worker processing is disabled", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledDispatchReconciler({ limit: 10 });
  const createdAt = 1_000;
  const dispatchAt = 1_000_000;
  const nowMs = dispatchAt + 1;

  try {
    await createConfirmedScheduledPool(ctx.stores, { createdAt, dispatchAt });

    const result = await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs,
      hybridFlags: {
        scheduledDispatchEnabled: true,
        workerRideRequestsEnabled: false,
      },
    });

    assert.equal(result.dispatchedCount, 0);
    assert.equal(getRide(ctx.dbPath, "scheduled_dispatch_pool").status, "scheduled_confirmed");
    assert.equal(
      listOutboxEvents(ctx.dbPath, "ride.requested", "scheduled_dispatch_pool").length,
      0
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled dispatched rides start driver search from dispatch time", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const reconciler = createScheduledDispatchReconciler({ limit: 10 });
  const createdAt = 1_000;
  const dispatchAt = 1_000_000;
  const nowMs = dispatchAt + 1;
  const realtimeMessages = [];

  try {
    await createConfirmedScheduledPool(ctx.stores, { createdAt, dispatchAt });
    await reconciler({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_step_one",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_step_two",
      metersFromPickup: 1600,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "scheduled_dispatch_pool",
        payloadJson: { rideId: "scheduled_dispatch_pool" },
      },
      {
        stores: ctx.stores,
        logger: createTestLogger(),
        workerId: "worker_scheduled_dispatch_test",
        now: () => nowMs,
        driverDirectory: {
          async listRegisteredDrivers() {
            return [
              { driverId: "driver_step_one" },
              { driverId: "driver_step_two" },
            ];
          },
        },
        fcmTokens: ctx.stores.fcmTokens,
        fcmService: {
          async sendRideRequestNotificationToDriver() {
            return { ok: true, sent: 1 };
          },
        },
        realtimePublisher: {
          async publishRideState(message) {
            realtimeMessages.push(message);
            return { ok: true };
          },
        },
        fcmConcurrency: 1,
      }
    );

    const offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "scheduled_dispatch_pool"
    );
    assert.deepEqual(
      offers.map((offer) => offer.driverId).sort(),
      ["driver_step_one", "driver_step_two"]
    );
    assert.equal(offers[0].scheduleType, "scheduled");
    assert.equal(offers[0].dispatchAt, dispatchAt);
    assert.equal(realtimeMessages.length, 1);

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "scheduled_dispatch_pool"
    );
    assert.equal(searchState.currentStep, 1);
    assert.equal(searchState.nextExpansionAt, nowMs + 15_000);
  } finally {
    ctx.cleanup();
  }
});
