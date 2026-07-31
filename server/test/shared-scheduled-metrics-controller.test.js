const assert = require("node:assert/strict");
const test = require("node:test");

const {
  getAdminSharedScheduledMetrics,
} = require("../sharedScheduledMetricsController");
const { invokeHandler } = require("../test-support/helpers");

test("admin shared scheduled metrics returns validated booking cohorts", async () => {
  const handler = getAdminSharedScheduledMetrics({
    now: () => 2_000_000,
    sharedScheduledMetrics: {
      async getDashboard(input) {
        assert.deepEqual(input, {
          from: 1_000_000,
          to: 2_000_000,
          asOf: 2_000_000,
          routeOffset: 0,
          routeLimit: 50,
        });
        return {
          totalRideRequests: 10,
          servedCount: 3,
          groupedCount: 5,
          groupingFailureCount: 2,
          batchFullErrorCount: 1,
          notGroupedCount: 5,
          trackingCompleteFrom: 900_000,
          effectiveFrom: 1_000_000,
          coverageComplete: true,
          calculatedAt: 2_000_000,
          unattributedRequestCount: 0,
          routeTotalRows: 1,
          demandByRoute: [{
            weekday: 1,
            slotMinutes: 600,
            pickupId: "gate",
            pickupName: "Gate",
            destinationId: "library",
            destinationName: "Library",
            requested: 10,
            grouped: 5,
            assigningDriver: 2,
            driverAssigned: 1,
            notGrouped: 5,
          }],
          demandByTime: [{
            weekday: 1,
            slotMinutes: 600,
            requested: 10,
            served: 3,
            batchFull: 1,
          }],
        };
      },
    },
  });

  const response = await invokeHandler(handler, {
    auth: { uid: "admin_1" },
    query: { from: "1000000", to: "2000000" },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body?.range, {
    from: 1_000_000,
    to: 2_000_000,
    effectiveFrom: 1_000_000,
    cohort: "attempted_at",
  });
  assert.deepEqual(response.body?.summary, {
    totalRideRequests: 10,
    served: 3,
    grouped: 5,
    groupingFailures: 2,
    batchFullErrors: 1,
    notGrouped: 5,
    trackingCompleteFrom: 900_000,
    coverageComplete: true,
    calculatedAt: 2_000_000,
  });
  assert.equal(response.body?.demandByRoute?.length, 1);
  assert.equal(response.body?.demandByTime?.length, 1);
  assert.deepEqual(response.body?.routePage, {
    offset: 0,
    limit: 50,
    totalRows: 1,
    hasPrevious: false,
    hasNext: false,
  });
  assert.equal(
    response.headers["Cache-Control"],
    "private, no-store, max-age=0"
  );
});

test("admin shared scheduled metrics reports partial forward-only coverage", async () => {
  const handler = getAdminSharedScheduledMetrics({
    now: () => 2_000_000,
    sharedScheduledMetrics: {
      async getDashboard() {
        return {
          totalRideRequests: 0,
          servedCount: 0,
          groupedCount: 0,
          groupingFailureCount: 0,
          batchFullErrorCount: 0,
          notGroupedCount: 0,
          trackingCompleteFrom: 1_500_000,
          effectiveFrom: 1_500_000,
          coverageComplete: false,
          calculatedAt: 2_000_000,
          unattributedRequestCount: 0,
          routeTotalRows: 0,
          demandByRoute: [],
          demandByTime: [],
        };
      },
    },
  });

  const response = await invokeHandler(handler, {
    query: { from: "1000000", to: "2000000" },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body?.range?.effectiveFrom, 1_500_000);
  assert.equal(response.body?.summary?.coverageComplete, false);
});

test("admin shared scheduled metrics rejects invalid ranges and inconsistent totals", async () => {
  const unavailable = await invokeHandler(getAdminSharedScheduledMetrics({}), {
    query: {},
  });
  assert.equal(unavailable.statusCode, 503);

  const invalidRangeHandler = getAdminSharedScheduledMetrics({
    sharedScheduledMetrics: {
      async getDashboard() {
        throw new Error("must not run");
      },
    },
  });
  const invalidRange = await invokeHandler(invalidRangeHandler, {
    query: { from: "2000", to: "1000" },
  });
  assert.equal(invalidRange.statusCode, 400);
  const invalidPagination = await invokeHandler(invalidRangeHandler, {
    query: { from: "1000", to: "2000", routeLimit: "101" },
  });
  assert.equal(invalidPagination.statusCode, 400);

  const inconsistentHandler = getAdminSharedScheduledMetrics({
    now: () => 2_000_000,
    sharedScheduledMetrics: {
      async getDashboard() {
        return {
          totalRideRequests: 2,
          servedCount: 2,
          groupedCount: 1,
          groupingFailureCount: 0,
          batchFullErrorCount: 0,
          notGroupedCount: 1,
          trackingCompleteFrom: 0,
          effectiveFrom: 1_000_000,
          coverageComplete: true,
          calculatedAt: 2_000_000,
          unattributedRequestCount: 0,
          routeTotalRows: 0,
          demandByRoute: [],
          demandByTime: [],
        };
      },
    },
  });
  const inconsistent = await invokeHandler(inconsistentHandler, {
    query: { from: "1000000", to: "2000000" },
  });
  assert.equal(inconsistent.statusCode, 500);
});

test("admin shared scheduled metrics rejects overlapping route driver states", async () => {
  const handler = getAdminSharedScheduledMetrics({
    now: () => 2_000_000,
    sharedScheduledMetrics: {
      async getDashboard() {
        return {
          totalRideRequests: 1,
          servedCount: 0,
          groupedCount: 1,
          groupingFailureCount: 0,
          batchFullErrorCount: 0,
          notGroupedCount: 0,
          trackingCompleteFrom: 0,
          effectiveFrom: 1_000_000,
          coverageComplete: true,
          calculatedAt: 2_000_000,
          unattributedRequestCount: 0,
          routeTotalRows: 1,
          demandByRoute: [{
            weekday: 1,
            slotMinutes: 600,
            pickupId: "gate",
            pickupName: "Gate",
            destinationId: "library",
            destinationName: "Library",
            requested: 1,
            grouped: 1,
            assigningDriver: 1,
            driverAssigned: 1,
            notGrouped: 0,
          }],
          demandByTime: [{
            weekday: 1,
            slotMinutes: 600,
            requested: 1,
            served: 0,
            batchFull: 0,
          }],
        };
      },
    },
  });

  const response = await invokeHandler(handler, {
    query: { from: "1000000", to: "2000000" },
  });
  assert.equal(response.statusCode, 500);
});
