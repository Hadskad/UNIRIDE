const test = require("node:test");
const assert = require("node:assert/strict");

const rideController = require("../rideController");
const {
  CONFIG_KEYS,
  createSharedScheduledPolicyReader,
  normalizeSharedScheduledPolicy,
} = require("../services/sharedScheduledPolicy");
const { invokeHandler, createTestLogger, createTestNotificationService } = require("../test-support/helpers");
const fixture = require("../../test/fixtures/shared_scheduled_policy.json");

function rawFixturePolicy() {
  return {
    sharedRideSeatCapacity: fixture.sharedRide.seatCapacity,
    ...fixture.sharedScheduledRide,
  };
}

function normalizedFixturePolicy(overrides = {}) {
  return normalizeSharedScheduledPolicy({
    ...rawFixturePolicy(),
    ...overrides,
  });
}

function fixtureConfigStore(onRead) {
  const raw = rawFixturePolicy();
  const fieldsByKey = new Map(
    Object.entries(CONFIG_KEYS).map(([field, key]) => [key, field])
  );
  return {
    async getConfigs(keys) {
      onRead?.(keys);
      return keys.map((key) => {
        const value = raw[fieldsByKey.get(key)];
        return {
          key,
          valueInt:
            typeof value === "number" ? value : typeof value === "boolean" ? Number(value) : null,
          valueText: typeof value === "string" ? value : null,
          updatedAt: 1234,
        };
      });
    },
  };
}

function scheduledBody(overrides = {}) {
  const departureAt = Date.UTC(2026, 5, 1, 7, 0);
  return {
    id: "policy_fixture_ride",
    pickupId: "gate",
    pickupLat: 11.85,
    pickupLng: 13.16,
    pickupName: "Gate",
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.17,
    destinationName: "Library",
    rideType: "shared",
    seatCount: 1,
    scheduleType: "scheduled",
    scheduledDate: "2026-06-01",
    scheduledTimeLabel: "8:00 AM",
    scheduledDepartureAt: departureAt,
    latestArrivalAt: departureAt + 35 * 60_000,
    dispatchAt: departureAt - 45 * 60_000,
    ...overrides,
  };
}

function createPolicyHandler(policy) {
  return rideController.createRideRequest({
    logger: createTestLogger(),
    notificationService: createTestNotificationService(),
    policyReader: async () => policy,
  });
}

test("ride config exposes the complete shared scheduled policy with one bulk read", async () => {
  let bulkReads = 0;
  const policyReader = createSharedScheduledPolicyReader({
    configStore: fixtureConfigStore((keys) => {
      bulkReads += 1;
      assert.equal(keys.length, Object.keys(CONFIG_KEYS).length);
    }),
    now: () => 10_000,
  });
  const handler = rideController.getRideConfig({ policyReader });

  const [first, second] = await Promise.all([
    invokeHandler(handler),
    invokeHandler(handler),
  ]);

  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.sharedRide, fixture.sharedRide);
  assert.deepEqual(first.body.sharedScheduledRide, fixture.sharedScheduledRide);
  assert.deepEqual(second.body.sharedScheduledRide, fixture.sharedScheduledRide);
  assert.equal(bulkReads, 1);
});

test("server rejection rules match the mobile-visible policy fixture", async () => {
  const originalNow = Date.now;
  try {
    const policy = normalizedFixturePolicy();
    const handler = createPolicyHandler(policy);

    Date.now = () => Date.UTC(2026, 5, 1, 6, 5);
    const cutoff = await invokeHandler(handler, {
      body: scheduledBody(),
      user: { uid: "fixture_cutoff_student" },
    });
    assert.equal(cutoff.statusCode, 400);
    assert.equal(cutoff.body?.code, "SCHEDULED_CUTOFF_PASSED");

    Date.now = () => Date.UTC(2026, 5, 1, 5, 0);
    const offGrid = await invokeHandler(handler, {
      body: scheduledBody({
        id: "policy_fixture_off_grid",
        scheduledTimeLabel: "8:15 AM",
      }),
      user: { uid: "fixture_off_grid_student" },
    });
    assert.equal(offGrid.statusCode, 400);
    assert.equal(offGrid.body?.code, "INVALID_SCHEDULED_RIDE");

    const tamperedTimestamp = await invokeHandler(handler, {
      body: scheduledBody({
        id: "policy_fixture_tampered",
        dispatchAt: Date.UTC(2026, 5, 1, 6, 16),
      }),
      user: { uid: "fixture_tampered_student" },
    });
    assert.equal(tamperedTimestamp.statusCode, 400);
    assert.equal(tamperedTimestamp.body?.code, "INVALID_SCHEDULED_RIDE_POLICY");
  } finally {
    Date.now = originalNow;
  }
});

test("disabled shared scheduled policy is rejected before workflow access", async () => {
  const handler = createPolicyHandler(
    normalizedFixturePolicy({ enabled: false })
  );
  const response = await invokeHandler(handler, {
    body: scheduledBody(),
    user: { uid: "fixture_disabled_student" },
  });

  assert.equal(response.statusCode, 503);
  assert.equal(response.body?.code, "SCHEDULED_RIDE_DISABLED");
});

test("policy reader keeps a stale policy when a refresh fails", async () => {
  let shouldFail = false;
  let now = 1_000;
  const store = fixtureConfigStore(() => {
    if (shouldFail) throw new Error("config unavailable");
  });
  const reader = createSharedScheduledPolicyReader({
    configStore: store,
    now: () => now,
    cacheTtlMs: 10,
  });

  const initial = await reader();
  shouldFail = true;
  now = 2_000;
  const stale = await reader();

  assert.equal(initial.intervalMinutes, 30);
  assert.equal(stale, initial);
});

test("database capacity drift returns a clear seat-count rejection", async () => {
  const originalNow = Date.now;
  try {
    Date.now = () => Date.UTC(2026, 5, 1, 5, 0);
    const stalePolicy = normalizedFixturePolicy({
      sharedRideSeatCapacity: 7,
    });
    const handler = rideController.createRideRequest({
      rides: {},
      workflow: {
        rides: {
          async createRideRequest() {
            return {
              ok: false,
              reason: "invalid_shared_request",
              seatCapacity: 6,
              requestedSeats: 7,
            };
          },
        },
      },
      logger: createTestLogger(),
      notificationService: createTestNotificationService(),
      policyReader: async () => stalePolicy,
      hybridFlags: {
        outboxWriteEnabled: true,
        legacySideEffectsEnabled: false,
      },
    });

    const response = await invokeHandler(handler, {
      body: scheduledBody({ seatCount: 7 }),
      user: { uid: "fixture_capacity_drift_student" },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.body?.code, "INVALID_SHARED_SEAT_COUNT");
    assert.equal(response.body?.seatCapacity, 6);
    assert.match(response.body?.error ?? "", /between 1 and 6/);
  } finally {
    Date.now = originalNow;
  }
});
