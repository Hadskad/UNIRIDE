const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const adminController = require("../adminController");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  scheduledRideNotificationDedupeKey,
} = require("../services/scheduledRideNotificationContract");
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

function getOutboxEvent(dbPath, eventType, aggregateId) {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db
      .prepare(
        "SELECT id, status, attemptCount, availableAt, createdAt FROM outbox_events WHERE eventType = ? AND aggregateId = ? LIMIT 1"
      )
      .get(eventType, aggregateId);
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

test("advanceAdminScheduledRidePhase applies pickup reminder phase and enqueues lifecycle event", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_phase_t20",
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
      seatCount: 5,
      seatCapacity: 5,
      passengerCount: 3,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_544_400_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentStatusDetail: "driver_assigned",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      driverId: "driver_1",
      driverName: "Driver One",
      driverPhone: "+2348011111111",
      vehicleInfo: "ABC-123",
      scheduledTimeLabel: "6:20 AM",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.advanceAdminScheduledRidePhase({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_phase_t20" },
      body: {
        phase: "pickup_approaching_20m",
        now: 1_780_548_000_000,
      },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.phase, "pickup_approaching_20m");
    assert.equal(response.body?.ride?.status, "accepted");
    assert.equal(
      response.body?.ride?.studentStatusDetail,
      "pickup_approaching_20m"
    );
    assert.equal(response.body?.ride?.scheduledDate, "2026-06-04");
    assert.equal(response.body?.ride?.scheduledTimeLabel, "6:20 AM");
    assert.equal(response.body?.ride?.scheduledDepartureAt, 1_780_548_000_000);
    assert.equal(response.body?.ride?.latestArrivalAt, 1_780_550_400_000);
    assert.equal(response.body?.ride?.dispatchAt, 1_780_544_400_000);
    assert.equal(
      countOutboxEvents(
        ctx.dbPath,
        "ride.pickup_approaching_20m",
        "ride_admin_phase_t20"
      ),
      1
    );
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("advanceAdminScheduledRidePhase preserves booked schedule when dispatch opens", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_phase_dispatch_opened",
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
      passengerCount: 3,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_544_400_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentStatusDetail: "driver_assignment_pending",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.advanceAdminScheduledRidePhase({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_phase_dispatch_opened" },
      body: {
        phase: "dispatch_opened",
        now: 1_780_545_000_000,
      },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.phase, "dispatch_opened");
    assert.equal(response.body?.ride?.status, "scheduled_dispatching");
    assert.equal(response.body?.ride?.studentStatusDetail, "assigning_driver");
    assert.equal(response.body?.ride?.scheduledDate, "2026-06-04");
    assert.equal(response.body?.ride?.scheduledTimeLabel, "6:20 AM");
    assert.equal(response.body?.ride?.scheduledDepartureAt, 1_780_548_000_000);
    assert.equal(response.body?.ride?.latestArrivalAt, 1_780_550_400_000);
    assert.equal(response.body?.ride?.dispatchAt, 1_780_544_400_000);
    assert.equal(
      countOutboxEvents(
        ctx.dbPath,
        "ride.status_changed",
        "ride_admin_phase_dispatch_opened"
      ),
      1
    );
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("advanceAdminScheduledRidePhase opens scheduled driver search and keeps acceptance path valid", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_phase_driver_search",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      status: "scheduled_dispatching",
      rideType: "shared",
      seatCount: 5,
      seatCapacity: 5,
      passengerCount: 3,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_544_400_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentStatusDetail: "assigning_driver",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.advanceAdminScheduledRidePhase({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_phase_driver_search" },
      body: {
        phase: "driver_search_opened",
        now: 1_780_545_000_000,
      },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.phase, "driver_search_opened");
    assert.equal(response.body?.ride?.status, "waiting");
    assert.equal(response.body?.ride?.studentStatusDetail, "assigning_driver");
    assert.equal(
      countOutboxEvents(
        ctx.dbPath,
        "ride.status_changed",
        "ride_admin_phase_driver_search"
      ),
      1
    );
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("openAdminScheduledRealDispatch opens real scheduled search and creates a pending offer", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    const deliveryNow = 1_780_544_000_000;
    await ctx.stores.rides.insertRide({
      id: "ride_admin_real_dispatch",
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
      seatCount: 6,
      seatCapacity: 6,
      passengerCount: 4,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_544_400_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentStatusDetail: "driver_assignment_pending",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    await ctx.stores.driverLocations.upsertLocation({
      driverId: "driver_real_dispatch_1",
      lat: 11.8503,
      lng: 13.1603,
      sampledAt: deliveryNow,
      updatedAt: deliveryNow,
      available: true,
    });

    const handler = adminController.openAdminScheduledRealDispatch({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      driverLocations: ctx.stores.driverLocations,
      driverDirectory: {
        async listRegisteredDrivers() {
          return [{ driverId: "driver_real_dispatch_1" }];
        },
      },
      logger: createTestLogger(),
      realtimePublisher: {
        async publishRideState() {
          return { ok: true };
        },
      },
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_real_dispatch" },
      body: {
        targetDriverId: "driver_real_dispatch_1",
        now: deliveryNow,
        offerWaitTimeoutMs: 2_000,
      },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.ok, true);
    assert.equal(response.body?.ride?.status, "waiting");
    assert.equal(response.body?.targetDriverOffered, true);
    assert.equal(response.body?.pendingOfferCount, 1);
    assert.deepEqual(response.body?.pendingDriverIds, ["driver_real_dispatch_1"]);
    assert.equal(countOutboxEvents(ctx.dbPath, "ride.requested", "ride_admin_real_dispatch"), 1);

    const offers = await ctx.stores.workflow.driverOffers.listByRideId("ride_admin_real_dispatch");
    assert.equal(countOutboxEvents(ctx.dbPath, "driver_offer.created", offers[0].id), 1);
    const deliveryEvent = getOutboxEvent(
      ctx.dbPath,
      "driver_offer.created",
      offers[0].id
    );
    assert.equal(deliveryEvent?.status, "pending");
    assert.equal(deliveryEvent?.attemptCount, 0);
    assert.equal(deliveryEvent?.availableAt, deliveryNow);
    assert.equal(deliveryEvent?.createdAt, deliveryNow);
    assert.equal(offers.length, 1);
    assert.equal(offers[0].driverId, "driver_real_dispatch_1");
    assert.equal(offers[0].status, "pending");
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("advanceAdminScheduledRidePhase is unavailable in production release env", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "production";

  try {
    await ctx.stores.rides.insertRide({
      id: "ride_admin_phase_blocked",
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
      passengerCount: 5,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_544_400_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      studentStatusDetail: "driver_assignment_pending",
      studentId: "student_1",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const handler = adminController.advanceAdminScheduledRidePhase({
      rides: ctx.stores.rides,
      workflow: ctx.stores.workflow,
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      params: { rideId: "ride_admin_phase_blocked" },
      body: { phase: "dispatch_opened" },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 404);
    assert.equal(response.body?.error, "Not found.");
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("inspectAdminScheduledNotification reports token presence and durable attempt status", async () => {
  const ctx = createTempSqliteStores();
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;

  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    const rideId = "ride_admin_notification_inspect";
    const studentId = "student_notification_inspect";
    const eventType = SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED;
    const dedupeKey = `${scheduledRideNotificationDedupeKey({
      rideId,
      eventType,
    })}:student:${studentId}`;

    await ctx.stores.fcmTokens.upsertToken({
      uid: studentId,
      token: "fcm_token_inspect",
      platform: "android",
      updatedAt: 1_780_900_000_000,
    });
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: studentId,
      notificationType: "scheduled_ride_status",
      rideId,
      eventType,
      dedupeKey,
      notification: { title: "Driver assigned", body: "Tap to see details." },
      data: {
        rideId,
        type: "scheduled_ride_status",
        scheduledEvent: eventType,
      },
      android: {
        notification: {
          channelId: "ride_requests_v2",
        },
      },
      availableAt: 1_780_900_000_000,
      createdAt: 1_780_900_000_000,
      maxAttempts: 5,
    });

    const handler = adminController.inspectAdminScheduledNotification({
      workflow: ctx.stores.workflow,
      fcmTokens: ctx.stores.fcmTokens,
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      query: {
        rideId,
        studentId,
        eventType,
      },
      headers: {
        "x-uniride-admin-secret": "test-admin-secret",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.rideId, rideId);
    assert.equal(response.body?.studentId, studentId);
    assert.equal(response.body?.eventType, eventType);
    assert.equal(response.body?.registeredTokenCount, 1);
    assert.equal(response.body?.expectedChannelId, "ride_requests_v2");
    assert.equal(response.body?.attempt?.status, "pending");
    assert.equal(response.body?.attempt?.eventType, eventType);
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
    ctx.cleanup();
  }
});

test("inspectAdminDriverOfferNotification reports offer and sent FCM attempt", async () => {
  const snapshotSecret = process.env.UNIRIDE_ADMIN_API_SECRET;
  const snapshotReleaseEnv = process.env.RELEASE_ENV;
  process.env.UNIRIDE_ADMIN_API_SECRET = "test-admin-secret";
  process.env.RELEASE_ENV = "staging";

  try {
    const rideId = "ride_driver_notification_inspect";
    const driverId = "driver_notification_inspect";
    const offerId = "offer_driver_notification_inspect";
    const handler = adminController.inspectAdminDriverOfferNotification({
      workflow: {
        driverOffers: {
          async listByRideId(requestedRideId) {
            assert.equal(requestedRideId, rideId);
            return [
              {
                id: offerId,
                rideId,
                driverId,
                status: "pending",
                createdAt: 1_780_900_000_000,
                updatedAt: 1_780_900_000_000,
              },
            ];
          },
        },
        notificationAttempts: {
          async getByDedupeKey(dedupeKey) {
            assert.equal(dedupeKey, `driver_ride_request:${offerId}`);
            return {
              id: "attempt_driver_notification_inspect",
              status: "sent",
              attemptCount: 1,
              maxAttempts: 5,
              sentAt: 1_780_900_001_000,
              notificationType: "driver_ride_request",
              rideId,
              eventType: "offer.created",
            };
          },
        },
      },
      fcmTokens: {
        async tokensForUid(uid) {
          assert.equal(uid, driverId);
          return ["fcm_driver_notification_inspect"];
        },
      },
      logger: createTestLogger(),
    });

    const response = await invokeHandler(handler, {
      query: { rideId, driverId },
      headers: { "x-uniride-admin-secret": "test-admin-secret" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.offerCreated, true);
    assert.equal(response.body?.offer?.id, offerId);
    assert.equal(response.body?.registeredTokenCount, 1);
    assert.equal(response.body?.expectedChannelId, "ride_requests_v2");
    assert.equal(response.body?.attempt?.status, "sent");
    assert.equal(response.body?.attempt?.notificationType, "driver_ride_request");
  } finally {
    if (snapshotSecret == null) {
      delete process.env.UNIRIDE_ADMIN_API_SECRET;
    } else {
      process.env.UNIRIDE_ADMIN_API_SECRET = snapshotSecret;
    }
    if (snapshotReleaseEnv == null) {
      delete process.env.RELEASE_ENV;
    } else {
      process.env.RELEASE_ENV = snapshotReleaseEnv;
    }
  }
});
