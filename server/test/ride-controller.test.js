const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const rideController = require("../rideController");
const { apiObservability } = require("../services/apiObservability");
const {
  createTempSqliteStores,
  createTestLogger,
  createTestNotificationService,
  invokeHandler,
} = require("../test-support/helpers");

function createCapturingLogger() {
  const entries = [];
  return {
    entries,
    info(entry) {
      entries.push({ level: "info", ...entry });
    },
    warn(entry) {
      entries.push({ level: "warn", ...entry });
    },
    error(entry) {
      entries.push({ level: "error", ...entry });
    },
  };
}

function countBy(items, keyFn) {
  return items.reduce((counts, item) => {
    const key = keyFn(item);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
}

function summarizeResponses(responses) {
  return {
    byStatusCode: countBy(responses, (response) => String(response?.statusCode ?? "unknown")),
    byBodyCode: countBy(responses, (response) => response?.body?.code ?? "success"),
  };
}

function assertNo500s(responses) {
  const summary = summarizeResponses(responses);
  assert.equal(summary.byStatusCode["500"] ?? 0, 0, JSON.stringify(summary, null, 2));
}

function assertAllowedResponseCodes(responses, allowedBodyCodes) {
  const allowed = new Set(allowedBodyCodes);
  const disallowed = responses.filter((response) => !allowed.has(response?.body?.code ?? null));
  assert.equal(disallowed.length, 0, JSON.stringify(summarizeResponses(disallowed), null, 2));
}

function assertRouteMetrics(route, expectedCounts) {
  const snapshot = apiObservability.getSnapshot();
  const routeMetrics = snapshot.writes.routes[route];
  assert.ok(routeMetrics, `Missing route metrics for ${route}`);
  for (const [key, value] of Object.entries(expectedCounts)) {
    assert.equal(routeMetrics[key], value, `${route} ${key}`);
  }
}

function assertLogContractCodes(logger, event, allowedContractCodes) {
  const allowed = new Set(allowedContractCodes);
  const entries = logger.entries.filter((entry) => entry.event === event);
  assert.ok(entries.length > 0, `Expected at least one ${event} log entry.`);
  const invalid = entries.filter((entry) => !allowed.has(entry.contractCode ?? null));
  assert.equal(
    invalid.length,
    0,
    JSON.stringify(
      invalid.map((entry) => ({
        event: entry.event,
        contractCode: entry.contractCode ?? null,
        outcome: entry.outcome ?? null,
        reason: entry.reason ?? null,
      })),
      null,
      2
    )
  );
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const limit = Math.max(1, Math.trunc(concurrency || 1));
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  });
  await Promise.all(runners);
  return results;
}


function createRideHandlers(stores, overrides = {}) {
  const logger = overrides.logger ?? createTestLogger();
  const notificationService = overrides.notificationService ?? createTestNotificationService();

  return {
    createRideRequest: rideController.createRideRequest({
      rides: stores.rides,
      entitlements: stores.entitlements,
      subscriptions: stores.subscriptions,
      logger,
      notificationService,
      driverLocations: stores.driverLocations,
      fcmTokens: stores.fcmTokens,
    }),
    acceptRide: rideController.acceptRide({
      rides: stores.rides,
      routeFares: stores.routeFares,
      driverLocations: stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: stores.fcmTokens,
    }),
    getRideStatus: rideController.getRideStatus({
      rides: stores.rides,
      driverLocations: stores.driverLocations,
    }),
    getCurrentDriverRide: rideController.getCurrentDriverRide({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      driverLocations: stores.driverLocations,
    }),
    getCurrentDriverAcceptedRides: rideController.getCurrentDriverAcceptedRides({
      rides: stores.rides,
      ridePassengers: stores.ridePassengers,
      driverLocations: stores.driverLocations,
    }),
  };
}

function buildRideBody(overrides = {}) {
  return {
    id: "ride_001",
    pickupId: "female_hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    pickupName: "Female Hostel",
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    ...overrides,
  };
}

function scheduledDateInLagos(timestampMs) {
  const date = new Date(timestampMs + 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function buildFutureScheduledRide({ minimumLeadMinutes = 70 } = {}) {
  const now = Date.now();
  const lagosNow = new Date(now + 60 * 60 * 1000);
  for (let dayOffset = 1; dayOffset <= 1; dayOffset += 1) {
    for (let minutes = 6 * 60 + 20; minutes <= 18 * 60; minutes += 20) {
      const departureAt =
        Date.UTC(
          lagosNow.getUTCFullYear(),
          lagosNow.getUTCMonth(),
          lagosNow.getUTCDate() + dayOffset,
          0,
          minutes
        ) -
        60 * 60 * 1000;
      if (departureAt - now < minimumLeadMinutes * 60_000) continue;
      const hour24 = Math.floor(minutes / 60);
      const minute = minutes % 60;
      const period = hour24 >= 12 ? "PM" : "AM";
      const hour12 = hour24 % 12 || 12;
      const scheduledTimeLabel = `${hour12}:${String(minute).padStart(2, "0")} ${period}`;
      return {
        scheduleType: "scheduled",
        scheduledDate: scheduledDateInLagos(departureAt),
        scheduledTimeLabel,
        scheduledDepartureAt: departureAt,
        latestArrivalAt: departureAt + 40 * 60_000,
        dispatchAt: departureAt - 60 * 60_000,
        scheduleGroupKey: `female_hostel:library:${departureAt}`,
      };
    }
  }
  throw new Error("No scheduled slot available in the configured booking horizon.");
}

function listOutboxEventTypes(dbPath, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        "SELECT eventType FROM outbox_events WHERE aggregateId = ? ORDER BY createdAt ASC, id ASC"
      )
      .all(aggregateId)
      .map((row) => row.eventType);
  } finally {
    db.close();
  }
}

function listDriverOfferCreatedEvents(dbPath, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT payloadJson, dedupeKey
           FROM outbox_events
          WHERE aggregateType = 'driver_offer'
            AND aggregateId = ?
            AND eventType = 'driver_offer.created'
          ORDER BY createdAt ASC, id ASC`
      )
      .all(aggregateId)
      .map((row) => ({
        payload:
          typeof row.payloadJson === "string"
            ? JSON.parse(row.payloadJson)
            : row.payloadJson,
        dedupeKey: row.dedupeKey,
      }));
  } finally {
    db.close();
  }
}

function countRideSearchStateRows(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare("SELECT COUNT(*) AS count FROM ride_search_state WHERE rideId = ?")
        .get(rideId)?.count ?? 0
    );
  } finally {
    db.close();
  }
}

function countRideRows(dbPath, rideId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare("SELECT COUNT(*) AS count FROM rides WHERE id = ?")
        .get(rideId)?.count ?? 0
    );
  } finally {
    db.close();
  }
}

function getScheduledDepartureCapacity(dbPath, scheduledDepartureAt) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare(
          `SELECT COALESCE(activeGroupCount, 0) AS activeGroupCount
             FROM scheduled_departure_capacity
            WHERE scheduledDepartureAt = ?`
        )
        .get(scheduledDepartureAt)?.activeGroupCount ?? 0
    );
  } finally {
    db.close();
  }
}

function listScheduledBatchGroups(dbPath, pickupId, destinationId, scheduledDepartureAt) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        `SELECT id, status, seatCount, seatCapacity, passengerCount
           FROM rides
          WHERE rideType = 'shared'
            AND scheduleType = 'scheduled'
            AND pickupId = ?
            AND destinationId = ?
            AND scheduledDepartureAt = ?
          ORDER BY createdAt ASC, updatedAt ASC`
      )
      .all(pickupId, destinationId, scheduledDepartureAt);
  } finally {
    db.close();
  }
}

test("getRideConfig prefers the configured departure fleet limit", async () => {
  const handler = rideController.getRideConfig({
    env: {
      SHARED_RIDE_SEAT_CAPACITY: "7",
      SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE: "4",
      SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH: "3",
      SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES: "45",
      SHARED_SCHEDULED_BOOKING_CUTOFF_BUFFER_MINUTES: "6",
    },
  });

  const response = await invokeHandler(handler);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body?.version, 2);
  assert.equal(response.body?.sharedRide?.seatCapacity, 7);
  assert.equal(response.body?.sharedScheduledRide?.maxDriversPerDeparture, 4);
  assert.equal(response.body?.sharedScheduledRide?.maxDriversPerBatch, 4);
  assert.equal(response.body?.sharedScheduledRide?.batchCapacity, 28);
  assert.equal(response.body?.sharedScheduledRide?.dispatchLeadMinutes, 45);
  assert.equal(response.body?.sharedScheduledRide?.bookingCutoffBufferMinutes, 6);
  assert.equal(response.body?.sharedScheduledRide?.intervalMinutes, 20);
});

test("getRideConfig falls back to the legacy shared scheduled batch env", async () => {
  const handler = rideController.getRideConfig({
    env: {
      SHARED_RIDE_SEAT_CAPACITY: "6",
      SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH: "3",
      SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES: "75",
    },
  });

  const response = await invokeHandler(handler);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body?.sharedRide?.seatCapacity, 6);
  assert.equal(response.body?.sharedScheduledRide?.maxDriversPerBatch, 3);
  assert.equal(response.body?.sharedScheduledRide?.batchCapacity, 18);
  assert.equal(response.body?.sharedScheduledRide?.dispatchLeadMinutes, 75);
  assert.equal(
    response.body?.sharedScheduledRide?.bookingCutoffBufferMinutes,
    5
  );
});

test("getRideConfig falls back to five shared ride seats", async () => {
  const handler = rideController.getRideConfig({ env: {} });

  const response = await invokeHandler(handler);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body?.sharedRide?.seatCapacity, 5);
  assert.equal(response.body?.sharedScheduledRide?.maxDriversPerBatch, 10);
  assert.equal(response.body?.sharedScheduledRide?.batchCapacity, 50);
  assert.equal(response.body?.sharedScheduledRide?.dispatchLeadMinutes, 60);
  assert.equal(
    response.body?.sharedScheduledRide?.bookingCutoffBufferMinutes,
    5
  );
});

test("createRideRequest rejects shared scheduled rides inside booking cutoff buffer", async () => {
  const originalNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 5, 4, 8, 20);
    const handler = rideController.createRideRequest({
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
    });
    const scheduledDepartureAt = Date.UTC(2026, 5, 4, 9, 20);

    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_cutoff_buffer",
        rideType: "shared",
        seatCount: 1,
        scheduleType: "scheduled",
        scheduledDate: "2026-06-04",
        scheduledTimeLabel: "10:20 AM",
        scheduledDepartureAt,
        latestArrivalAt: scheduledDepartureAt + 40 * 60 * 1000,
        dispatchAt: scheduledDepartureAt - 60 * 60 * 1000,
      }),
      user: { uid: "student_cutoff_buffer" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "SCHEDULED_CUTOFF_PASSED");
    assert.match(response.body?.error ?? "", /65 minutes before pickup/);
  } finally {
    Date.now = originalNow;
  }
});

test("createRideRequest is idempotent for the same student and ride id", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

    const first = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody(),
      user: { uid: "student_1" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.id, "ride_001");

    const second = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody(),
      user: { uid: "student_1" },
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.body?.rideId, "ride_001");

    const activeRide = await ctx.stores.rides.getLatestActiveRideByStudent("student_1", [
      "waiting",
      "accepted",
      "picked_up",
      "in_progress",
    ]);
    assert.ok(activeRide);
    assert.equal(activeRide.id, "ride_001");
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest rejects a second active ride for the same student", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

    const first = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_primary" }),
      user: { uid: "student_1" },
    });
    assert.equal(first.statusCode, 201);

    const second = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({
        id: "ride_secondary",
        pickupName: "Main Gate",
        destinationName: "Senate Building",
      }),
      user: { uid: "student_1" },
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.body?.code, "ACTIVE_RIDE_EXISTS");
    assert.equal(second.body?.ride?.rideId, "ride_primary");
  } finally {
    ctx.cleanup();
  }
});

test("private ride cancellation still works through generic status endpoint", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const updateHandler = rideController.updateRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "private_cancel_allowed" }),
      user: { uid: "student_private_cancel" },
    });
    assert.equal(created.statusCode, 201);

    const cancelled = await invokeHandler(updateHandler, {
      body: { rideId: "private_cancel_allowed", status: "cancelled" },
      user: { uid: "student_private_cancel" },
    });
    assert.equal(cancelled.statusCode, 200);

    const ride = await ctx.stores.rides.getRideById("private_cancel_allowed");
    assert.equal(ride?.status, "cancelled");
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest rejects shared seatCount above configured capacity", async () => {
  const previousCapacity = process.env.SHARED_RIDE_SEAT_CAPACITY;
  process.env.SHARED_RIDE_SEAT_CAPACITY = "3";
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);

    const response = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({
        id: "oversized_shared_ride",
        rideType: "shared",
        seatCount: 4,
      }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "INVALID_SHARED_SEAT_COUNT");
    assert.equal(response.body?.seatCapacity, 3);
  } finally {
    if (previousCapacity == null) {
      delete process.env.SHARED_RIDE_SEAT_CAPACITY;
    } else {
      process.env.SHARED_RIDE_SEAT_CAPACITY = previousCapacity;
    }
    ctx.cleanup();
  }
});

test("createRideRequest does not wait for initial driver notifications", async () => {
  const ctx = createTempSqliteStores();
  let notifyStarted = false;
  let notifyFinished = false;
  let releaseNotification;
  const notificationReleased = new Promise((resolve) => {
    releaseNotification = resolve;
  });

  try {
    const logger = createTestLogger();
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger,
      notificationService: {
        async notifyNearbyRidersNewRequest() {
          notifyStarted = true;
          await notificationReleased;
          notifyFinished = true;
          return { notifiedCount: 0, eligibleCount: 0 };
        },
      },
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: false,
        legacySideEffectsEnabled: true,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_fire_forget" }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(response.body?.id, "ride_fire_forget");
    assert.equal(notifyStarted, false);
    assert.equal(notifyFinished, false);

    releaseNotification();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(notifyStarted, true);
    assert.equal(notifyFinished, true);
  } finally {
    releaseNotification?.();
    ctx.cleanup();
  }
});

test("acceptRide yields exactly one winner when two drivers race for the same ride", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_race" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const [first, second] = await Promise.all([
      invokeHandler(handlers.acceptRide, {
        body: {
          rideId: "ride_race",
          driverId: "driver_a",
          driverName: "Driver A",
          driverPhone: "+2348011111111",
          vehicleInfo: "ABC-123",
          driverLat: 11.851,
          driverLng: 13.161,
        },
        user: { uid: "driver_a" },
      }),
      invokeHandler(handlers.acceptRide, {
        body: {
          rideId: "ride_race",
          driverId: "driver_b",
          driverName: "Driver B",
          driverPhone: "+2348022222222",
          vehicleInfo: "XYZ-987",
          driverLat: 11.852,
          driverLng: 13.162,
        },
        user: { uid: "driver_b" },
      }),
    ]);

    const winners = [first, second].filter((result) => result.statusCode === 200);
    const losers = [first, second].filter((result) => result.statusCode === 409);

    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].body?.error, "Ride already accepted or no longer available.");

    const stored = await ctx.stores.rides.getRideById("ride_race");
    assert.ok(stored);
    assert.equal(stored.status, "accepted");
    assert.ok(stored.driverId === "driver_a" || stored.driverId === "driver_b");
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide calculates fare from stored route fare plus driver pickup surcharge", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_priced" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_priced",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.851,
        driverLng: 13.161,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.routeBaseFareNaira, 1800);
    assert.ok(accepted.body?.driverToPickupMeters > 200);
    assert.ok(accepted.body?.driverToPickupMeters < 300);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
    assert.equal(accepted.body?.fareMessage, null);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide stores estimated route distance and charges proportional pickup surcharge after 500m", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({
        id: "ride_pickup_surcharge",
        pickupLat: 0,
        pickupLng: 0,
        destLat: 0,
        destLng: 0.02,
      }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_pickup_surcharge",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 0,
        driverLng: 0.01,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.routeBaseFareNaira, 1800);
    assert.ok(accepted.body?.driverToPickupMeters > 1600);
    assert.ok(accepted.body?.driverToPickupMeters < 1700);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 160);
    assert.equal(accepted.body?.fareNaira, 1960);
    assert.equal(accepted.body?.fareMessage, null);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide falls back to manual pricing when route fare is missing", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_manual_price" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_manual_price",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.90,
        driverLng: 13.20,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.fareNaira, null);
    assert.equal(accepted.body?.fareMessage, "Please call driver for pricing");
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide prefers fresher client coordinates over older stored driver location", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: now,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.90,
      lng: 13.20,
      sampledAt: now - 15000,
      updatedAt: now - 14000,
      available: true,
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_fresh_client" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_fresh_client",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.851,
        driverLng: 13.161,
        driverSampledAtMs: now,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide keeps newer stored coordinates when client coordinates are older", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: now,
    });
    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.851,
      lng: 13.161,
      sampledAt: now,
      updatedAt: now,
      available: true,
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_fresh_server" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_fresh_server",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
        driverLat: 11.90,
        driverLng: 13.20,
        driverSampledAtMs: now - 20000,
      },
      user: { uid: "driver_1" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.driverPickupSurchargeNaira, 0);
    assert.equal(accepted.body?.fareNaira, 1800);
  } finally {
    ctx.cleanup();
  }
});


test("getCurrentDriverAcceptedRides returns all accepted rides for a driver in recency order", async () => {
  const ctx = createTempSqliteStores();
  const now = Date.now();

  try {
    const handlers = createRideHandlers(ctx.stores);

    await ctx.stores.rides.insertRide({
      ...buildRideBody({ id: "ride_driver_old" }),
      status: "waiting",
      createdAt: now - 5000,
      updatedAt: now - 5000,
    });
    await ctx.stores.rides.insertRide({
      ...buildRideBody({ id: "ride_driver_new" }),
      status: "waiting",
      createdAt: now - 4000,
      updatedAt: now - 4000,
    });
    await ctx.stores.rides.insertRide({
      ...buildRideBody({ id: "ride_other_driver" }),
      status: "waiting",
      createdAt: now - 3000,
      updatedAt: now - 3000,
    });

    await ctx.stores.rides.acceptRide({
      rideId: "ride_driver_old",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: now - 2000,
    });
    await ctx.stores.rides.acceptRide({
      rideId: "ride_driver_new",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: now - 1500,
    });
    await ctx.stores.rides.updateRideStatus({
      rideId: "ride_driver_new",
      status: "picked_up",
      updatedAt: now - 1000,
    });
    await ctx.stores.rides.acceptRide({
      rideId: "ride_other_driver",
      driverId: "driver_2",
      driverName: "Driver Two",
      driverPhone: "+2348022222222",
      vehicleInfo: "XYZ-789",
      updatedAt: now - 500,
    });

    const response = await invokeHandler(handlers.getCurrentDriverAcceptedRides, {
      user: { uid: "driver_1" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.rides.length, 2);
    assert.equal(response.body?.rides[0].rideId, "ride_driver_new");
    assert.equal(response.body?.rides[1].rideId, "ride_driver_old");
    assert.equal(response.body?.rides[0].driverId, "driver_1");
    assert.equal(response.body?.rides[0].status, "picked_up");
    assert.equal(response.body?.rides[1].status, "accepted");
  } finally {
    ctx.cleanup();
  }
});test("getRideStatus hides fare while waiting and reveals manual pricing after acceptance", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_visibility" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const waiting = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_visibility" },
      user: { uid: "student_1" },
    });
    assert.equal(waiting.statusCode, 200);
    assert.equal(waiting.body?.fareNaira, null);
    assert.equal(waiting.body?.fareMessage, null);

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_visibility",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
      },
      user: { uid: "driver_1" },
    });
    assert.equal(accepted.statusCode, 200);

    const afterAcceptance = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_visibility" },
      user: { uid: "student_1" },
    });
    assert.equal(afterAcceptance.statusCode, 200);
    assert.equal(afterAcceptance.body?.fareNaira, null);
    assert.equal(afterAcceptance.body?.fareMessage, "Please call driver for pricing");
  } finally {
    ctx.cleanup();
  }
});

test("getRideStatus includes the assigned driver's latest location after acceptance", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores);
    const now = Date.now();
    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_driver_location_snapshot" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_1",
      lat: 11.851,
      lng: 13.161,
      sampledAt: now - 5000,
      updatedAt: now - 4000,
      available: true,
    });

    const accepted = await invokeHandler(handlers.acceptRide, {
      body: {
        rideId: "ride_driver_location_snapshot",
        driverId: "driver_1",
        driverName: "Driver One",
        driverPhone: "+2348011111111",
        vehicleInfo: "ABC-123",
      },
      user: { uid: "driver_1" },
    });
    assert.equal(accepted.statusCode, 200);

    const afterAcceptance = await invokeHandler(handlers.getRideStatus, {
      params: { rideId: "ride_driver_location_snapshot" },
      user: { uid: "student_1" },
    });
    assert.equal(afterAcceptance.statusCode, 200);
    assert.equal(afterAcceptance.body?.driverLocation?.driverId, "driver_1");
    assert.equal(afterAcceptance.body?.driverLocation?.lat, 11.851);
    assert.equal(afterAcceptance.body?.driverLocation?.lng, 13.161);
    assert.equal(afterAcceptance.body?.driverLocation?.sampledAt, now - 5000);
    assert.equal(afterAcceptance.body?.driverLocation?.updatedAt, now - 4000);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest in worker-primary mode suppresses legacy fanout and enqueues ride.requested", async () => {
  const ctx = createTempSqliteStores();
  let legacyNotificationCalls = 0;

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: {
        async notifyNearbyRidersNewRequest() {
          legacyNotificationCalls += 1;
        },
      },
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_worker_primary_create" }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(legacyNotificationCalls, 0);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "ride_worker_primary_create"), [
      "ride.requested",
    ]);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest in worker-primary mode relies on workflow active-ride enforcement", async () => {
  const ctx = createTempSqliteStores();
  let activeRideLookupCalls = 0;
  const originalActiveRideLookup = ctx.stores.rides.getLatestActiveRideByStudent;
  ctx.stores.rides.getLatestActiveRideByStudent = async (...args) => {
    activeRideLookupCalls += 1;
    return originalActiveRideLookup.apply(ctx.stores.rides, args);
  };

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_no_controller_active_precheck" }),
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(response.body?.id, "ride_no_controller_active_precheck");
    assert.equal(activeRideLookupCalls, 0);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest retries shared_route_busy before returning success", async () => {
  const ctx = createTempSqliteStores();
  let workflowCalls = 0;
  const retrySleeps = [];

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: {
        rides: {
          async createRideRequest() {
            workflowCalls += 1;
            if (workflowCalls <= 2) {
              return { ok: false, reason: "shared_route_busy", rideId: "shared_retry_success" };
            }
            return { ok: true, rideId: "shared_retry_success", status: "waiting_for_match" };
          },
        },
      },
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      sharedRouteBusyRetryDelays: [125, 375, 900, 1600],
      sharedRouteBusyRetrySleep: async (delayMs) => {
        retrySleeps.push(delayMs);
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "shared_retry_success",
        rideType: "shared",
        seatCount: 1,
      }),
      user: { uid: "student_retry_success" },
    });

    assert.equal(response.statusCode, 201);
    assert.equal(workflowCalls, 3);
    assert.deepEqual(retrySleeps, [125, 375]);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest returns SHARED_ROUTE_BUSY after backend retry budget is exhausted", async () => {
  const ctx = createTempSqliteStores();
  let workflowCalls = 0;
  const retrySleeps = [];

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: {
        rides: {
          async createRideRequest() {
            workflowCalls += 1;
            return { ok: false, reason: "shared_route_busy", rideId: "shared_retry_exhausted" };
          },
        },
      },
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      sharedRouteBusyRetryDelays: [100, 250, 600, 1200],
      sharedRouteBusyRetrySleep: async (delayMs) => {
        retrySleeps.push(delayMs);
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "shared_retry_exhausted",
        rideType: "shared",
        seatCount: 1,
      }),
      user: { uid: "student_retry_exhausted" },
    });

    assert.equal(response.statusCode, 503);
    assert.equal(response.body?.code, "SHARED_ROUTE_BUSY");
    assert.equal(workflowCalls, 5);
    assert.deepEqual(retrySleeps, [100, 250, 600, 1200]);
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest does not retry active ride or duplicate ride workflow failures", async () => {
  const ctx = createTempSqliteStores();
  const reasons = ["active_ride_exists", "duplicate_ride_id"];

  try {
    for (const reason of reasons) {
      let workflowCalls = 0;
      const handler = rideController.createRideRequest({
        rides: ctx.stores.rides,
        workflow: {
          rides: {
            async createRideRequest() {
              workflowCalls += 1;
              return { ok: false, reason, rideId: `shared_${reason}` };
            },
          },
        },
        entitlements: ctx.stores.entitlements,
        subscriptions: ctx.stores.subscriptions,
        logger: createTestLogger(),
        notificationService: createTestNotificationService(),
        driverLocations: ctx.stores.driverLocations,
        rideNotifications: ctx.stores.rideNotifications,
        fcmTokens: ctx.stores.fcmTokens,
        hybridFlags: {
          outboxWriteEnabled: true,
          legacySideEffectsEnabled: false,
        },
        sharedRouteBusyRetryDelays: [100, 250, 600, 1200],
        sharedRouteBusyRetrySleep: async () => {
          throw new Error("unexpected retry");
        },
      });

      const response = await invokeHandler(handler, {
        body: buildRideBody({
          id: `shared_${reason}`,
          rideType: "shared",
          seatCount: 1,
        }),
        user: { uid: `student_${reason}` },
      });

      assert.equal(response.statusCode, 409);
      assert.equal(workflowCalls, 1);
    }
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest logs structured workflow errors when ride creation fails unexpectedly", async () => {
  const ctx = createTempSqliteStores();
  const loggedErrors = [];

  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: {
        rides: {
          async createRideRequest() {
            throw {
              message: "function api.create_ride_request(text, text) does not exist",
              code: "42883",
              details: "No function matches the given name and argument types.",
              hint: "Check the function signature and migration state.",
              status: 400,
            };
          },
        },
      },
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: {
        info() {},
        debug() {},
        warn() {},
        error(payload) {
          loggedErrors.push(payload);
        },
      },
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "ride_logging_failure",
        rideType: "shared",
        seatCount: 1,
      }),
      user: { uid: "student_logging_failure" },
    });

    assert.equal(response.statusCode, 500);
    assert.equal(response.body?.error, "Failed to create ride.");
    const failureLog = loggedErrors.find((payload) => payload.event === "ride_create_failed");
    assert.ok(failureLog);
    assert.deepEqual(failureLog, {
      event: "ride_create_failed",
      rideId: "ride_logging_failure",
      studentId: "student_logging_failure",
      operation: "create_ride_request",
      workflow: "hybrid",
      errorMessage: "function api.create_ride_request(text, text) does not exist",
      errorCode: "42883",
      errorDetails: "No function matches the given name and argument types.",
      errorHint: "Check the function signature and migration state.",
      errorStatus: 400,
      errorName: null,
      errorStack: null,
      errorRaw:
        '{"message":"function api.create_ride_request(text, text) does not exist","code":"42883","details":"No function matches the given name and argument types.","hint":"Check the function signature and migration state.","status":400}',
      formattedError:
        "function api.create_ride_request(text, text) does not exist | 42883 | No function matches the given name and argument types. | Check the function signature and migration state.",
    });
  } finally {
    ctx.cleanup();
  }
});

test("shared ride requests wait for exact-route seat match before dispatch", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const first = await invokeHandler(handler, {
      body: buildRideBody({
        id: "shared_group",
        rideType: "shared",
        seatCount: 3,
      }),
      user: { uid: "student_a" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.status, "waiting_for_match");
    assert.equal(first.body?.rideType, "shared");
    assert.equal(first.body?.seatCount, 3);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "shared_group"), []);

    const second = await invokeHandler(handler, {
      body: buildRideBody({
        id: "shared_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
      }),
      user: { uid: "student_b" },
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.body?.id, "shared_group");
    assert.equal(second.body?.status, "waiting");
    assert.equal(second.body?.seatCount, 5);
    assert.equal(second.body?.passengerCount, 2);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "shared_group"), [
      "ride.requested",
    ]);
  } finally {
    ctx.cleanup();
  }
});

test("shared scheduled ride requests confirm full pools without dispatching immediately", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const schedule = buildFutureScheduledRide();


    const first = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_group",
        rideType: "shared",
        seatCount: 3,
        ...schedule,
      }),
      user: { uid: "student_scheduled_a" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.status, "waiting_for_match");
    assert.equal(first.body?.scheduleType, "scheduled");
    assert.equal(first.body?.scheduledDepartureAt, schedule.scheduledDepartureAt);

    const second = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_scheduled_b" },
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.body?.id, "scheduled_group");
    assert.equal(second.body?.status, "scheduled_confirmed");
    assert.equal(second.body?.seatCount, 5);
    assert.equal(second.body?.passengerCount, 2);
    assert.equal(second.body?.dispatchAt, schedule.dispatchAt);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "scheduled_group"), [
      "ride.status_changed",
    ]);
    assert.equal(countRideSearchStateRows(ctx.dbPath, "scheduled_group"), 0);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled shared rides accept only after dispatch opens waiting state", async () => {
  const ctx = createTempSqliteStores();
  try {
    const logger = createTestLogger();
    const notificationService = createTestNotificationService();
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger,
      notificationService,
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger,
      notificationService,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const schedule = buildFutureScheduledRide({ minimumLeadMinutes: 66 });
    const { dispatchAt, scheduledDepartureAt } = schedule;

    const first = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_accept_pool",
        rideType: "shared",
        seatCount: 3,
        ...schedule,
      }),
      user: { uid: "student_scheduled_accept_a" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.status, "waiting_for_match");

    const second = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_accept_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_scheduled_accept_b" },
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.body?.id, "scheduled_accept_pool");
    assert.equal(second.body?.status, "scheduled_confirmed");

    const earlyAccept = await invokeHandler(acceptHandler, {
      body: {
        rideId: "scheduled_accept_pool",
        driverId: "driver_early",
        driverName: "Driver Early",
        driverPhone: "+2348011111111",
        vehicleInfo: "EARLY-1",
        driverLat: 11.851,
        driverLng: 13.161,
      },
      user: { uid: "driver_early" },
    });
    assert.equal(earlyAccept.statusCode, 409);
    assert.equal(earlyAccept.body?.status, "scheduled_confirmed");

    const dispatch = await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: dispatchAt,
      limit: 10,
      stepMeters: 1000,
      maxMeters: 13000,
      stepIntervalMs: 25_000,
    });
    assert.equal(dispatch.dispatchedCount, 1);

    const dispatchedRide = await ctx.stores.rides.getRideById(
      "scheduled_accept_pool"
    );
    await ctx.stores.workflow.rideSearchState.applyDispatch({
      rideId: "scheduled_accept_pool",
      currentStep: 1,
      currentRadiusMeters: 1000,
      nextExpansionAt: dispatchAt + 25_000,
      updatedAt: dispatchAt + 1,
      offers: [
        {
          driverId: "driver_winner",
          searchStep: 1,
          distanceMeters: 200,
          pickupName: dispatchedRide.pickupName,
          pickupLat: dispatchedRide.pickupLat,
          pickupLng: dispatchedRide.pickupLng,
          destinationName: dispatchedRide.destinationName,
          destLat: dispatchedRide.destLat,
          destLng: dispatchedRide.destLng,
          scheduledTimeLabel: dispatchedRide.scheduledTimeLabel,
          rideType: dispatchedRide.rideType,
          seatCount: dispatchedRide.seatCount,
          passengerCount: dispatchedRide.passengerCount,
          seatCapacity: dispatchedRide.seatCapacity,
          scheduleType: dispatchedRide.scheduleType,
          scheduledDate: dispatchedRide.scheduledDate,
          scheduledDepartureAt: dispatchedRide.scheduledDepartureAt,
          latestArrivalAt: dispatchedRide.latestArrivalAt,
          dispatchAt: dispatchedRide.dispatchAt,
          scheduleGroupKey: dispatchedRide.scheduleGroupKey,
        },
        {
          driverId: "driver_loser",
          searchStep: 1,
          distanceMeters: 250,
          pickupName: dispatchedRide.pickupName,
          pickupLat: dispatchedRide.pickupLat,
          pickupLng: dispatchedRide.pickupLng,
          destinationName: dispatchedRide.destinationName,
          destLat: dispatchedRide.destLat,
          destLng: dispatchedRide.destLng,
          scheduledTimeLabel: dispatchedRide.scheduledTimeLabel,
          rideType: dispatchedRide.rideType,
          seatCount: dispatchedRide.seatCount,
          passengerCount: dispatchedRide.passengerCount,
          seatCapacity: dispatchedRide.seatCapacity,
          scheduleType: dispatchedRide.scheduleType,
          scheduledDate: dispatchedRide.scheduledDate,
          scheduledDepartureAt: dispatchedRide.scheduledDepartureAt,
          latestArrivalAt: dispatchedRide.latestArrivalAt,
          dispatchAt: dispatchedRide.dispatchAt,
          scheduleGroupKey: dispatchedRide.scheduleGroupKey,
        },
      ],
    });

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "scheduled_accept_pool",
        driverId: "driver_winner",
        driverName: "Driver Winner",
        driverPhone: "+2348022222222",
        vehicleInfo: "WIN-123",
        driverLat: 11.851,
        driverLng: 13.161,
      },
      user: { uid: "driver_winner" },
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.status, "accepted");
    assert.equal(accepted.body?.scheduleType, "scheduled");
    assert.equal(accepted.body?.scheduledTimeLabel, schedule.scheduledTimeLabel);
    assert.equal(accepted.body?.scheduledDate, schedule.scheduledDate);
    assert.equal(
      accepted.body?.scheduledDepartureAt,
      schedule.scheduledDepartureAt
    );
    assert.equal(accepted.body?.dispatchAt, schedule.dispatchAt);
    assert.equal(accepted.body?.seatCount, 5);
    assert.equal(accepted.body?.passengerCount, 2);
    assert.equal(accepted.body?.passengers?.length, 2);
    assert.equal(accepted.body?.routeBaseFareNaira, 1800);
    assert.equal(accepted.body?.fareNaira, 1800);

    const stored = await ctx.stores.rides.getRideById("scheduled_accept_pool");
    assert.equal(stored.status, "accepted");
    assert.equal(stored.driverId, "driver_winner");

    const offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "scheduled_accept_pool"
    );
    assert.equal(
      offers.find((offer) => offer.driverId === "driver_winner")?.status,
      "accepted"
    );
    assert.equal(
      offers.find((offer) => offer.driverId === "driver_loser")?.status,
      "withdrawn"
    );

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "scheduled_accept_pool"
    );
    assert.equal(searchState.status, "matched");
    assert.equal(searchState.nextExpansionAt, null);
  } finally {
    ctx.cleanup();
  }
});

test("shared scheduled batches create groups up to the configured tricycle limit", async () => {
  const ctx = createTempSqliteStores();
  const originalMaxDrivers = process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH;
  process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH = "2";
  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const schedule = buildFutureScheduledRide();


    const first = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_batch_pool_a",
        rideType: "shared",
        seatCount: 4,
        ...schedule,
      }),
      user: { uid: "student_batch_a" },
    });
    assert.equal(first.statusCode, 201);
    assert.equal(first.body?.id, "scheduled_batch_pool_a");
    assert.equal(first.body?.status, "waiting_for_match");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      1
    );

    const second = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_batch_pool_b",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_batch_b" },
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.body?.id, "scheduled_batch_pool_b");
    assert.equal(second.body?.status, "waiting_for_match");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );

    const joiner = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_batch_joiner",
        rideType: "shared",
        seatCount: 1,
        studentName: "Dayo",
        studentPhone: "+2348333333333",
        ...schedule,
      }),
      user: { uid: "student_batch_joiner" },
    });
    assert.equal(joiner.statusCode, 201);
    assert.equal(joiner.body?.id, "scheduled_batch_pool_a");
    assert.equal(joiner.body?.status, "scheduled_confirmed");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );
    assert.deepEqual(
      listScheduledBatchGroups(
        ctx.dbPath,
        "female_hostel",
        "library",
        schedule.scheduledDepartureAt
      ).map((group) => ({
        id: group.id,
        status: group.status,
        seatCount: group.seatCount,
      })),
      [
        { id: "scheduled_batch_pool_a", status: "scheduled_confirmed", seatCount: 5 },
        { id: "scheduled_batch_pool_b", status: "waiting_for_match", seatCount: 2 },
      ]
    );

    const overflow = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_batch_overflow",
        rideType: "shared",
        seatCount: 4,
        studentName: "Chidi",
        studentPhone: "+2348222222222",
        ...schedule,
      }),
      user: { uid: "student_batch_overflow" },
    });
    assert.equal(overflow.statusCode, 409);
    assert.equal(overflow.body?.code, "SCHEDULED_BATCH_FULL");
    assert.equal(overflow.body?.batchCapacity, 10);
    assert.equal(overflow.body?.bookedSeats, 7);
    assert.equal(overflow.body?.requestedSeats, 4);
    assert.deepEqual(
      overflow.body?.alternatives?.map((alternative) => alternative.scheduledTimeLabel),
      ["6:40 AM", "7:00 AM", "7:20 AM"]
    );
    assert.equal(overflow.body?.alternatives?.[0]?.availableSeats, 5);
    assert.equal(overflow.body?.alternatives?.[0]?.scheduledDate, schedule.scheduledDate);
    assert.equal(countRideRows(ctx.dbPath, "scheduled_batch_overflow"), 0);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "scheduled_batch_overflow"), []);

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: "scheduled_batch_pool_b",
      studentId: "student_batch_b",
      updatedAt: Date.now(),
      cancelledAt: Date.now(),
    });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      1
    );

    const afterCancel = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_batch_after_cancel",
        rideType: "shared",
        seatCount: 4,
        studentName: "Emeka",
        studentPhone: "+2348444444444",
        ...schedule,
      }),
      user: { uid: "student_batch_after_cancel" },
    });
    assert.equal(afterCancel.statusCode, 201);
    assert.equal(afterCancel.body?.id, "scheduled_batch_after_cancel");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );
  } finally {
    if (originalMaxDrivers == null) {
      delete process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH;
    } else {
      process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH = originalMaxDrivers;
    }
    ctx.cleanup();
  }
});

test("shared scheduled fleet limit is enforced across different batches at one departure time", async () => {
  const ctx = createTempSqliteStores();
  const originalDepartureLimit = process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE;
  const originalBatchLimit = process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH;
  process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE = "2";
  delete process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH;
  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const schedule = buildFutureScheduledRide();


    const firstBatch = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_departure_route_a",
        rideType: "shared",
        seatCount: 4,
        ...schedule,
      }),
      user: { uid: "student_departure_route_a" },
    });
    assert.equal(firstBatch.statusCode, 201);
    assert.equal(firstBatch.body?.id, "scheduled_departure_route_a");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      1
    );

    const secondBatch = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_departure_route_b",
        pickupId: "gate_7",
        pickupName: "Gate 7",
        pickupLat: 11.855,
        pickupLng: 13.152,
        destinationId: "engineering",
        destinationName: "Engineering",
        destLat: 11.864,
        destLng: 13.181,
        rideType: "shared",
        seatCount: 4,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_departure_route_b" },
    });
    assert.equal(secondBatch.statusCode, 201);
    assert.equal(secondBatch.body?.id, "scheduled_departure_route_b");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );

    const joinExistingBatch = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_departure_route_a_joiner",
        rideType: "shared",
        seatCount: 1,
        studentName: "Chidi",
        studentPhone: "+2348222222222",
        ...schedule,
      }),
      user: { uid: "student_departure_route_a_joiner" },
    });
    assert.equal(joinExistingBatch.statusCode, 201);
    assert.equal(joinExistingBatch.body?.id, "scheduled_departure_route_a");
    assert.equal(joinExistingBatch.body?.status, "scheduled_confirmed");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );

    const blockedThirdBatch = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_departure_route_c",
        pickupId: "hostel_gate",
        pickupName: "Hostel Gate",
        pickupLat: 11.845,
        pickupLng: 13.149,
        destinationId: "law_faculty",
        destinationName: "Law",
        destLat: 11.871,
        destLng: 13.189,
        rideType: "shared",
        seatCount: 1,
        studentName: "Dayo",
        studentPhone: "+2348333333333",
        ...schedule,
      }),
      user: { uid: "student_departure_route_c" },
    });
    assert.equal(blockedThirdBatch.statusCode, 409);
    assert.equal(blockedThirdBatch.body?.code, "SCHEDULED_BATCH_FULL");
    assert.equal(blockedThirdBatch.body?.requestedSeats, 1);
    assert.deepEqual(
      blockedThirdBatch.body?.alternatives?.map((alternative) => alternative.scheduledTimeLabel),
      ["6:40 AM", "7:00 AM", "7:20 AM"]
    );
    assert.equal(countRideRows(ctx.dbPath, "scheduled_departure_route_c"), 0);
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );

    const cancelled = await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: "scheduled_departure_route_b",
      studentId: "student_departure_route_b",
      updatedAt: Date.now(),
      cancelledAt: Date.now(),
    });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      1
    );

    const freedThirdBatch = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_departure_route_c_after_cancel",
        pickupId: "hostel_gate",
        pickupName: "Hostel Gate",
        pickupLat: 11.845,
        pickupLng: 13.149,
        destinationId: "law_faculty",
        destinationName: "Law",
        destLat: 11.871,
        destLng: 13.189,
        rideType: "shared",
        seatCount: 1,
        studentName: "Emeka",
        studentPhone: "+2348444444444",
        ...schedule,
      }),
      user: { uid: "student_departure_route_c_after_cancel" },
    });
    assert.equal(freedThirdBatch.statusCode, 201);
    assert.equal(freedThirdBatch.body?.id, "scheduled_departure_route_c_after_cancel");
    assert.equal(
      getScheduledDepartureCapacity(ctx.dbPath, schedule.scheduledDepartureAt),
      2
    );
  } finally {
    if (originalDepartureLimit == null) {
      delete process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE;
    } else {
      process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE = originalDepartureLimit;
    }
    if (originalBatchLimit == null) {
      delete process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH;
    } else {
      process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH = originalBatchLimit;
    }
    ctx.cleanup();
  }
});

test("scheduled private ride requests are rejected without dispatch side effects", async () => {
  const ctx = createTempSqliteStores();
  try {
    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_private",
        rideType: "private",
        scheduleType: "scheduled",
        scheduledDate: "2026-06-04",
        scheduledTimeLabel: "6:20 AM",
        scheduledDepartureAt: 1_780_548_000_000,
        latestArrivalAt: 1_780_550_400_000,
        dispatchAt: 1_780_544_400_000,
      }),
      user: { uid: "student_scheduled_private" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "INVALID_SCHEDULED_PRIVATE_RIDE");
    assert.equal(countRideRows(ctx.dbPath, "scheduled_private"), 0);
    assert.equal(countRideSearchStateRows(ctx.dbPath, "scheduled_private"), 0);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "scheduled_private"), []);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled shared ride requests are rejected after dispatch cutoff", async () => {
  const ctx = createTempSqliteStores();
  const originalNow = Date.now;
  try {
    const schedule = buildFutureScheduledRide();
    Date.now = () => schedule.dispatchAt;    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cutoff_closed",
        rideType: "shared",
        seatCount: 1,
        ...schedule,
      }),
      user: { uid: "student_dispatch_cutoff_closed" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "SCHEDULED_CUTOFF_PASSED");
    assert.equal(countRideRows(ctx.dbPath, "scheduled_dispatch_cutoff_closed"), 0);
    assert.deepEqual(listOutboxEventTypes(ctx.dbPath, "scheduled_dispatch_cutoff_closed"), []);
  } finally {
    Date.now = originalNow;
    ctx.cleanup();
  }
});

test("scheduled shared ride requests are rejected at the exact booking cutoff", async () => {
  const ctx = createTempSqliteStores();
  const originalNow = Date.now;
  try {
    const schedule = buildFutureScheduledRide();
    Date.now = () => schedule.dispatchAt - 5 * 60_000;    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cutoff_exact",
        rideType: "shared",
        seatCount: 1,
        ...schedule,
      }),
      user: { uid: "student_dispatch_cutoff_exact" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "SCHEDULED_CUTOFF_PASSED");
    assert.equal(countRideRows(ctx.dbPath, "scheduled_dispatch_cutoff_exact"), 0);
  } finally {
    Date.now = originalNow;
    ctx.cleanup();
  }
});

test("scheduled shared ride creation rejects a tampered client dispatchAt", async () => {
  const ctx = createTempSqliteStores();
  try {
    const schedule = buildFutureScheduledRide();    const handler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const response = await invokeHandler(handler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cutoff_recomputed",
        rideType: "shared",
        seatCount: 1,
        ...schedule,
        dispatchAt: 1,
      }),
      user: { uid: "student_dispatch_cutoff_recomputed" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "INVALID_SCHEDULED_RIDE_POLICY");
    assert.equal(countRideRows(ctx.dbPath, "scheduled_dispatch_cutoff_recomputed"), 0);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled confirmed shared seats can be cancelled but not switched to private", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const cancelHandler = rideController.cancelSharedSeat({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });
    const switchHandler = rideController.switchSharedSeatToPrivate({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });
    const schedule = buildFutureScheduledRide();


    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "scheduled_cancel_group",
            rideType: "shared",
            seatCount: 3,
            ...schedule,
          }),
          user: { uid: "student_scheduled_cancel_a" },
        })
      ).statusCode,
      201
    );
    const confirmed = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_cancel_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_scheduled_cancel_b" },
    });
    assert.equal(confirmed.statusCode, 201);
    assert.equal(confirmed.body?.status, "scheduled_confirmed");

    const switched = await invokeHandler(switchHandler, {
      params: { rideId: "scheduled_cancel_group" },
      user: { uid: "student_scheduled_cancel_b" },
    });
    assert.equal(switched.statusCode, 409);
    assert.equal(switched.body?.reason, "not_switchable");

    const cancelled = await invokeHandler(cancelHandler, {
      params: { rideId: "scheduled_cancel_group" },
      user: { uid: "student_scheduled_cancel_b" },
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.body?.ride?.status, "cancelled");
    assert.equal(cancelled.body?.ride?.studentStatusDetail, "cancelled");
    assert.equal(cancelled.body?.groupRide?.status, "waiting_for_match");
    assert.equal(cancelled.body?.groupRide?.seatCount, 3);
    assert.equal(cancelled.body?.groupRide?.passengerCount, 1);

    const privateAfterCancel = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "private_after_scheduled_cancel",
        pickupName: "Gate",
        destinationName: "Senate",
      }),
      user: { uid: "student_scheduled_cancel_b" },
    });
    assert.equal(privateAfterCancel.statusCode, 201);
    assert.equal(privateAfterCancel.body?.id, "private_after_scheduled_cancel");
  } finally {
    ctx.cleanup();
  }
});

test("scheduled shared seats can be cancelled after dispatch starts without cancelling the whole ride", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const cancelHandler = rideController.cancelSharedSeat({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });
    const schedule = buildFutureScheduledRide();


    await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cancel_group",
        rideType: "shared",
        seatCount: 3,
        ...schedule,
      }),
      user: { uid: "student_dispatch_cancel_a" },
    });
    const confirmed = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cancel_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_dispatch_cancel_b" },
    });
    assert.equal(confirmed.statusCode, 201);
    assert.equal(confirmed.body?.status, "scheduled_confirmed");

    const dispatch = await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: schedule.dispatchAt,
      limit: 10,
      stepMeters: 1000,
      maxMeters: 13000,
      stepIntervalMs: 25_000,
    });
    assert.equal(dispatch.dispatchedCount, 1);

    const dispatchedRide = await ctx.stores.rides.getRideById(
      "scheduled_dispatch_cancel_group"
    );
    await ctx.stores.workflow.rideSearchState.applyDispatch({
      rideId: "scheduled_dispatch_cancel_group",
      currentStep: 1,
      currentRadiusMeters: 1000,
      nextExpansionAt: schedule.dispatchAt + 25_000,
      updatedAt: schedule.dispatchAt + 1,
      offers: [
        {
          driverId: "driver_pending_refresh",
          searchStep: 1,
          distanceMeters: 200,
          pickupName: dispatchedRide.pickupName,
          pickupLat: dispatchedRide.pickupLat,
          pickupLng: dispatchedRide.pickupLng,
          destinationName: dispatchedRide.destinationName,
          destLat: dispatchedRide.destLat,
          destLng: dispatchedRide.destLng,
          scheduledTimeLabel: dispatchedRide.scheduledTimeLabel,
          rideType: dispatchedRide.rideType,
          seatCount: dispatchedRide.seatCount,
          passengerCount: dispatchedRide.passengerCount,
          seatCapacity: dispatchedRide.seatCapacity,
          scheduleType: dispatchedRide.scheduleType,
          scheduledDate: dispatchedRide.scheduledDate,
          scheduledDepartureAt: dispatchedRide.scheduledDepartureAt,
          latestArrivalAt: dispatchedRide.latestArrivalAt,
          dispatchAt: dispatchedRide.dispatchAt,
          scheduleGroupKey: dispatchedRide.scheduleGroupKey,
        },
      ],
    });

    let offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "scheduled_dispatch_cancel_group"
    );
    assert.equal(offers.length, 1);
    assert.equal(offers[0]?.seatCount, 5);
    assert.equal(offers[0]?.passengerCount, 2);
    const pendingOfferId = offers[0]?.id;
    assert.equal(
      listDriverOfferCreatedEvents(ctx.dbPath, pendingOfferId).length,
      1
    );

    const cancelled = await invokeHandler(cancelHandler, {
      params: { rideId: "scheduled_dispatch_cancel_group" },
      user: { uid: "student_dispatch_cancel_b" },
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.body?.ride?.status, "cancelled");
    assert.equal(cancelled.body?.ride?.studentStatusDetail, "cancelled");
    assert.equal(cancelled.body?.groupRide?.status, "waiting");
    assert.equal(cancelled.body?.groupRide?.seatCount, 3);
    assert.equal(cancelled.body?.groupRide?.passengerCount, 1);

    const ride = await ctx.stores.rides.getRideById("scheduled_dispatch_cancel_group");
    assert.equal(ride?.status, "waiting");

    offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "scheduled_dispatch_cancel_group"
    );
    assert.equal(offers[0]?.status, "pending");
    assert.equal(offers[0]?.seatCount, 3);
    assert.equal(offers[0]?.passengerCount, 1);
    let offerEvents = listDriverOfferCreatedEvents(ctx.dbPath, pendingOfferId);
    assert.equal(offerEvents.length, 2);
    let refreshEvents = offerEvents.filter((event) =>
      event.dedupeKey.includes(":refresh:")
    );
    assert.equal(refreshEvents.length, 1);
    assert.equal(typeof refreshEvents[0]?.payload?.refreshedAt, "number");
    assert.match(
      refreshEvents[0]?.payload?.refreshKey,
      /^shared_cancel_seat:student_dispatch_cancel_b:/
    );
    assert.match(
      refreshEvents[0]?.dedupeKey,
      /:refresh:shared_cancel_seat:student_dispatch_cancel_b:/
    );

    const activePassengers = await ctx.stores.ridePassengers.listActiveByRideId(
      "scheduled_dispatch_cancel_group"
    );
    assert.equal(activePassengers.length, 1);
    assert.equal(activePassengers[0]?.studentId, "student_dispatch_cancel_a");

    const replacement = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_dispatch_cancel_replacement",
        rideType: "shared",
        seatCount: 2,
        studentName: "Chika",
        studentPhone: "+2348222222222",
        ...schedule,
      }),
      user: { uid: "student_dispatch_cancel_c" },
    });
    assert.equal(replacement.statusCode, 201);
    assert.equal(replacement.body?.id, "scheduled_dispatch_cancel_group");
    assert.equal(replacement.body?.status, "waiting");
    assert.equal(replacement.body?.seatCount, 5);
    assert.equal(replacement.body?.passengerCount, 2);

    offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "scheduled_dispatch_cancel_group"
    );
    assert.equal(offers[0]?.status, "pending");
    assert.equal(offers[0]?.seatCount, 5);
    assert.equal(offers[0]?.passengerCount, 2);
    offerEvents = listDriverOfferCreatedEvents(ctx.dbPath, pendingOfferId);
    assert.equal(offerEvents.length, 3);
    refreshEvents = offerEvents.filter((event) =>
      event.dedupeKey.includes(":refresh:")
    );
    assert.equal(refreshEvents.length, 2);
    assert.ok(
      refreshEvents.every((event) => typeof event.payload?.refreshedAt === "number")
    );
    assert.ok(
      refreshEvents.some((event) =>
        /^shared_join:student_dispatch_cancel_c:/.test(event.payload?.refreshKey ?? "")
      )
    );
    assert.equal(
      new Set(refreshEvents.map((event) => event.dedupeKey)).size,
      refreshEvents.length
    );
  } finally {
    ctx.cleanup();
  }
});

test("accepted shared scheduled seats can be cancelled through the dedicated endpoint while preserving the accepted ride", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const cancelHandler = rideController.cancelSharedSeat({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });
    const schedule = buildFutureScheduledRide();


    await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_accept_cancel_group",
        rideType: "shared",
        seatCount: 3,
        ...schedule,
      }),
      user: { uid: "student_accept_cancel_a" },
    });
    const confirmed = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_accept_cancel_joiner",
        rideType: "shared",
        seatCount: 2,
        studentName: "Bola",
        studentPhone: "+2348111111111",
        ...schedule,
      }),
      user: { uid: "student_accept_cancel_b" },
    });
    assert.equal(confirmed.statusCode, 201);
    assert.equal(confirmed.body?.status, "scheduled_confirmed");

    const dispatch = await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: schedule.dispatchAt,
      limit: 10,
      stepMeters: 1000,
      maxMeters: 13000,
      stepIntervalMs: 25_000,
    });
    assert.equal(dispatch.dispatchedCount, 1);

    const dispatchedRide = await ctx.stores.rides.getRideById(
      "scheduled_accept_cancel_group"
    );
    await ctx.stores.workflow.rideSearchState.applyDispatch({
      rideId: "scheduled_accept_cancel_group",
      currentStep: 1,
      currentRadiusMeters: 1000,
      nextExpansionAt: schedule.dispatchAt + 25_000,
      updatedAt: schedule.dispatchAt + 1,
      offers: [
        {
          driverId: "driver_cancel_winner",
          searchStep: 1,
          distanceMeters: 200,
          pickupName: dispatchedRide.pickupName,
          pickupLat: dispatchedRide.pickupLat,
          pickupLng: dispatchedRide.pickupLng,
          destinationName: dispatchedRide.destinationName,
          destLat: dispatchedRide.destLat,
          destLng: dispatchedRide.destLng,
          scheduledTimeLabel: dispatchedRide.scheduledTimeLabel,
          rideType: dispatchedRide.rideType,
          seatCount: dispatchedRide.seatCount,
          passengerCount: dispatchedRide.passengerCount,
          seatCapacity: dispatchedRide.seatCapacity,
          scheduleType: dispatchedRide.scheduleType,
          scheduledDate: dispatchedRide.scheduledDate,
          scheduledDepartureAt: dispatchedRide.scheduledDepartureAt,
          latestArrivalAt: dispatchedRide.latestArrivalAt,
          dispatchAt: dispatchedRide.dispatchAt,
          scheduleGroupKey: dispatchedRide.scheduleGroupKey,
        },
      ],
    });

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "scheduled_accept_cancel_group",
        driverId: "driver_cancel_winner",
        driverName: "Driver Winner",
        driverPhone: "+2348022222222",
        vehicleInfo: "WIN-123",
        driverLat: 11.851,
        driverLng: 13.161,
      },
      user: { uid: "driver_cancel_winner" },
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.status, "accepted");

    const cancelled = await invokeHandler(cancelHandler, {
      params: { rideId: "scheduled_accept_cancel_group" },
      user: { uid: "student_accept_cancel_b" },
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.body?.ride?.status, "cancelled");
    assert.equal(cancelled.body?.ride?.studentStatusDetail, "cancelled");
    assert.equal(cancelled.body?.groupRide?.status, "accepted");
    assert.equal(cancelled.body?.groupRide?.seatCount, 3);
    assert.equal(cancelled.body?.groupRide?.passengerCount, 1);

    const ride = await ctx.stores.rides.getRideById("scheduled_accept_cancel_group");
    assert.equal(ride?.status, "accepted");
    assert.equal(ride?.driverId, "driver_cancel_winner");

    const activePassengers = await ctx.stores.ridePassengers.listActiveByRideId(
      "scheduled_accept_cancel_group"
    );
    assert.equal(activePassengers.length, 1);
    assert.equal(activePassengers[0]?.studentId, "student_accept_cancel_a");

    const passengers = await ctx.stores.ridePassengers.listByRideId(
      "scheduled_accept_cancel_group"
    );
    assert.equal(
      passengers.find((passenger) => passenger.studentId === "student_accept_cancel_b")?.status,
      "cancelled"
    );

    const recoveryHandler = rideController.getCurrentOrLatestScheduledRide({
      rides: ctx.stores.rides,
      driverLocations: ctx.stores.driverLocations,
    });
    const cancelledRecovery = await invokeHandler(recoveryHandler, {
      user: { uid: "student_accept_cancel_b" },
    });
    assert.equal(cancelledRecovery.statusCode, 200);
    assert.equal(cancelledRecovery.body?.ride?.id, "scheduled_accept_cancel_group");
    assert.equal(cancelledRecovery.body?.ride?.status, "cancelled");
    assert.equal(cancelledRecovery.body?.ride?.studentStatusDetail, "cancelled");

    const replacement = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "scheduled_accept_cancel_replacement",
        rideType: "shared",
        seatCount: 2,
        studentName: "Chika",
        studentPhone: "+2348222222222",
        ...schedule,
      }),
      user: { uid: "student_accept_cancel_c" },
    });
    assert.equal(replacement.statusCode, 201);
    assert.equal(replacement.body?.id, "scheduled_accept_cancel_group");
    assert.equal(replacement.body?.status, "accepted");
    assert.equal(replacement.body?.driverId, "driver_cancel_winner");
    assert.equal(replacement.body?.seatCount, 5);
    assert.equal(replacement.body?.passengerCount, 2);

    const grace = await ctx.stores.workflow.rides.markStudentNoShow({
      rideId: "scheduled_accept_cancel_group",
      driverId: "driver_cancel_winner",
      updatedAt: schedule.scheduledDepartureAt,
      graceWindowEndsAt: schedule.scheduledDepartureAt + 5 * 60_000,
    });
    assert.equal(grace.ok, true);

    const cancelDuringGrace = await invokeHandler(cancelHandler, {
      params: { rideId: "scheduled_accept_cancel_group" },
      user: { uid: "student_accept_cancel_c" },
    });
    assert.equal(cancelDuringGrace.statusCode, 409);
    assert.equal(cancelDuringGrace.body?.reason, "not_cancellable");
  } finally {
    ctx.cleanup();
  }
});

test("getRideStatus reuses shared passenger lookup for passenger authorization", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_status_group",
            rideType: "shared",
            seatCount: 3,
          }),
          user: { uid: "student_status_a" },
        })
      ).statusCode,
      201
    );
    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_status_joiner",
            rideType: "shared",
            seatCount: 2,
            studentName: "Bola",
            studentPhone: "+2348111111111",
          }),
          user: { uid: "student_status_b" },
        })
      ).body?.id,
      "shared_status_group"
    );

    let activePassengerLookups = 0;
    const originalListActiveByRideId = ctx.stores.ridePassengers.listActiveByRideId;
    ctx.stores.ridePassengers.listActiveByRideId = async (...args) => {
      activePassengerLookups += 1;
      return originalListActiveByRideId.apply(ctx.stores.ridePassengers, args);
    };

    const statusHandler = rideController.getRideStatus({
      rides: ctx.stores.rides,
      ridePassengers: ctx.stores.ridePassengers,
      rideNotifications: ctx.stores.rideNotifications,
      workflow: ctx.stores.workflow,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      driverLocations: ctx.stores.driverLocations,
    });

    const response = await invokeHandler(statusHandler, {
      params: { rideId: "shared_status_group" },
      user: { uid: "student_status_b" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.rideId, "shared_status_group");
    assert.equal(response.body?.passengers, null);
    assert.equal(activePassengerLookups, 1);
  } finally {
    ctx.cleanup();
  }
});

test("shared ride cancel and switch-to-private mutate only the requesting passenger", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const cancelHandler = rideController.cancelSharedSeat({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });
    const switchHandler = rideController.switchSharedSeatToPrivate({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const first = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_cancel_group",
        rideType: "shared",
        seatCount: 2,
      }),
      user: { uid: "student_cancel" },
    });
    assert.equal(first.statusCode, 201);

    const second = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_cancel_joiner",
        rideType: "shared",
        seatCount: 1,
        studentName: "Chidi",
        studentPhone: "+2348222222222",
      }),
      user: { uid: "student_stays" },
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.body?.id, "shared_cancel_group");
    assert.equal(second.body?.status, "waiting_for_match");

    const cancelled = await invokeHandler(cancelHandler, {
      params: { rideId: "shared_cancel_group" },
      user: { uid: "student_cancel" },
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.body?.ride?.seatCount, 1);
    assert.equal(cancelled.body?.ride?.passengerCount, 1);

    const privateAfterCancel = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "private_after_cancel",
        pickupName: "Gate",
        destinationName: "Senate",
      }),
      user: { uid: "student_cancel" },
    });
    assert.equal(privateAfterCancel.statusCode, 201);
    assert.equal(privateAfterCancel.body?.id, "private_after_cancel");
    assert.equal(privateAfterCancel.body?.status, "waiting");

    const switchSource = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_switch_group",
        pickupId: "gate_5",
        pickupName: "Gate 5",
        destinationId: "complex",
        destinationName: "Complex",
        rideType: "shared",
        seatCount: 2,
      }),
      user: { uid: "student_switch" },
    });
    assert.equal(switchSource.statusCode, 201);
    assert.equal(switchSource.body?.status, "waiting_for_match");

    const switched = await invokeHandler(switchHandler, {
      params: { rideId: "shared_switch_group" },
      user: { uid: "student_switch" },
    });
    assert.equal(switched.statusCode, 200);
    assert.equal(switched.body?.ride?.status, "waiting");
    assert.equal(switched.body?.ride?.rideType, "private");
    assert.equal(switched.body?.ride?.seatCount, 2);

    const oldGroup = await ctx.stores.rides.getRideById("shared_switch_group");
    assert.equal(oldGroup?.status, "cancelled");
  } finally {
    ctx.cleanup();
  }
});

test("scheduled failure switch-to-private removes only requester and starts private search", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const switchHandler = rideController.switchSharedSeatToPrivate({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const schedule = buildFutureScheduledRide({ minimumLeadMinutes: 90 });
    const departure = schedule.scheduledDepartureAt;
    const dispatchAt = schedule.dispatchAt;
    const failureAt = departure - 29 * 60_000;

    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "scheduled_switch_failed_group",
            rideType: "shared",
            seatCount: 3,
            ...schedule,
          }),
          user: { uid: "student_switch_failed" },
        })
      ).statusCode,
      201
    );
    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "scheduled_switch_failed_joiner",
            rideType: "shared",
            seatCount: 2,
            studentName: "Bola",
            studentPhone: "+2348111111111",
            ...schedule,
          }),
          user: { uid: "student_switch_stays" },
        })
      ).body?.status,
      "scheduled_confirmed"
    );

    await ctx.stores.workflow.scheduledDispatch.claimDue({
      now: dispatchAt,
      limit: 10,
      stepMeters: 1000,
      maxMeters: 13000,
      stepIntervalMs: 25_000,
    });
    await ctx.stores.workflow.scheduledRideLifecycle.advanceDue({
      now: failureAt,
      limit: 10,
      scheduledBatchCapacity: 50,
      scheduledDispatchLeadMinutes: 60,
    });

    const failedGroup = await ctx.stores.rides.getRideById(
      "scheduled_switch_failed_group"
    );
    assert.equal(failedGroup?.status, "waiting");
    assert.equal(failedGroup?.studentStatusDetail, "driver_assignment_failed");

    const switched = await invokeHandler(switchHandler, {
      params: { rideId: "scheduled_switch_failed_group" },
      user: { uid: "student_switch_failed" },
    });
    assert.equal(switched.statusCode, 200);
    assert.equal(switched.body?.ride?.status, "waiting");
    assert.equal(switched.body?.ride?.rideType, "private");
    assert.equal(switched.body?.ride?.scheduleType, "on_demand");
    assert.equal(switched.body?.ride?.seatCount, 3);

    const remainingGroup = await ctx.stores.rides.getRideById(
      "scheduled_switch_failed_group"
    );
    assert.equal(remainingGroup?.status, "waiting");
    assert.equal(remainingGroup?.studentStatusDetail, "driver_assignment_failed");
    assert.equal(remainingGroup?.seatCount, 2);
    assert.equal(remainingGroup?.passengerCount, 1);
  } finally {
    ctx.cleanup();
  }
});

test("shared ride completion releases active passenger rows", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const updateHandler = rideController.updateRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_complete_group",
            rideType: "shared",
            seatCount: 3,
          }),
          user: { uid: "student_complete_a" },
        })
      ).statusCode,
      201
    );
    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_complete_joiner",
            rideType: "shared",
            seatCount: 2,
          }),
          user: { uid: "student_complete_b" },
        })
      ).body?.status,
      "waiting"
    );

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "shared_complete_group",
        driverId: "driver_complete",
        driverName: "Driver Complete",
        driverPhone: "+2348333333333",
      },
      user: { uid: "driver_complete" },
    });
    assert.equal(accepted.statusCode, 200);
    assert.equal(accepted.body?.passengers?.length, 2);

    const completed = await invokeHandler(updateHandler, {
      body: { rideId: "shared_complete_group", status: "completed" },
      user: { uid: "driver_complete" },
    });
    assert.equal(completed.statusCode, 200);

    assert.deepEqual(
      await ctx.stores.ridePassengers.listActiveByRideId("shared_complete_group"),
      []
    );
    const passengers = await ctx.stores.ridePassengers.listByRideId(
      "shared_complete_group"
    );
    assert.equal(passengers.length, 2);
    assert.ok(passengers.every((passenger) => passenger.status === "completed"));

    const nextRide = await invokeHandler(createHandler, {
      body: buildRideBody({ id: "ride_after_shared_complete" }),
      user: { uid: "student_complete_a" },
    });
    assert.equal(nextRide.statusCode, 201);
    assert.equal(nextRide.body?.id, "ride_after_shared_complete");
  } finally {
    ctx.cleanup();
  }
});

test("createRideRequest repairs stale active shared passenger rows on terminal rides before rebooking", async () => {
  const ctx = createTempSqliteStores();
  const db = new Database(ctx.dbPath);
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const updateHandler = rideController.updateRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_stale_terminal_group",
            rideType: "shared",
            seatCount: 3,
          }),
          user: { uid: "student_stale_terminal_a" },
        })
      ).statusCode,
      201
    );
    assert.equal(
      (
        await invokeHandler(createHandler, {
          body: buildRideBody({
            id: "shared_stale_terminal_joiner",
            rideType: "shared",
            seatCount: 2,
          }),
          user: { uid: "student_stale_terminal_b" },
        })
      ).body?.status,
      "waiting"
    );

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "shared_stale_terminal_group",
        driverId: "driver_stale_terminal",
        driverName: "Driver Stale",
        driverPhone: "+2348444444444",
      },
      user: { uid: "driver_stale_terminal" },
    });
    assert.equal(accepted.statusCode, 200);

    const completed = await invokeHandler(updateHandler, {
      body: { rideId: "shared_stale_terminal_group", status: "completed" },
      user: { uid: "driver_stale_terminal" },
    });
    assert.equal(completed.statusCode, 200);

    db.prepare(`
      UPDATE ride_passengers
         SET status = 'active',
             updatedAt = ?
       WHERE rideId = ?
         AND studentId = ?
    `).run(9_999_999, "shared_stale_terminal_group", "student_stale_terminal_a");

    const stalePassengerBefore = db.prepare(`
      SELECT status
        FROM ride_passengers
       WHERE rideId = ?
         AND studentId = ?
    `).get("shared_stale_terminal_group", "student_stale_terminal_a");
    assert.equal(stalePassengerBefore?.status, "active");

    const nextRide = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "ride_after_stale_terminal_heal",
        pickupName: "Main Gate",
        destinationName: "Senate Building",
      }),
      user: { uid: "student_stale_terminal_a" },
    });

    assert.equal(nextRide.statusCode, 201);
    assert.equal(nextRide.body?.id, "ride_after_stale_terminal_heal");

    const healedPassenger = db.prepare(`
      SELECT status
        FROM ride_passengers
       WHERE rideId = ?
         AND studentId = ?
    `).get("shared_stale_terminal_group", "student_stale_terminal_a");
    assert.equal(healedPassenger?.status, "completed");
  } finally {
    db.close();
    ctx.cleanup();
  }
});

test("shared ride cannot be cancelled through generic status endpoint after dispatch", async () => {
  const ctx = createTempSqliteStores();
  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const updateHandler = rideController.updateRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_cancel_dispatched",
        rideType: "shared",
        seatCount: 4,
      }),
      user: { uid: "student_cancel_dispatched_a" },
    });
    const filled = await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_cancel_dispatched_joiner",
        rideType: "shared",
        seatCount: 1,
      }),
      user: { uid: "student_cancel_dispatched_b" },
    });
    assert.equal(filled.body?.status, "waiting");

    const passengerCancel = await invokeHandler(updateHandler, {
      body: { rideId: "shared_cancel_dispatched", status: "cancelled" },
      user: { uid: "student_cancel_dispatched_a" },
    });
    assert.equal(passengerCancel.statusCode, 403);
    assert.equal(passengerCancel.body?.code, "SHARED_RIDE_CANCEL_NOT_ALLOWED");

    const strangerCancel = await invokeHandler(updateHandler, {
      body: { rideId: "shared_cancel_dispatched", status: "cancelled" },
      user: { uid: "student_cancel_dispatched_stranger" },
    });
    assert.equal(strangerCancel.statusCode, 403);
    assert.equal(strangerCancel.body?.code, "SHARED_RIDE_CANCEL_NOT_ALLOWED");

    const ride = await ctx.stores.rides.getRideById("shared_cancel_dispatched");
    assert.equal(ride?.status, "waiting");

    const activePassengers = await ctx.stores.ridePassengers.listActiveByRideId(
      "shared_cancel_dispatched"
    );
    assert.equal(activePassengers.length, 2);
    const passengers = await ctx.stores.ridePassengers.listByRideId(
      "shared_cancel_dispatched"
    );
    assert.equal(passengers.length, 2);
    assert.ok(passengers.every((passenger) => passenger.status === "active"));
  } finally {
    ctx.cleanup();
  }
});

test("legacy shared ride side effects notify every active passenger", async () => {
  const ctx = createTempSqliteStores();
  const acceptedNotifications = [];
  const statusNotifications = [];
  const notificationService = {
    ...createTestNotificationService(),
    async notifyStudentRideAccepted(payload) {
      acceptedNotifications.push(payload);
      return { ok: true, sent: 1 };
    },
    async notifyStudentRideStatus(payload) {
      statusNotifications.push(payload);
      return { ok: true, sent: 1 };
    },
  };

  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService,
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: true,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: createTestLogger(),
      notificationService,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: true,
      },
    });
    const updateHandler = rideController.updateRideStatus({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      ridePassengers: ctx.stores.ridePassengers,
      logger: createTestLogger(),
      notificationService,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: true,
      },
    });

    await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_legacy_notify",
        rideType: "shared",
        seatCount: 3,
      }),
      user: { uid: "student_legacy_notify_a" },
    });
    await invokeHandler(createHandler, {
      body: buildRideBody({
        id: "shared_legacy_notify_joiner",
        rideType: "shared",
        seatCount: 2,
      }),
      user: { uid: "student_legacy_notify_b" },
    });

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "shared_legacy_notify",
        driverId: "driver_legacy_notify",
        driverName: "Driver Legacy",
        driverPhone: "+2348444444444",
      },
      user: { uid: "driver_legacy_notify" },
    });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(
      acceptedNotifications.map((notification) => notification.studentId).sort(),
      ["student_legacy_notify_a", "student_legacy_notify_b"]
    );

    const completed = await invokeHandler(updateHandler, {
      body: { rideId: "shared_legacy_notify", status: "completed" },
      user: { uid: "driver_legacy_notify" },
    });
    assert.equal(completed.statusCode, 200);
    assert.deepEqual(
      statusNotifications.map((notification) => notification.studentId).sort(),
      ["student_legacy_notify_a", "student_legacy_notify_b"]
    );
    assert.ok(
      statusNotifications.every(
        (notification) =>
          notification.rideId === "shared_legacy_notify" &&
          notification.status === "completed"
      )
    );
  } finally {
    ctx.cleanup();
  }
});

test("acceptRide in worker-primary mode suppresses legacy student push and enqueues ride.accepted", async () => {
  const ctx = createTempSqliteStores();
  let acceptedNotificationCalls = 0;

  try {
    const createHandler = rideController.createRideRequest({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      entitlements: ctx.stores.entitlements,
      subscriptions: ctx.stores.subscriptions,
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      driverLocations: ctx.stores.driverLocations,
      rideNotifications: ctx.stores.rideNotifications,
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });
    const acceptHandler = rideController.acceptRide({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      routeFares: ctx.stores.routeFares,
      driverLocations: ctx.stores.driverLocations,
      logger: createTestLogger(),
      notificationService: {
        async notifyStudentRideAccepted() {
          acceptedNotificationCalls += 1;
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const created = await invokeHandler(createHandler, {
      body: buildRideBody({ id: "ride_worker_primary_accept" }),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    const accepted = await invokeHandler(acceptHandler, {
      body: {
        rideId: "ride_worker_primary_accept",
        driverId: "driver_option2",
        driverName: "Driver Option2",
        driverPhone: "+2348011111111",
      },
      user: { uid: "driver_option2" },
    });

    assert.equal(accepted.statusCode, 200);
    assert.equal(acceptedNotificationCalls, 0);
    assert.ok(
      listOutboxEventTypes(ctx.dbPath, "ride_worker_primary_accept").includes("ride.accepted")
    );
  } finally {
    ctx.cleanup();
  }
});



test("createRideRequest records write-path success and reject metrics", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ridesById = new Map();
  const handler = rideController.createRideRequest({
    rides: {
      async insertRide(ride) {
        ridesById.set(ride.id, { ...ride });
      },
      async getRideById(id) {
        return ridesById.get(id) ?? null;
      },
    },
    logger,
    notificationService: {},
    driverLocations: {},
    rideNotifications: {},
    fcmTokens: {},
    policyReader: async () => ({
      enabled: true,
      sharedRideSeatCapacity: 5,
      maxDriversPerDeparture: 1,
      dispatchLeadMinutes: 60,
      bookingCutoffBufferMinutes: 5,
      latestArrivalWindowMinutes: 40,
      alternativeLimit: 3,
    }),
  });

  try {
    const rejected = await invokeHandler(handler, {
      body: buildRideBody({ pickupName: null }),
      user: { uid: "student-1" },
    });
    assert.equal(rejected.statusCode, 400);

    const created = await invokeHandler(handler, {
      body: buildRideBody({ id: "ride_metrics_success" }),
      user: { uid: "student-1" },
    });
    assert.equal(created.statusCode, 201);

    const snapshot = apiObservability.getSnapshot();
    assert.equal(snapshot.writes.routes["POST /ride-requests"].businessRejectCount, 1);
    assert.equal(snapshot.writes.routes["POST /ride-requests"].successCount, 1);

    const rejectLog = logger.entries.find((entry) => entry.event === "ride_create_result" && entry.outcome === "business_reject");
    const successLog = logger.entries.find((entry) => entry.event === "ride_create_result" && entry.outcome === "success");
    assert.equal(rejectLog?.reason, "invalid_payload");
    assert.equal(successLog?.reason, "ride_created");
  } finally {
    apiObservability.reset();
  }
});

test("createRideRequest preserves the workflow scheduled-policy unavailability message", async () => {
  const logger = createCapturingLogger();
  const schedule = buildFutureScheduledRide();
  const handler = rideController.createRideRequest({
    rides: {
      async getRideById() {
        return null;
      },
      async getLatestActiveRideByStudent() {
        return null;
      },
    },
    workflow: {
      rides: {
        async createRideRequest() {
          return { ok: false, reason: "invalid_scheduled_policy" };
        },
      },
    },
    logger,
    notificationService: {},
    driverLocations: {},
    rideNotifications: {},
    fcmTokens: {},
    hybridFlags: {
      outboxWriteEnabled: true,
      legacySideEffectsEnabled: false,
    },
    policyReader: async () => ({
      enabled: true,
      sharedRideSeatCapacity: 5,
      maxDriversPerDeparture: 1,
      dispatchLeadMinutes: 60,
      bookingCutoffBufferMinutes: 5,
      latestArrivalWindowMinutes: 40,
      alternativeLimit: 3,
      utcOffsetMinutes: 60,
      startMinutes: 380,
      endMinutes: 1080,
      intervalMinutes: 20,
      bookingDaysAhead: 1,
    }),
  });

  const response = await invokeHandler(handler, {
    body: buildRideBody({
      id: "ride_policy_message",
      rideType: "shared",
      seatCount: 1,
      ...schedule,
    }),
    user: { uid: "student_policy_message" },
  });

  assert.equal(response.statusCode, 400);
  assert.equal(
    response.body?.error,
    "This scheduled time is no longer available under current policy."
  );
});

test("acceptRide records retryable conflicts as non-fatal write metrics", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const acceptedRide = {
    id: "ride_accept_conflict",
    status: "accepted",
    rideType: "private",
    seatCount: 1,
    passengerCount: 1,
    seatCapacity: 1,
    pickupLat: 11.85,
    pickupLng: 13.16,
    pickupId: "female_hostel",
    destinationId: "library",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    driverId: "driver-1",
    driverName: "Driver One",
    driverPhone: "+2348000000001",
    vehicleInfo: null,
    updatedAt: 1234,
  };
  let acceptCalls = 0;
  const handler = rideController.acceptRide({
    rides: {
      async acceptRide() {
        acceptCalls += 1;
        return acceptCalls === 1 ? { ...acceptedRide } : null;
      },
      async getRideById() {
        return { ...acceptedRide };
      },
      async setFareDetails() {
        return true;
      },
    },
    routeFares: {
      async getRouteFare() {
        return null;
      },
    },
    driverLocations: {
      async getByDriverId() {
        return null;
      },
    },
    logger,
    notificationService: {},
    fcmTokens: {},
    ridePassengers: {
      async listActiveByRideId() {
        return [];
      },
    },
  });

  try {
    const first = await invokeHandler(handler, {
      body: {
        rideId: "ride_accept_conflict",
        driverId: "driver-1",
        driverName: "Driver One",
        driverPhone: "+2348000000001",
      },
      user: { uid: "driver-1" },
    });
    assert.equal(first.statusCode, 200);

    const second = await invokeHandler(handler, {
      body: {
        rideId: "ride_accept_conflict",
        driverId: "driver-2",
        driverName: "Driver Two",
        driverPhone: "+2348000000002",
      },
      user: { uid: "driver-2" },
    });
    assert.equal(second.statusCode, 409);

    const snapshot = apiObservability.getSnapshot();
    assert.equal(snapshot.writes.routes["POST /accept-ride"].successCount, 1);
    assert.equal(snapshot.writes.routes["POST /accept-ride"].retryableConflictCount, 1);

    const conflictLog = logger.entries.find((entry) => entry.event === "ride_accept_result" && entry.outcome === "retryable_conflict");
    assert.match(conflictLog?.reason ?? "", /^ride_unavailable:/);
  } finally {
    apiObservability.reset();
  }
});

test("createRideRequest handles 100 distinct private creates concurrently", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        invokeHandler(handlers.createRideRequest, {
          body: buildRideBody({
            id: `ride_concurrent_private_${index + 1}`,
            studentName: `Student ${index + 1}`,
            studentPhone: `+234810${String(index + 1).padStart(7, "0")}`,
          }),
          user: { uid: `student_private_${index + 1}` },
        })
      )
    );

    assertNo500s(responses);
    assert.equal(
      responses.filter((response) => response.statusCode === 201).length,
      100,
      JSON.stringify(summarizeResponses(responses), null, 2)
    );

    const persisted = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        ctx.stores.rides.getRideById(`ride_concurrent_private_${index + 1}`)
      )
    );
    assert.equal(persisted.filter(Boolean).length, 100);

    assertRouteMetrics("POST /ride-requests", {
      successCount: 100,
      retryableConflictCount: 0,
      serverErrorCount: 0,
    });
    assertLogContractCodes(logger, "ride_create_result", ["ride_created"]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("createRideRequest keeps shared-route contracts stable under 100 concurrent students", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        invokeHandler(handlers.createRideRequest, {
          body: buildRideBody({
            id: `ride_concurrent_shared_${index + 1}`,
            rideType: "shared",
            seatCount: 1,
            studentName: `Shared Student ${index + 1}`,
            studentPhone: `+234811${String(index + 1).padStart(7, "0")}`,
          }),
          user: { uid: `student_shared_${index + 1}` },
        })
      )
    );

    assertNo500s(responses);
    assertAllowedResponseCodes(responses, [null, "SHARED_ROUTE_BUSY"]);
    assert.equal(
      responses.filter((response) => response.body?.code === "INTERNAL_ERROR").length,
      0,
      JSON.stringify(summarizeResponses(responses), null, 2)
    );

    const successRideIds = responses
      .filter((response) => response.statusCode === 201)
      .map((response) => response.body?.id)
      .filter(Boolean);
    assert.equal(new Set(successRideIds).size, successRideIds.length);

    const persisted = await Promise.all(
      successRideIds.map((rideId) => ctx.stores.rides.getRideById(rideId))
    );
    assert.equal(persisted.every(Boolean), true);

    const summary = summarizeResponses(responses);
    assertRouteMetrics("POST /ride-requests", {
      successCount: summary.byStatusCode["201"] ?? 0,
      retryableConflictCount: summary.byBodyCode.SHARED_ROUTE_BUSY ?? 0,
      serverErrorCount: 0,
    });
    assertLogContractCodes(logger, "ride_create_result", ["ride_created", "shared_route_busy"]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("createRideRequest preserves scheduled batch-full contracts under concurrent overflow", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const schedule = buildFutureScheduledRide({ minimumLeadMinutes: 90 });
    const batchCapacity = 20;
    let bookedSeats = 0;
    const handler = rideController.createRideRequest({
      rides: {
        getRideById: ctx.stores.rides.getRideById.bind(ctx.stores.rides),
        getLatestActiveRideByStudent:
          ctx.stores.rides.getLatestActiveRideByStudent.bind(ctx.stores.rides),
      },
      workflow: {
        rides: {
          async createRideRequest(payload) {
            const requestedSeats = payload.seatCount ?? 1;
            if (bookedSeats + requestedSeats > batchCapacity) {
              return {
                ok: false,
                reason: "scheduled_batch_full",
                batchCapacity,
                bookedSeats,
                requestedSeats,
                alternatives: [
                  {
                    scheduledDate: schedule.scheduledDate,
                    scheduledTimeLabel: "7:40 AM",
                    scheduledDepartureAt: schedule.scheduledDepartureAt + 20 * 60_000,
                    latestArrivalAt: schedule.latestArrivalAt + 20 * 60_000,
                    dispatchAt: schedule.dispatchAt + 20 * 60_000,
                  },
                ],
              };
            }

            bookedSeats += requestedSeats;
            await ctx.stores.rides.insertRide({
              id: payload.rideId,
              pickupId: payload.pickupId,
              pickupName: payload.pickupName,
              pickupLat: payload.pickupLat,
              pickupLng: payload.pickupLng,
              destinationId: payload.destinationId,
              destinationName: payload.destinationName,
              destLat: payload.destLat,
              destLng: payload.destLng,
              status: "scheduled_confirmed",
              rideType: payload.rideType,
              seatCount: requestedSeats,
              seatCapacity: batchCapacity,
              passengerCount: requestedSeats,
              scheduleType: payload.scheduleType,
              scheduledDate: payload.scheduledDate,
              scheduledTimeLabel: payload.scheduledTimeLabel,
              scheduledDepartureAt: payload.scheduledDepartureAt,
              latestArrivalAt: payload.latestArrivalAt,
              dispatchAt: payload.dispatchAt,
              scheduleGroupKey: payload.scheduleGroupKey,
              studentId: payload.studentId,
              studentName: payload.studentName,
              studentPhone: payload.studentPhone,
              driverId: null,
              driverName: null,
              driverPhone: null,
              vehicleInfo: null,
              createdAt: payload.createdAt,
              updatedAt: payload.updatedAt,
            });
            return { ok: true, rideId: payload.rideId };
          },
        },
      },
      logger,
      notificationService: {},
      driverLocations: {},
      rideNotifications: {},
      fcmTokens: {},
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
      policyReader: async () => ({
        enabled: true,
        sharedRideSeatCapacity: 5,
        maxDriversPerDeparture: 4,
        dispatchLeadMinutes: 60,
        bookingCutoffBufferMinutes: 5,
        latestArrivalWindowMinutes: 40,
        alternativeLimit: 3,
        utcOffsetMinutes: 60,
        startMinutes: 380,
        endMinutes: 1080,
        intervalMinutes: 20,
        bookingDaysAhead: 1,
      }),
    });

    const responses = await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        invokeHandler(handler, {
          body: buildRideBody({
            id: `ride_concurrent_scheduled_${index + 1}`,
            rideType: "shared",
            seatCount: 1,
            studentName: `Scheduled Student ${index + 1}`,
            studentPhone: `+234812${String(index + 1).padStart(7, "0")}`,
            ...schedule,
          }),
          user: { uid: `student_scheduled_${index + 1}` },
        })
      )
    );

    assertNo500s(responses);
    assertAllowedResponseCodes(responses, [null, "SCHEDULED_BATCH_FULL"]);

    const summary = summarizeResponses(responses);
    const successCount = summary.byStatusCode["201"] ?? 0;
    const batchFullCount = summary.byBodyCode.SCHEDULED_BATCH_FULL ?? 0;
    assert.equal(successCount, 20, JSON.stringify(summary, null, 2));
    assert.equal(batchFullCount, 40, JSON.stringify(summary, null, 2));

    const successRideIds = responses
      .filter((response) => response.statusCode === 201)
      .map((response) => response.body?.id)
      .filter(Boolean);
    const persisted = await Promise.all(
      successRideIds.map((rideId) => ctx.stores.rides.getRideById(rideId))
    );
    assert.equal(persisted.every(Boolean), true);

    const batchFullResponses = responses.filter(
      (response) => response.statusCode === 409 && response.body?.code === "SCHEDULED_BATCH_FULL"
    );
    assert.equal(batchFullResponses.length, batchFullCount);
    for (const response of batchFullResponses) {
      assert.equal(response.body?.batchCapacity, 20);
      assert.equal(response.body?.bookedSeats, 20);
      assert.equal(response.body?.requestedSeats, 1);
      assert.ok(Array.isArray(response.body?.alternatives));
    }

    assertRouteMetrics("POST /ride-requests", {
      successCount,
      businessRejectCount: batchFullCount,
      serverErrorCount: 0,
    });
    assertLogContractCodes(logger, "ride_create_result", ["ride_created", "scheduled_batch_full"]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("createRideRequest allows only duplicate-id contracts when the same student races the same ride id", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    const responses = await Promise.all([
      invokeHandler(handlers.createRideRequest, {
        body: buildRideBody({ id: "ride_same_id_race" }),
        user: { uid: "student_same_id_race" },
      }),
      invokeHandler(handlers.createRideRequest, {
        body: buildRideBody({ id: "ride_same_id_race" }),
        user: { uid: "student_same_id_race" },
      }),
    ]);

    assertNo500s(responses);
    assertAllowedResponseCodes(responses, [null, "DUPLICATE_RIDE_ID", "DUPLICATE_RIDE_ID_EXISTING_RETURNED"]);
    assertLogContractCodes(logger, "ride_create_result", [
      "ride_created",
      "duplicate_ride_id",
      "duplicate_ride_id_existing_returned",
    ]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("createRideRequest allows only active-ride contracts when the same student races two ride ids", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    const responses = await Promise.all([
      invokeHandler(handlers.createRideRequest, {
        body: buildRideBody({ id: "ride_active_race_a" }),
        user: { uid: "student_active_race" },
      }),
      invokeHandler(handlers.createRideRequest, {
        body: buildRideBody({ id: "ride_active_race_b", destinationName: "Main Gate" }),
        user: { uid: "student_active_race" },
      }),
    ]);

    assertNo500s(responses);
    assertAllowedResponseCodes(responses, [null, "ACTIVE_RIDE_EXISTS", "ACTIVE_RIDE_EXISTING_RETURNED"]);
    assertLogContractCodes(logger, "ride_create_result", [
      "ride_created",
      "active_ride_exists",
      "active_ride_existing_returned",
    ]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("acceptRide yields exactly one winner when eight drivers race the same ride", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const created = await invokeHandler(handlers.createRideRequest, {
      body: buildRideBody({ id: "ride_eight_driver_race" }),
      user: { uid: "student_eight_driver_race" },
    });
    assert.equal(created.statusCode, 201);

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        invokeHandler(handlers.acceptRide, {
          body: {
            rideId: "ride_eight_driver_race",
            driverId: `driver_race_${index + 1}`,
            driverName: `Driver ${index + 1}`,
            driverPhone: `+234820${String(index + 1).padStart(7, "0")}`,
            vehicleInfo: `CAR-${index + 1}`,
            driverLat: 11.851 + index * 0.0001,
            driverLng: 13.161 + index * 0.0001,
          },
          user: { uid: `driver_race_${index + 1}` },
        })
      )
    );

    assertNo500s(responses);
    const summary = summarizeResponses(responses);
    assert.equal(summary.byStatusCode["200"] ?? 0, 1, JSON.stringify(summary, null, 2));
    assert.equal(summary.byBodyCode.RIDE_UNAVAILABLE ?? 0, 7, JSON.stringify(summary, null, 2));

    const stored = await ctx.stores.rides.getRideById("ride_eight_driver_race");
    assert.ok(stored);
    assert.equal(stored.status, "accepted");
    assert.ok(typeof stored.driverId === "string" && stored.driverId.length > 0);

    assertRouteMetrics("POST /accept-ride", {
      successCount: 1,
      retryableConflictCount: 7,
      serverErrorCount: 0,
    });
    assertLogContractCodes(logger, "ride_accept_result", ["ride_accepted", "ride_unavailable"]);

    const conflictLogs = logger.entries.filter(
      (entry) => entry.event === "ride_accept_result" && entry.contractCode === "ride_unavailable"
    );
    assert.equal(conflictLogs.length, 7);
    assert.equal(
      conflictLogs.every((entry) => /^ride_unavailable:accepted$/.test(entry.reason ?? "")),
      true
    );
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});

test("acceptRide keeps one winner per ride across many concurrent driver races", async () => {
  apiObservability.reset();
  const logger = createCapturingLogger();
  const ctx = createTempSqliteStores();
  try {
    const handlers = createRideHandlers(ctx.stores, { logger });
    await ctx.stores.routeFares.upsertRouteFare({
      pickupId: "female_hostel",
      destinationId: "library",
      baseFareNaira: 1800,
      updatedAt: Date.now(),
    });

    const rideIds = Array.from({ length: 25 }, (_, index) => `ride_multi_race_${index + 1}`);
    const createdResponses = await Promise.all(
      rideIds.map((rideId, index) =>
        invokeHandler(handlers.createRideRequest, {
          body: buildRideBody({
            id: rideId,
            studentName: `Multi Student ${index + 1}`,
            studentPhone: `+234821${String(index + 1).padStart(7, "0")}`,
          }),
          user: { uid: `student_multi_race_${index + 1}` },
        })
      )
    );
    assert.equal(createdResponses.every((response) => response.statusCode === 201), true);

    const raceResults = await runWithConcurrency(rideIds, 8, async (rideId, rideIndex) =>
      Promise.all(
        Array.from({ length: 4 }, (_, driverOffset) =>
          invokeHandler(handlers.acceptRide, {
            body: {
              rideId,
              driverId: `driver_multi_${rideIndex + 1}_${driverOffset + 1}`,
              driverName: `Driver ${rideIndex + 1}-${driverOffset + 1}`,
              driverPhone: `+234822${String(rideIndex * 4 + driverOffset + 1).padStart(7, "0")}`,
              vehicleInfo: `CAR-${rideIndex + 1}-${driverOffset + 1}`,
              driverLat: 11.85 + rideIndex * 0.0001 + driverOffset * 0.00001,
              driverLng: 13.16 + rideIndex * 0.0001 + driverOffset * 0.00001,
            },
            user: { uid: `driver_multi_${rideIndex + 1}_${driverOffset + 1}` },
          })
        )
      )
    );
    const responses = raceResults.flat();

    assertNo500s(responses);
    const summary = summarizeResponses(responses);
    assert.equal(summary.byStatusCode["200"] ?? 0, 25, JSON.stringify(summary, null, 2));
    assert.equal(summary.byBodyCode.RIDE_UNAVAILABLE ?? 0, 75, JSON.stringify(summary, null, 2));

    const storedRides = await Promise.all(rideIds.map((rideId) => ctx.stores.rides.getRideById(rideId)));
    assert.equal(storedRides.every((ride) => ride?.status === "accepted"), true);
    assert.equal(
      storedRides.every((ride) => typeof ride?.driverId === "string" && ride.driverId.length > 0),
      true
    );

    assertRouteMetrics("POST /accept-ride", {
      successCount: 25,
      retryableConflictCount: 75,
      serverErrorCount: 0,
    });
    assertLogContractCodes(logger, "ride_accept_result", ["ride_accepted", "ride_unavailable"]);
  } finally {
    apiObservability.reset();
    ctx.cleanup();
  }
});
