const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const { createSearchReconciler } = require("../services/searchReconciler");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");
const rideAcceptedHandler = require("../worker/handlers/rideAccepted");
const rideCancelledHandler = require("../worker/handlers/rideCancelled");
const rideCompletedHandler = require("../worker/handlers/rideCompleted");
const driverAvailabilityRefreshedHandler = require("../worker/handlers/driverAvailabilityRefreshed");
const rideRequestedHandler = require("../worker/handlers/rideRequested");
const rideRequeuedHandler = require("../worker/handlers/rideRequeued");
const rideStatusChangedHandler = require("../worker/handlers/rideStatusChanged");
const searchExpansionDueHandler = require("../worker/handlers/searchExpansionDue");

const ORIGINAL_ENV = {
  DRIVER_STALE_MS: process.env.DRIVER_STALE_MS,
  MATCH_STEP_METERS: process.env.MATCH_STEP_METERS,
  MATCH_MAX_METERS: process.env.MATCH_MAX_METERS,
  MATCH_STEP_INTERVAL_MS: process.env.MATCH_STEP_INTERVAL_MS,
  NOTIFICATION_SWEEP_DRIVER_LIMIT: process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT,
  NOTIFICATION_SWEEP_RIDE_LIMIT: process.env.NOTIFICATION_SWEEP_RIDE_LIMIT,
  NOTIFICATION_SEND_CONCURRENCY: process.env.NOTIFICATION_SEND_CONCURRENCY,
};

function setMatchingEnv() {
  process.env.DRIVER_STALE_MS = "90000";
  process.env.MATCH_STEP_METERS = "1000";
  process.env.MATCH_MAX_METERS = "13000";
  process.env.MATCH_STEP_INTERVAL_MS = "25000";
  process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT = "100";
  process.env.NOTIFICATION_SWEEP_RIDE_LIMIT = "100";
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

function metersToLatDegrees(meters) {
  return meters / 111320;
}

async function createRideRequest(stores, { rideId, createdAt, updatedAt = createdAt }) {
  return stores.workflow.rides.createRideRequest({
    rideId,
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.85,
    pickupLng: 13.16,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    studentId: "student_1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    scheduledTimeLabel: "8:30 AM",
    createdAt,
    updatedAt,
    stepMeters: 1000,
    maxMeters: 13000,
    stepIntervalMs: 25000,
  });
}

async function upsertDriver(stores, { driverId, metersFromPickup, updatedAt, available = true }) {
  await stores.driverLocations.upsertLocation({
    driverId,
    lat: 11.85 + metersToLatDegrees(metersFromPickup),
    lng: 13.16,
    sampledAt: updatedAt,
    updatedAt,
    available,
  });
}

function createRealtimeRecorder() {
  const driverOffers = [];
  const rideStates = [];

  return {
    driverOffers,
    rideStates,
    publisher: {
      async publishDriverOffer(message) {
        driverOffers.push(message);
        return { ok: true };
      },
      async publishRideState(message) {
        rideStates.push(message);
        return { ok: true };
      },
    },
  };
}

function createFcmRecorder() {
  const rideRequestNotifications = [];
  const acceptedNotifications = [];
  const statusNotifications = [];

  return {
    rideRequestNotifications,
    acceptedNotifications,
    statusNotifications,
    service: {
      async sendRideRequestNotificationToDriver(payload) {
        rideRequestNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
      async notifyStudentRideAccepted(payload) {
        acceptedNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
      async notifyStudentRideStatus(payload) {
        statusNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
    },
  };
}

function createHandlerContext(stores, { nowMs, fcmRecorder, realtimeRecorder }) {
  return {
    stores,
    logger: createTestLogger(),
    workerId: "worker_test",
    now: () => nowMs,
    fcmService: fcmRecorder.service,
    fcmTokens: stores.fcmTokens,
    realtimePublisher: realtimeRecorder.publisher,
    fcmConcurrency: 1,
  };
}

function countOutboxEvents(dbPath, eventType) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db
        .prepare("SELECT COUNT(*) AS c FROM outbox_events WHERE eventType = ?")
        .get(eventType)?.c ?? 0
    );
  } finally {
    db.close();
  }
}

test.after(() => {
  restoreMatchingEnv();
});

test("ride.requested creates first-step offers, compatibility marks, and remains replay-safe", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_requested_stage5",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_near",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_far",
      metersFromPickup: 1600,
      updatedAt: nowMs,
    });

    const event = {
      aggregateId: "ride_requested_stage5",
      payloadJson: { rideId: "ride_requested_stage5" },
    };
    const handlerContext = createHandlerContext(ctx.stores, {
      nowMs,
      fcmRecorder,
      realtimeRecorder,
    });

    await rideRequestedHandler(event, handlerContext);

    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_near"]
    );
    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.created");
    assert.equal(
      realtimeRecorder.driverOffers[0].payload.rideId,
      "ride_requested_stage5"
    );
    assert.equal(
      realtimeRecorder.driverOffers[0].payload.driverId,
      "driver_near"
    );
    assert.ok(realtimeRecorder.driverOffers[0].payload.offerId);
    assert.equal(
      realtimeRecorder.driverOffers[0].payload.eventId,
      `offer.created:${realtimeRecorder.driverOffers[0].payload.offerId}`
    );
    assert.equal(
      fcmRecorder.rideRequestNotifications[0].offerId,
      realtimeRecorder.driverOffers[0].payload.offerId
    );
    assert.equal(
      fcmRecorder.rideRequestNotifications[0].eventId,
      realtimeRecorder.driverOffers[0].payload.eventId
    );
    assert.equal(
      realtimeRecorder.driverOffers[0].payload.notificationIdentity,
      realtimeRecorder.driverOffers[0].payload.offerId
    );
    assert.equal(fcmRecorder.rideRequestNotifications[0].createdAt, nowMs);
    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.search_progress");

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requested_stage5");
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_near");
    assert.equal(offers[0].status, "pending");

    const notifications = await ctx.stores.rideNotifications.listByRideId("ride_requested_stage5");
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].driverId, "driver_near");

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId("ride_requested_stage5");
    assert.equal(searchState?.currentStep, 1);
    assert.equal(searchState?.notifiedDriversCount, 1);

    await rideRequestedHandler(event, handlerContext);

    const replayedOffers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requested_stage5");
    assert.equal(replayedOffers.length, 1);
    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_near"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("search.expansion_due widens the radius without re-notifying earlier drivers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const createdAt = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_expand_stage5",
      createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_near",
      metersFromPickup: 500,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_far",
      metersFromPickup: 1500,
      updatedAt: createdAt,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_expand_stage5",
        payloadJson: { rideId: "ride_expand_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs: createdAt,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    fcmRecorder.rideRequestNotifications.length = 0;
    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;

    const expansionNow = createdAt + 26000;
    const expansionEvent = {
      aggregateId: "ride_expand_stage5",
      payloadJson: {
        rideId: "ride_expand_stage5",
        expectedStep: 2,
      },
    };
    const handlerContext = createHandlerContext(ctx.stores, {
      nowMs: expansionNow,
      fcmRecorder,
      realtimeRecorder,
    });

    await searchExpansionDueHandler(expansionEvent, handlerContext);

    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_far"]
    );
    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_expand_stage5");
    assert.equal(offers.length, 2);
    assert.deepEqual(
      offers.map((offer) => offer.driverId),
      ["driver_near", "driver_far"]
    );

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId("ride_expand_stage5");
    assert.equal(searchState?.currentStep, 2);
    assert.equal(searchState?.notifiedDriversCount, 2);

    await searchExpansionDueHandler(expansionEvent, handlerContext);

    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_far"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("search.expansion_due advances only one step when processed late", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const createdAt = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_expand_late_stage5",
      createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_step1",
      metersFromPickup: 500,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_step2",
      metersFromPickup: 1500,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_step3",
      metersFromPickup: 2500,
      updatedAt: createdAt,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_expand_late_stage5",
        payloadJson: { rideId: "ride_expand_late_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs: createdAt,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    fcmRecorder.rideRequestNotifications.length = 0;
    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;

    await searchExpansionDueHandler(
      {
        aggregateId: "ride_expand_late_stage5",
        payloadJson: {
          rideId: "ride_expand_late_stage5",
          expectedStep: 2,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: createdAt + 60_000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "ride_expand_late_stage5"
    );
    assert.equal(searchState?.currentStep, 2);
    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_step2"]
    );
    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_expand_late_stage5");
    assert.ok(offers.some((offer) => offer.driverId === "driver_step2" && offer.status === "pending"));
    assert.ok(!offers.some((offer) => offer.driverId === "driver_step3"));
  } finally {
    ctx.cleanup();
  }
});

test("search reconciler uses dedupe keys so due expansion events are not duplicated", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const createdAt = Date.now() - 26000;

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_reconcile_stage5",
      createdAt,
    });

    const reconcile = createSearchReconciler();
    await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => Date.now(),
    });
    await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => Date.now(),
    });

    assert.equal(countOutboxEvents(ctx.dbPath, "search.expansion_due"), 1);
  } finally {
    ctx.cleanup();
  }
});

test("driver.availability.refreshed catches up newly available drivers without duplicate offers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_catchup_stage5",
      createdAt: nowMs - (9 * 25000),
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_late",
      metersFromPickup: 3000,
      updatedAt: nowMs,
      available: true,
    });

    const event = {
      aggregateId: "driver_late",
      payloadJson: {
        driverId: "driver_late",
        available: true,
        updatedAt: nowMs,
        lat: 11.85 + metersToLatDegrees(3000),
        lng: 13.16,
      },
    };
    const handlerContext = createHandlerContext(ctx.stores, {
      nowMs,
      fcmRecorder,
      realtimeRecorder,
    });

    await driverAvailabilityRefreshedHandler(event, handlerContext);

    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_late"]
    );
    let offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_catchup_stage5");
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_late");

    await driverAvailabilityRefreshedHandler(event, handlerContext);

    offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_catchup_stage5");
    assert.equal(offers.length, 1);
    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_late"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("ride.accepted sends the student push and publishes sibling offer withdrawal", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_accept_stage5",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_b",
      metersFromPickup: 1500,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_accept_stage5",
        payloadJson: { rideId: "ride_accept_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_accept_stage5",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });

    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;

    await rideAcceptedHandler(
      {
        aggregateId: "ride_accept_stage5",
        payloadJson: {
          rideId: "ride_accept_stage5",
          driverId: "driver_a",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(fcmRecorder.acceptedNotifications.length, 1);
    assert.equal(fcmRecorder.acceptedNotifications[0].studentId, "student_1");
    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].driverId, "driver_b");
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.accepted_elsewhere");
    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.accepted");
  } finally {
    ctx.cleanup();
  }
});

test("ride.requeued republishes waiting and creates fresh offers after earlier ones were withdrawn", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_requeue_stage5",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_b",
      metersFromPickup: 1500,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_requeue_stage5",
        payloadJson: { rideId: "ride_requeue_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_requeue_stage5",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs + 1500,
      available: false,
    });
    await ctx.stores.workflow.rides.requeueAcceptedRide({
      rideId: "ride_requeue_stage5",
      driverId: "driver_a",
      updatedAt: nowMs + 2000,
      stepMeters: 1000,
      maxMeters: 13000,
      stepIntervalMs: 25000,
    });

    fcmRecorder.rideRequestNotifications.length = 0;
    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;

    await rideRequeuedHandler(
      {
        aggregateId: "ride_requeue_stage5",
        payloadJson: {
          rideId: "ride_requeue_stage5",
          driverId: "driver_a",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 2000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates[0]?.event, "ride.waiting");
    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_b"]
    );

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requeue_stage5");
    const driverBOffers = offers.filter((offer) => offer.driverId === "driver_b");
    assert.equal(driverBOffers.length, 2);
    assert.ok(driverBOffers.some((offer) => offer.status === "withdrawn"));
    assert.ok(driverBOffers.some((offer) => offer.status === "pending"));
  } finally {
    ctx.cleanup();
  }
});

test("ride.cancelled sends the student push and withdraws pending offers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_cancel_stage5",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_b",
      metersFromPickup: 1500,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_cancel_stage5",
        payloadJson: { rideId: "ride_cancel_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    await ctx.stores.workflow.rides.cancelWaitingOrAcceptedRide({
      rideId: "ride_cancel_stage5",
      cancelledBy: "student",
      updatedAt: nowMs + 1000,
      cancelledAt: nowMs + 1000,
    });

    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;

    await rideCancelledHandler(
      {
        aggregateId: "ride_cancel_stage5",
        payloadJson: {
          rideId: "ride_cancel_stage5",
          cancelledAt: nowMs + 1000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(fcmRecorder.statusNotifications.length, 1);
    assert.equal(fcmRecorder.statusNotifications[0].status, "cancelled");
    assert.equal(realtimeRecorder.driverOffers.length, 2);
    assert.ok(realtimeRecorder.driverOffers.every((item) => item.event === "offer.withdrawn"));
    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.cancelled");
  } finally {
    ctx.cleanup();
  }
});

test("ride.completed sends the student push and publishes the completed ride state", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_complete_stage5",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_complete_stage5",
        payloadJson: { rideId: "ride_complete_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_complete_stage5",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await ctx.stores.workflow.rides.completeActiveRide({
      rideId: "ride_complete_stage5",
      driverId: "driver_a",
      updatedAt: nowMs + 2000,
      completedAt: nowMs + 2000,
    });

    realtimeRecorder.rideStates.length = 0;

    await rideCompletedHandler(
      {
        aggregateId: "ride_complete_stage5",
        payloadJson: {
          rideId: "ride_complete_stage5",
          completedAt: nowMs + 2000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 2000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(fcmRecorder.statusNotifications.length, 1);
    assert.equal(fcmRecorder.statusNotifications[0].status, "completed");
    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.completed");
  } finally {
    ctx.cleanup();
  }
});

test("ride.status_changed publishes the updated active-ride status", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_progress_stage5",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_progress_stage5",
        payloadJson: { rideId: "ride_progress_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_progress_stage5",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await ctx.stores.workflow.rides.updateActiveRideProgress({
      rideId: "ride_progress_stage5",
      driverId: "driver_a",
      status: "picked_up",
      updatedAt: nowMs + 2000,
    });

    realtimeRecorder.rideStates.length = 0;

    await rideStatusChangedHandler(
      {
        aggregateId: "ride_progress_stage5",
        payloadJson: {
          rideId: "ride_progress_stage5",
          status: "picked_up",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 2000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.status_changed");
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "picked_up");
  } finally {
    ctx.cleanup();
  }
});
