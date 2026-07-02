const test = require("node:test");
const assert = require("node:assert/strict");

const Database = require("better-sqlite3");

const { createSearchReconciler } = require("../services/searchReconciler");
const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");
const rideAcceptedHandler = require("../worker/handlers/rideAccepted");
const rideCancelledHandler = require("../worker/handlers/rideCancelled");
const rideCompletedHandler = require("../worker/handlers/rideCompleted");
const rideGraceWindowStartedHandler = require("../worker/handlers/rideGraceWindowStarted");
const driverOfferCreatedHandler = require("../worker/handlers/driverOfferCreated");
const rideRequestedHandler = require("../worker/handlers/rideRequested");
const rideRequeuedHandler = require("../worker/handlers/rideRequeued");
const rideStatusChangedHandler = require("../worker/handlers/rideStatusChanged");
const scheduledRideLifecycleHandler = require("../worker/handlers/scheduledRideLifecycle");
const searchExpansionDueHandler = require("../worker/handlers/searchExpansionDue");

const ORIGINAL_ENV = {
  DRIVER_STALE_MS: process.env.DRIVER_STALE_MS,
  MATCH_STEP_METERS: process.env.MATCH_STEP_METERS,
  MATCH_MAX_METERS: process.env.MATCH_MAX_METERS,
  MATCH_STEP_INTERVAL_MS: process.env.MATCH_STEP_INTERVAL_MS,
  NOTIFICATION_SWEEP_DRIVER_LIMIT: process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT,
  NOTIFICATION_SWEEP_RIDE_LIMIT: process.env.NOTIFICATION_SWEEP_RIDE_LIMIT,
  NOTIFICATION_SEND_CONCURRENCY: process.env.NOTIFICATION_SEND_CONCURRENCY,
  MAX_DRIVER_OFFERS_PER_RIDE: process.env.MAX_DRIVER_OFFERS_PER_RIDE,
  DRIVER_OFFER_FALLBACK_DELAY_MS: process.env.DRIVER_OFFER_FALLBACK_DELAY_MS,
  ENABLE_ITERATIVE_RADIUS_DISPATCH: process.env.ENABLE_ITERATIVE_RADIUS_DISPATCH,
};

function setMatchingEnv({
  enableIterativeRadiusDispatch = true,
  maxDriverOffersPerRide = 100,
  fallbackDelayMs = 15000,
} = {}) {
  process.env.DRIVER_STALE_MS = "90000";
  process.env.MATCH_STEP_METERS = "1000";
  process.env.MATCH_MAX_METERS = "13000";
  process.env.MATCH_STEP_INTERVAL_MS = "25000";
  process.env.NOTIFICATION_SWEEP_DRIVER_LIMIT = "100";
  process.env.NOTIFICATION_SWEEP_RIDE_LIMIT = "100";
  process.env.NOTIFICATION_SEND_CONCURRENCY = "1";
  process.env.MAX_DRIVER_OFFERS_PER_RIDE = String(maxDriverOffersPerRide);
  process.env.DRIVER_OFFER_FALLBACK_DELAY_MS = String(fallbackDelayMs);
  process.env.ENABLE_ITERATIVE_RADIUS_DISPATCH = enableIterativeRadiusDispatch ? "true" : "false";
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

async function createSharedRideRequest(
  stores,
  {
    rideId,
    studentId,
    studentName = studentId,
    studentPhone = "+2348000000000",
    seatCount,
    createdAt,
    updatedAt = createdAt,
  }
) {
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
    studentId,
    studentName,
    studentPhone,
    scheduledTimeLabel: "8:30 AM",
    rideType: "shared",
    seatCount,
    seatCapacity: 5,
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

function createRealtimeRecorder({
  failDriverOffer = false,
  failDriverOfferEvents = [],
  failRideState = false,
} = {}) {
  const driverOffers = [];
  const rideStates = [];
  const sequence = [];
  const failedDriverOfferEvents = new Set(failDriverOfferEvents);

  return {
    driverOffers,
    rideStates,
    sequence,
    publisher: {
      async publishDriverOffer(message) {
        driverOffers.push(message);
        sequence.push({ type: "driverOffer", event: message.event });
        return failDriverOffer || failedDriverOfferEvents.has(message.event)
          ? { ok: false, error: "forced driver-offer publish failure" }
          : { ok: true };
      },
      async publishDriverOfferOrThrow(message) {
        const result = await this.publishDriverOffer(message);
        if (!result?.ok) {
          throw new Error(result?.error ?? "forced driver-offer publish failure");
        }
        return result;
      },
      async publishRideState(message) {
        rideStates.push(message);
        sequence.push({ type: "rideState", event: message.event });
        return failRideState
          ? { ok: false, error: "forced ride-state publish failure" }
          : { ok: true };
      },
      async publishRideStateOrThrow(message) {
        const result = await this.publishRideState(message);
        if (!result?.ok) {
          throw new Error(result?.error ?? "forced ride-state publish failure");
        }
        return result;
      },
    },
  };
}

function createFcmRecorder({
  failAccepted = false,
  failRideRequest = false,
  failStatus = false,
  failScheduled = false,
} = {}) {
  const rideRequestNotifications = [];
  const acceptedNotifications = [];
  const statusNotifications = [];
  const scheduledNotifications = [];

  return {
    rideRequestNotifications,
    acceptedNotifications,
    statusNotifications,
    scheduledNotifications,
    service: {
      async sendRideRequestNotificationToDriver(payload) {
        if (failRideRequest) {
          throw new Error("forced ride-request FCM failure");
        }
        rideRequestNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
      async notifyStudentRideAccepted(payload) {
        if (failAccepted) {
          throw new Error("forced accepted FCM failure");
        }
        acceptedNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
      async notifyStudentRideStatus(payload) {
        if (failStatus) {
          throw new Error("forced status FCM failure");
        }
        statusNotifications.push(payload);
        return { ok: true, sent: 1 };
      },
      async notifyStudentScheduledRideEvent(payload) {
        if (failScheduled) {
          throw new Error("forced scheduled FCM failure");
        }
        scheduledNotifications.push(payload);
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

function listOutboxEvents(dbPath, eventType) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        "SELECT * FROM outbox_events WHERE eventType = ? ORDER BY createdAt ASC, id ASC"
      )
      .all(eventType)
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

function insertRidePassenger(dbPath, passenger) {
  const db = new Database(dbPath);
  try {
    db.prepare(
      `INSERT INTO ride_passengers (
        id,
        rideId,
        studentId,
        studentName,
        studentPhone,
        seatCount,
        status,
        createdAt,
        updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      passenger.id,
      passenger.rideId,
      passenger.studentId,
      passenger.studentName ?? passenger.studentId,
      passenger.studentPhone ?? "+2348000000000",
      passenger.seatCount ?? 1,
      passenger.status ?? "active",
      passenger.createdAt,
      passenger.updatedAt ?? passenger.createdAt
    );
  } finally {
    db.close();
  }
}

test.after(() => {
  restoreMatchingEnv();
});

test("scheduled lifecycle event publishes state and sends scheduled FCM to active passengers", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_548_000_000;
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_lifecycle_worker",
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
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: nowMs + 9 * 60_000,
      latestArrivalAt: nowMs + 49 * 60_000,
      dispatchAt: nowMs - 51 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548540000",
      studentStatusDetail: "pickup_approaching_10m",
      studentId: "student_a",
      studentName: "Ada",
      studentPhone: "+2348000000001",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      scheduledTimeLabel: "6:20 AM",
      createdAt: nowMs - 120_000,
      updatedAt: nowMs,
    });
    insertRidePassenger(ctx.dbPath, {
      id: "passenger_a",
      rideId: "scheduled_lifecycle_worker",
      studentId: "student_a",
      createdAt: nowMs - 120_000,
    });
    insertRidePassenger(ctx.dbPath, {
      id: "passenger_b",
      rideId: "scheduled_lifecycle_worker",
      studentId: "student_b",
      createdAt: nowMs - 60_000,
    });

    await scheduledRideLifecycleHandler(
      {
        id: "event_scheduled_pickup_10m",
        aggregateId: "scheduled_lifecycle_worker",
        eventType: "ride.pickup_approaching_10m",
        payloadJson: {
          rideId: "scheduled_lifecycle_worker",
          scheduledEvent: "scheduled.pickup_approaching_10m",
          studentStatusDetail: "pickup_approaching_10m",
          updatedAt: nowMs,
        },
      },
      createHandlerContext(ctx.stores, { nowMs, fcmRecorder, realtimeRecorder })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(
      realtimeRecorder.rideStates[0].payload.studentStatusDetail,
      "pickup_approaching_10m"
    );
    assert.deepEqual(
      fcmRecorder.scheduledNotifications.map((item) => item.studentId).sort(),
      ["student_a", "student_b"]
    );
    assert.equal(
      fcmRecorder.scheduledNotifications[0].eventType,
      "scheduled.pickup_approaching_10m"
    );
  } finally {
    ctx.cleanup();
  }
});

test("scheduled lifecycle event skips FCM when the ride state has moved on", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_548_000_000;
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();
  const logs = [];

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_lifecycle_stale_worker",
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
      seatCount: 1,
      seatCapacity: 5,
      passengerCount: 1,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: nowMs - 60_000,
      latestArrivalAt: nowMs + 39 * 60_000,
      dispatchAt: nowMs - 61 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780547940000",
      studentStatusDetail: "grace_window",
      graceWindowEndsAt: nowMs + 4 * 60_000,
      studentId: "student_stale",
      studentName: "Ada",
      studentPhone: "+2348000000001",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      scheduledTimeLabel: "6:20 AM",
      createdAt: nowMs - 120_000,
      updatedAt: nowMs,
    });
    insertRidePassenger(ctx.dbPath, {
      id: "passenger_stale",
      rideId: "scheduled_lifecycle_stale_worker",
      studentId: "student_stale",
      createdAt: nowMs - 120_000,
    });

    const context = createHandlerContext(ctx.stores, {
      nowMs,
      fcmRecorder,
      realtimeRecorder,
    });
    context.logger = {
      info(payload) {
        logs.push(payload);
      },
      debug() {},
      warn() {},
      error() {},
    };

    await scheduledRideLifecycleHandler(
      {
        id: "event_stale_pickup_10m",
        aggregateId: "scheduled_lifecycle_stale_worker",
        eventType: "ride.pickup_approaching_10m",
        payloadJson: {
          rideId: "scheduled_lifecycle_stale_worker",
          scheduledEvent: "scheduled.pickup_approaching_10m",
          studentStatusDetail: "pickup_approaching_10m",
          updatedAt: nowMs - 60_000,
        },
      },
      context
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(
      realtimeRecorder.rideStates[0].payload.studentStatusDetail,
      "grace_window"
    );
    assert.deepEqual(fcmRecorder.scheduledNotifications, []);
    assert.equal(logs[0]?.event, "scheduled_ride_lifecycle_event_stale_skipped");
  } finally {
    ctx.cleanup();
  }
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

    assert.deepEqual(fcmRecorder.rideRequestNotifications, []);
    assert.equal(realtimeRecorder.driverOffers.length, 0);
    assert.equal(
      countOutboxEvents(ctx.dbPath, "driver_offer.created"),
      1
    );
    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.search_progress");
    assert.equal(realtimeRecorder.rideStates[0].payload.stateVersion, 1);

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requested_stage5");
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_near");
    assert.equal(offers[0].status, "pending");

    const notifications = await ctx.stores.rideNotifications.listByRideId("ride_requested_stage5");
    assert.equal(notifications.length, 0);

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId("ride_requested_stage5");
    assert.equal(searchState?.currentStep, 1);
    assert.equal(searchState?.notifiedDriversCount, 1);

    const deliveryEvent = listOutboxEvents(ctx.dbPath, "driver_offer.created")[0];
    await driverOfferCreatedHandler(
      {
        id: deliveryEvent.id,
        aggregateId: deliveryEvent.aggregateId,
        payloadJson: deliveryEvent.payloadJson,
      },
      handlerContext
    );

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

    const deliveredNotifications =
      await ctx.stores.rideNotifications.listByRideId("ride_requested_stage5");
    assert.equal(deliveredNotifications.length, 1);
    assert.equal(deliveredNotifications[0].driverId, "driver_near");

    await rideRequestedHandler(event, handlerContext);

    const replayedOffers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requested_stage5");
    assert.equal(replayedOffers.length, 1);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 1);
    assert.deepEqual(
      fcmRecorder.rideRequestNotifications.map((item) => item.driverId),
      ["driver_near"]
    );
  } finally {
    ctx.cleanup();
  }
});

test("ride.requested leaves offer delivery retryable when driver-offer realtime fails", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder({ failDriverOffer: true });

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_requested_offer_realtime_fail",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_realtime_fail",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_requested_offer_realtime_fail",
        payloadJson: { rideId: "ride_requested_offer_realtime_fail" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    const deliveryEvent = listOutboxEvents(ctx.dbPath, "driver_offer.created")[0];
    await assert.rejects(
      () =>
        driverOfferCreatedHandler(
          {
            id: deliveryEvent.id,
            aggregateId: deliveryEvent.aggregateId,
            payloadJson: deliveryEvent.payloadJson,
          },
          createHandlerContext(ctx.stores, {
            nowMs,
            fcmRecorder,
            realtimeRecorder,
          })
        ),
      /forced driver-offer publish failure/
    );

    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.created");
    assert.equal(fcmRecorder.rideRequestNotifications.length, 0);

    const offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "ride_requested_offer_realtime_fail"
    );
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_realtime_fail");
    assert.equal(offers[0].status, "pending");
  } finally {
    ctx.cleanup();
  }
});

test("ride.requested treats driver-offer FCM as best-effort after realtime succeeds", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder({ failRideRequest: true });
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_requested_offer_fcm_fail",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_fcm_fail",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_requested_offer_fcm_fail",
        payloadJson: { rideId: "ride_requested_offer_fcm_fail" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    const deliveryEvent = listOutboxEvents(ctx.dbPath, "driver_offer.created")[0];
    await driverOfferCreatedHandler(
      {
        id: deliveryEvent.id,
        aggregateId: deliveryEvent.aggregateId,
        payloadJson: deliveryEvent.payloadJson,
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.created");
    assert.equal(fcmRecorder.rideRequestNotifications.length, 0);

    const offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "ride_requested_offer_fcm_fail"
    );
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_fcm_fail");
    assert.equal(offers[0].status, "pending");
  } finally {
    ctx.cleanup();
  }
});

test("driver_offer.created skips stale offers without notifying drivers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_offer_delivery_stale_offer",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_stale_offer",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_offer_delivery_stale_offer",
        payloadJson: { rideId: "ride_offer_delivery_stale_offer" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    const deliveryEvent = listOutboxEvents(ctx.dbPath, "driver_offer.created")[0];
    const offers = await ctx.stores.workflow.driverOffers.listByRideId(
      "ride_offer_delivery_stale_offer"
    );
    assert.equal(offers.length, 1);

    const db = new Database(ctx.dbPath);
    try {
      db.prepare("UPDATE driver_offers SET status = 'withdrawn', updatedAt = ? WHERE id = ?")
        .run(nowMs + 1000, offers[0].id);
    } finally {
      db.close();
    }

    await driverOfferCreatedHandler(
      {
        id: deliveryEvent.id,
        aggregateId: deliveryEvent.aggregateId,
        payloadJson: deliveryEvent.payloadJson,
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.driverOffers.length, 0);
    assert.equal(fcmRecorder.rideRequestNotifications.length, 0);
    const notifications = await ctx.stores.rideNotifications.listByRideId(
      "ride_offer_delivery_stale_offer"
    );
    assert.equal(notifications.length, 0);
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

    assert.deepEqual(fcmRecorder.rideRequestNotifications, []);
    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_expand_stage5");
    assert.equal(offers.length, 2);
    assert.deepEqual(
      offers.map((offer) => offer.driverId),
      ["driver_near", "driver_far"]
    );

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId("ride_expand_stage5");
    assert.equal(searchState?.currentStep, 2);
    assert.equal(searchState?.notifiedDriversCount, 2);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 2);

    await searchExpansionDueHandler(expansionEvent, handlerContext);

    assert.deepEqual(fcmRecorder.rideRequestNotifications, []);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 2);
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
    assert.deepEqual(fcmRecorder.rideRequestNotifications, []);
    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_expand_late_stage5");
    assert.ok(offers.some((offer) => offer.driverId === "driver_step2" && offer.status === "pending"));
    assert.ok(!offers.some((offer) => offer.driverId === "driver_step3"));
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 2);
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

test("search reconciler backfills missing driver-offer delivery events", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_reconcile_offer_delivery",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_reconcile_offer_delivery",
      metersFromPickup: 600,
      updatedAt: nowMs,
    });
    await rideRequestedHandler(
      {
        aggregateId: "ride_reconcile_offer_delivery",
        payloadJson: { rideId: "ride_reconcile_offer_delivery" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 1);
    const db = new Database(ctx.dbPath);
    try {
      db.prepare("DELETE FROM outbox_events WHERE eventType = 'driver_offer.created'").run();
    } finally {
      db.close();
    }
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 0);

    const reconcile = createSearchReconciler();
    const first = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs + 1000,
    });
    const second = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => nowMs + 1000,
    });

    assert.equal(first.offerDeliveryDueCount, 1);
    assert.equal(first.offerDeliveryEnqueuedCount, 1);
    assert.equal(second.offerDeliveryDueCount, 0);
    assert.equal(second.offerDeliveryEnqueuedCount, 0);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 1);
  } finally {
    ctx.cleanup();
  }
});

test("ride.requested in simplified dispatch mode caps offers and schedules a single fallback", async () => {
  setMatchingEnv({
    enableIterativeRadiusDispatch: false,
    maxDriverOffersPerRide: 2,
    fallbackDelayMs: 15000,
  });
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_simple_dispatch_stage5",
      createdAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 400,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_b",
      metersFromPickup: 800,
      updatedAt: nowMs,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_c",
      metersFromPickup: 1200,
      updatedAt: nowMs,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_simple_dispatch_stage5",
        payloadJson: { rideId: "ride_simple_dispatch_stage5" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_simple_dispatch_stage5");
    assert.deepEqual(
      offers.map((offer) => offer.driverId).sort(),
      ["driver_a", "driver_b"]
    );

    const searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "ride_simple_dispatch_stage5"
    );
    assert.equal(searchState?.currentStep, 1);
    assert.equal(searchState?.maxStep, 1);
    assert.equal(searchState?.currentRadiusMeters, 13000);
    assert.equal(searchState?.maxRadiusMeters, 13000);
    assert.equal(searchState?.nextExpansionAt, nowMs + 15000);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 2);
    assert.equal(countOutboxEvents(ctx.dbPath, "search.expansion_due"), 0);
  } finally {
    ctx.cleanup();
  }
});

test("search.expansion_due runs one fallback once in simplified dispatch mode", async () => {
  setMatchingEnv({
    enableIterativeRadiusDispatch: false,
    maxDriverOffersPerRide: 2,
    fallbackDelayMs: 15000,
  });
  const ctx = createTempSqliteStores();
  const createdAt = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_simple_fallback_stage5",
      createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 400,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_b",
      metersFromPickup: 800,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_c",
      metersFromPickup: 1200,
      updatedAt: createdAt,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_d",
      metersFromPickup: 1600,
      updatedAt: createdAt,
    });

    await rideRequestedHandler(
      {
        aggregateId: "ride_simple_fallback_stage5",
        payloadJson: { rideId: "ride_simple_fallback_stage5" },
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

    const expansionEvent = {
      aggregateId: "ride_simple_fallback_stage5",
      payloadJson: {
        rideId: "ride_simple_fallback_stage5",
        expectedStep: 1,
        fallbackOnly: true,
      },
    };
    const handlerContext = createHandlerContext(ctx.stores, {
      nowMs: createdAt + 15000,
      fcmRecorder,
      realtimeRecorder,
    });

    await searchExpansionDueHandler(expansionEvent, handlerContext);

    let offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_simple_fallback_stage5");
    assert.deepEqual(
      offers
        .filter((offer) => offer.status === "pending")
        .map((offer) => offer.driverId)
        .sort(),
      ["driver_a", "driver_b", "driver_c", "driver_d"]
    );

    let searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "ride_simple_fallback_stage5"
    );
    assert.equal(searchState?.currentStep, 1);
    assert.equal(searchState?.nextExpansionAt, null);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 4);

    await searchExpansionDueHandler(expansionEvent, handlerContext);

    offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_simple_fallback_stage5");
    assert.equal(offers.length, 4);
    searchState = await ctx.stores.workflow.rideSearchState.getByRideId(
      "ride_simple_fallback_stage5"
    );
    assert.equal(searchState?.nextExpansionAt, null);
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 4);
  } finally {
    ctx.cleanup();
  }
});

test("search reconciler enqueues one fallback event in simplified dispatch mode", async () => {
  setMatchingEnv({
    enableIterativeRadiusDispatch: false,
    fallbackDelayMs: 15000,
  });
  const ctx = createTempSqliteStores();
  const createdAt = Date.now() - 20000;

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_simple_reconcile_stage5",
      createdAt,
    });

    const reconcile = createSearchReconciler();
    await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => createdAt + 20000,
    });
    await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      now: () => createdAt + 20000,
    });

    assert.equal(countOutboxEvents(ctx.dbPath, "search.expansion_due"), 1);
    const db = new Database(ctx.dbPath);
    try {
      const row = db.prepare(
        "SELECT dedupeKey, payloadJson FROM outbox_events WHERE eventType = 'search.expansion_due'"
      ).get();
      const payload = JSON.parse(row.payloadJson);
      assert.equal(row.dedupeKey, "search.expansion_due:ride_simple_reconcile_stage5:fallback");
      assert.equal(payload.fallbackOnly, true);
      assert.equal(payload.expectedStep, 1);
    } finally {
      db.close();
    }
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
    realtimeRecorder.sequence.length = 0;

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
    assert.deepEqual(
      realtimeRecorder.sequence.map((item) => item.event),
      ["ride.accepted", "offer.accepted_elsewhere"]
    );
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.accepted");
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "accepted");
    assert.equal(realtimeRecorder.rideStates[0].payload.pickupName, "Female Hostel");
    assert.equal(realtimeRecorder.rideStates[0].payload.destinationName, "Library");
    assert.equal(realtimeRecorder.rideStates[0].payload.driverId, "driver_a");
    assert.equal(realtimeRecorder.rideStates[0].payload.stateVersion, 2);
    assert.equal(realtimeRecorder.rideStates[0].payload.fareNaira, null);
    assert.equal(realtimeRecorder.rideStates[0].payload.fareCalculatedAt, null);
    assert.equal(realtimeRecorder.rideStates[0].payload.eventType, "ride.accepted");
  } finally {
    ctx.cleanup();
  }
});

test("ride.accepted fans out shared ride pushes to active passengers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_accept_stage5",
      studentId: "student_shared_accept_a",
      seatCount: 3,
      createdAt: nowMs - 30000,
    });
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_accept_joiner",
      studentId: "student_shared_accept_b",
      seatCount: 2,
      createdAt: nowMs - 29000,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "shared_accept_stage5",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });

    await rideAcceptedHandler(
      {
        aggregateId: "shared_accept_stage5",
        payloadJson: {
          rideId: "shared_accept_stage5",
          driverId: "driver_a",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.deepEqual(
      fcmRecorder.acceptedNotifications
        .map((notification) => notification.studentId)
        .sort(),
      ["student_shared_accept_a", "student_shared_accept_b"]
    );
    assert.ok(
      fcmRecorder.acceptedNotifications.every(
        (notification) => notification.rideId === "shared_accept_stage5"
      )
    );
  } finally {
    ctx.cleanup();
  }
});

test("ride.accepted skips stale scheduled FCM after the student phase has advanced", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_548_000_000;
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();
  const logs = [];

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_accept_stale_worker",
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
      seatCount: 1,
      seatCapacity: 5,
      passengerCount: 1,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: nowMs + 19 * 60_000,
      latestArrivalAt: nowMs + 59 * 60_000,
      dispatchAt: nowMs - 41 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780549140000",
      studentStatusDetail: "pickup_approaching_20m",
      studentId: "student_accept_stale",
      studentName: "Ada",
      studentPhone: "+2348000000001",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      scheduledTimeLabel: "6:20 AM",
      createdAt: nowMs - 120_000,
      updatedAt: nowMs,
    });
    insertRidePassenger(ctx.dbPath, {
      id: "passenger_accept_stale",
      rideId: "scheduled_accept_stale_worker",
      studentId: "student_accept_stale",
      createdAt: nowMs - 120_000,
    });

    const context = createHandlerContext(ctx.stores, {
      nowMs,
      fcmRecorder,
      realtimeRecorder,
    });
    context.logger = {
      info(payload) {
        logs.push(payload);
      },
      debug() {},
      warn() {},
      error() {},
    };

    await rideAcceptedHandler(
      {
        id: "event_stale_driver_assigned",
        aggregateId: "scheduled_accept_stale_worker",
        payloadJson: {
          rideId: "scheduled_accept_stale_worker",
          driverId: "driver_1",
        },
      },
      context
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(
      realtimeRecorder.rideStates[0].payload.studentStatusDetail,
      "pickup_approaching_20m"
    );
    assert.deepEqual(fcmRecorder.scheduledNotifications, []);
    assert.equal(logs[0]?.event, "scheduled_ride_lifecycle_event_stale_skipped");
  } finally {
    ctx.cleanup();
  }
});

test("ride.grace_window_started skips stale scheduled FCM after terminal completion", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_548_000_000;
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();
  const logs = [];

  try {
    await ctx.stores.rides.insertRide({
      id: "scheduled_grace_stale_worker",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "completed",
      rideType: "shared",
      seatCount: 1,
      seatCapacity: 5,
      passengerCount: 1,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: nowMs - 6 * 60_000,
      latestArrivalAt: nowMs + 34 * 60_000,
      dispatchAt: nowMs - 66 * 60_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780547640000",
      studentStatusDetail: "ride_completed",
      graceWindowEndsAt: nowMs - 60_000,
      studentId: "student_grace_stale",
      studentName: "Ada",
      studentPhone: "+2348000000001",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      scheduledTimeLabel: "6:20 AM",
      createdAt: nowMs - 120_000,
      updatedAt: nowMs,
    });
    insertRidePassenger(ctx.dbPath, {
      id: "passenger_grace_stale",
      rideId: "scheduled_grace_stale_worker",
      studentId: "student_grace_stale",
      createdAt: nowMs - 120_000,
    });

    const context = createHandlerContext(ctx.stores, {
      nowMs,
      fcmRecorder,
      realtimeRecorder,
    });
    context.logger = {
      info(payload) {
        logs.push(payload);
      },
      debug() {},
      warn() {},
      error() {},
    };

    await rideGraceWindowStartedHandler(
      {
        id: "event_stale_grace",
        aggregateId: "scheduled_grace_stale_worker",
        payloadJson: {
          rideId: "scheduled_grace_stale_worker",
          graceWindowEndsAt: nowMs - 60_000,
        },
      },
      context
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "completed");
    assert.equal(
      realtimeRecorder.rideStates[0].payload.studentStatusDetail,
      "ride_completed"
    );
    assert.deepEqual(fcmRecorder.scheduledNotifications, []);
    assert.equal(logs[0]?.event, "scheduled_ride_lifecycle_event_stale_skipped");
  } finally {
    ctx.cleanup();
  }
});

test("ride.accepted treats sibling offer-withdrawal broadcasts as best-effort after ride state", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder({
    failDriverOfferEvents: ["offer.accepted_elsewhere"],
  });

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_accept_withdrawal_best_effort",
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
        aggregateId: "ride_accept_withdrawal_best_effort",
        payloadJson: { rideId: "ride_accept_withdrawal_best_effort" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_accept_withdrawal_best_effort",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });

    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;
    realtimeRecorder.sequence.length = 0;

    await rideAcceptedHandler(
      {
        aggregateId: "ride_accept_withdrawal_best_effort",
        payloadJson: {
          rideId: "ride_accept_withdrawal_best_effort",
          driverId: "driver_a",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.accepted");
    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.accepted_elsewhere");
    assert.deepEqual(
      realtimeRecorder.sequence.map((item) => item.event),
      ["ride.accepted", "offer.accepted_elsewhere"]
    );
    assert.equal(fcmRecorder.acceptedNotifications.length, 1);
  } finally {
    ctx.cleanup();
  }
});

test("ride.accepted broadcasts immediately while fare finalization is pending", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_accept_waits_for_fare",
      createdAt: nowMs - 26000,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_accept_waits_for_fare",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });

    await rideAcceptedHandler(
      {
        aggregateId: "ride_accept_waits_for_fare",
        payloadJson: {
          rideId: "ride_accept_waits_for_fare",
          driverId: "driver_a",
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.accepted");
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "accepted");
    assert.equal(realtimeRecorder.rideStates[0].payload.fareNaira, null);
    assert.equal(realtimeRecorder.rideStates[0].payload.fareCalculatedAt, null);
    assert.equal(fcmRecorder.acceptedNotifications.length, 1);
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
    assert.equal(realtimeRecorder.rideStates[0]?.payload.status, "waiting");
    assert.equal(realtimeRecorder.rideStates[0]?.payload.pickupName, "Female Hostel");
    assert.equal(realtimeRecorder.rideStates[0]?.payload.stateVersion, 3);
    assert.equal(realtimeRecorder.rideStates[0]?.payload.eventType, "ride.waiting");
    assert.deepEqual(fcmRecorder.rideRequestNotifications, []);

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_requeue_stage5");
    const driverBOffers = offers.filter((offer) => offer.driverId === "driver_b");
    assert.equal(driverBOffers.length, 2);
    assert.ok(driverBOffers.some((offer) => offer.status === "withdrawn"));
    assert.ok(driverBOffers.some((offer) => offer.status === "pending"));
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created"), 3);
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
    realtimeRecorder.sequence.length = 0;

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
    assert.deepEqual(
      realtimeRecorder.sequence.map((item) => item.event),
      ["ride.cancelled", "offer.withdrawn", "offer.withdrawn"]
    );
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.cancelled");
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "cancelled");
    assert.equal(realtimeRecorder.rideStates[0].payload.destinationName, "Library");
    assert.equal(realtimeRecorder.rideStates[0].payload.stateVersion, 2);
    assert.equal(realtimeRecorder.rideStates[0].payload.eventType, "ride.cancelled");
  } finally {
    ctx.cleanup();
  }
});

test("ride.cancelled fans out shared ride pushes to passengers active at cancellation", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_cancel_stage5",
      studentId: "student_shared_cancel_a",
      seatCount: 2,
      createdAt: nowMs - 50000,
    });
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_cancel_stale",
      studentId: "student_shared_cancel_stale",
      seatCount: 1,
      createdAt: nowMs - 49000,
    });
    await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: "shared_cancel_stage5",
      studentId: "student_shared_cancel_stale",
      updatedAt: nowMs - 48000,
      cancelledAt: nowMs - 48000,
    });
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_cancel_joiner",
      studentId: "student_shared_cancel_b",
      seatCount: 3,
      createdAt: nowMs - 47000,
    });
    await ctx.stores.workflow.rides.cancelWaitingOrAcceptedRide({
      rideId: "shared_cancel_stage5",
      cancelledBy: "student_shared_cancel_a",
      updatedAt: nowMs + 1000,
      cancelledAt: nowMs + 1000,
    });

    await rideCancelledHandler(
      {
        aggregateId: "shared_cancel_stage5",
        payloadJson: {
          rideId: "shared_cancel_stage5",
          cancelledAt: nowMs + 1000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.deepEqual(
      fcmRecorder.statusNotifications
        .map((notification) => notification.studentId)
        .sort(),
      ["student_shared_cancel_a", "student_shared_cancel_b"]
    );
    assert.ok(
      fcmRecorder.statusNotifications.every(
        (notification) =>
          notification.rideId === "shared_cancel_stage5" &&
          notification.status === "cancelled"
      )
    );
  } finally {
    ctx.cleanup();
  }
});

test("ride.cancelled treats offer-withdrawal broadcasts as best-effort after ride state", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder({
    failDriverOfferEvents: ["offer.withdrawn"],
  });

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_cancel_withdrawal_best_effort",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await rideRequestedHandler(
      {
        aggregateId: "ride_cancel_withdrawal_best_effort",
        payloadJson: { rideId: "ride_cancel_withdrawal_best_effort" },
      },
      createHandlerContext(ctx.stores, {
        nowMs,
        fcmRecorder,
        realtimeRecorder,
      })
    );
    await ctx.stores.workflow.rides.cancelWaitingOrAcceptedRide({
      rideId: "ride_cancel_withdrawal_best_effort",
      cancelledBy: "student",
      updatedAt: nowMs + 1000,
      cancelledAt: nowMs + 1000,
    });

    realtimeRecorder.driverOffers.length = 0;
    realtimeRecorder.rideStates.length = 0;
    realtimeRecorder.sequence.length = 0;

    await rideCancelledHandler(
      {
        aggregateId: "ride_cancel_withdrawal_best_effort",
        payloadJson: {
          rideId: "ride_cancel_withdrawal_best_effort",
          cancelledAt: nowMs + 1000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 1000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.cancelled");
    assert.equal(realtimeRecorder.driverOffers.length, 1);
    assert.equal(realtimeRecorder.driverOffers[0].event, "offer.withdrawn");
    assert.deepEqual(
      realtimeRecorder.sequence.map((item) => item.event),
      ["ride.cancelled", "offer.withdrawn"]
    );
    assert.equal(fcmRecorder.statusNotifications.length, 1);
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
    assert.equal(realtimeRecorder.rideStates[0].payload.status, "completed");
    assert.equal(realtimeRecorder.rideStates[0].payload.driverId, "driver_a");
    assert.equal(realtimeRecorder.rideStates[0].payload.stateVersion, 3);
    assert.equal(realtimeRecorder.rideStates[0].payload.eventType, "ride.completed");
  } finally {
    ctx.cleanup();
  }
});

test("ride.completed fans out shared ride pushes to completed passengers", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_complete_stage5",
      studentId: "student_shared_complete_a",
      seatCount: 2,
      createdAt: nowMs - 50000,
    });
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_complete_stale",
      studentId: "student_shared_complete_stale",
      seatCount: 1,
      createdAt: nowMs - 49000,
    });
    await ctx.stores.workflow.rides.cancelSharedSeat({
      rideId: "shared_complete_stage5",
      studentId: "student_shared_complete_stale",
      updatedAt: nowMs - 48000,
      cancelledAt: nowMs - 48000,
    });
    await createSharedRideRequest(ctx.stores, {
      rideId: "shared_complete_joiner",
      studentId: "student_shared_complete_b",
      seatCount: 3,
      createdAt: nowMs - 47000,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "shared_complete_stage5",
      driverId: "driver_shared_complete",
      driverName: "Driver Shared",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await ctx.stores.workflow.rides.completeActiveRide({
      rideId: "shared_complete_stage5",
      driverId: "driver_shared_complete",
      updatedAt: nowMs + 2000,
      completedAt: nowMs + 2000,
    });

    await rideCompletedHandler(
      {
        aggregateId: "shared_complete_stage5",
        payloadJson: {
          rideId: "shared_complete_stage5",
          completedAt: nowMs + 2000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 2000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.deepEqual(
      fcmRecorder.statusNotifications
        .map((notification) => notification.studentId)
        .sort(),
      ["student_shared_complete_a", "student_shared_complete_b"]
    );
    assert.ok(
      fcmRecorder.statusNotifications.every(
        (notification) =>
          notification.rideId === "shared_complete_stage5" &&
          notification.status === "completed"
      )
    );
  } finally {
    ctx.cleanup();
  }
});

test("ride.completed treats student FCM as best-effort after publishing ride state", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder({ failStatus: true });
  const realtimeRecorder = createRealtimeRecorder();

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_complete_fcm_best_effort",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_complete_fcm_best_effort",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await ctx.stores.workflow.rides.completeActiveRide({
      rideId: "ride_complete_fcm_best_effort",
      driverId: "driver_a",
      updatedAt: nowMs + 2000,
      completedAt: nowMs + 2000,
    });

    await rideCompletedHandler(
      {
        aggregateId: "ride_complete_fcm_best_effort",
        payloadJson: {
          rideId: "ride_complete_fcm_best_effort",
          completedAt: nowMs + 2000,
        },
      },
      createHandlerContext(ctx.stores, {
        nowMs: nowMs + 2000,
        fcmRecorder,
        realtimeRecorder,
      })
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(realtimeRecorder.rideStates[0].event, "ride.completed");
    assert.equal(fcmRecorder.statusNotifications.length, 0);
  } finally {
    ctx.cleanup();
  }
});

test("ride.completed fails before student FCM when critical ride-state publish fails", async () => {
  setMatchingEnv();
  const ctx = createTempSqliteStores();
  const nowMs = Date.now();
  const fcmRecorder = createFcmRecorder();
  const realtimeRecorder = createRealtimeRecorder({ failRideState: true });

  try {
    await createRideRequest(ctx.stores, {
      rideId: "ride_complete_broadcast_retry",
      createdAt: nowMs - 26000,
    });
    await upsertDriver(ctx.stores, {
      driverId: "driver_a",
      metersFromPickup: 500,
      updatedAt: nowMs,
    });
    await ctx.stores.workflow.rides.claimRideAcceptance({
      rideId: "ride_complete_broadcast_retry",
      driverId: "driver_a",
      driverName: "Driver A",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      updatedAt: nowMs + 1000,
    });
    await ctx.stores.workflow.rides.completeActiveRide({
      rideId: "ride_complete_broadcast_retry",
      driverId: "driver_a",
      updatedAt: nowMs + 2000,
      completedAt: nowMs + 2000,
    });

    await assert.rejects(
      () =>
        rideCompletedHandler(
          {
            aggregateId: "ride_complete_broadcast_retry",
            payloadJson: {
              rideId: "ride_complete_broadcast_retry",
              completedAt: nowMs + 2000,
            },
          },
          createHandlerContext(ctx.stores, {
            nowMs: nowMs + 2000,
            fcmRecorder,
            realtimeRecorder,
          })
        ),
      /forced ride-state publish failure/
    );

    assert.equal(realtimeRecorder.rideStates.length, 1);
    assert.equal(fcmRecorder.statusNotifications.length, 0);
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
    assert.equal(realtimeRecorder.rideStates[0].payload.pickupName, "Female Hostel");
    assert.equal(realtimeRecorder.rideStates[0].payload.stateVersion, 3);
    assert.equal(realtimeRecorder.rideStates[0].payload.eventType, "ride.status_changed");
  } finally {
    ctx.cleanup();
  }
});

test("critical ride-state handlers prefer database broadcast when available", async () => {
  const dbBroadcasts = [];
  const workerPublishes = [];
  let fcmCount = 0;

  await rideCompletedHandler(
    {
      id: "evt_completed_db_broadcast",
      aggregateId: "ride_db_broadcast",
      payloadJson: {
        rideId: "ride_db_broadcast",
        driverId: "driver_db_broadcast",
      },
    },
    {
      stores: {
        rides: {
          async getRideById() {
            return {
              id: "ride_db_broadcast",
              status: "completed",
              studentId: "student_db_broadcast",
              driverId: "driver_db_broadcast",
              pickupName: "Female Hostel",
              destinationName: "Library",
              stateVersion: 5,
            };
          },
        },
        workflow: {
          rideStateBroadcasts: {
            async broadcastSnapshot(payload) {
              dbBroadcasts.push(payload);
              return { ok: true };
            },
          },
        },
      },
      logger: createTestLogger(),
      fcmTokens: {},
      fcmService: {
        async notifyStudentRideStatus() {
          fcmCount += 1;
          return { ok: true };
        },
      },
      realtimePublisher: {
        async publishRideStateOrThrow(message) {
          workerPublishes.push(message);
          return { ok: true };
        },
      },
    }
  );

  assert.deepEqual(dbBroadcasts, [
    {
      rideId: "ride_db_broadcast",
      eventType: "ride.completed",
      eventId: "evt_completed_db_broadcast",
      actorId: "driver_db_broadcast",
    },
  ]);
  assert.equal(workerPublishes.length, 0);
  assert.equal(fcmCount, 1);
});
