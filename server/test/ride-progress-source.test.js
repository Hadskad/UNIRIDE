const test = require("node:test");
const assert = require("node:assert/strict");

const rideController = require("../rideController");
const {
  createTempSqliteStores,
  createTestLogger,
  createTestNotificationService,
  invokeHandler,
} = require("../test-support/helpers");

function buildRideBody(overrides = {}) {
  return {
    id: "ride_progress_source",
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

test("getRideStatus uses durable ride_search_state when HYBRID_RIDE_PROGRESS_SOURCE=hybrid", async () => {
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
        rideProgressSource: "hybrid",
      },
    });
    const getStatusHandler = rideController.getRideStatus({
      rides: ctx.stores.rides,
      rideNotifications: ctx.stores.rideNotifications,
      workflow: ctx.stores.workflow,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
        rideProgressSource: "hybrid",
      },
    });

    const created = await invokeHandler(createHandler, {
      body: buildRideBody(),
      user: { uid: "student_1" },
    });
    assert.equal(created.statusCode, 201);

    await ctx.stores.workflow.rideSearchState.applyDispatch({
      rideId: "ride_progress_source",
      currentStep: 2,
      currentRadiusMeters: 2000,
      nextExpansionAt: Date.now() + 25_000,
      updatedAt: Date.now(),
      notificationStep: null,
      notificationAt: null,
      offers: [],
    });

    const status = await invokeHandler(getStatusHandler, {
      params: { rideId: "ride_progress_source" },
      user: { uid: "student_1" },
    });

    assert.equal(status.statusCode, 200);
    assert.equal(status.body?.searchProgress?.currentStep, 2);
    assert.equal(status.body?.searchProgress?.currentRadiusMeters, 2000);
  } finally {
    ctx.cleanup();
  }
});
