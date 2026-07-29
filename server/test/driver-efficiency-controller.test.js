const test = require("node:test");
const assert = require("node:assert/strict");

const {
  encodeCursor,
  listAdminDriverEfficiency,
} = require("../driverEfficiencyController");
const { invokeHandler } = require("../test-support/helpers");

test("listAdminDriverEfficiency returns cohort metrics for a driver page", async () => {
  const directoryCalls = [];
  const handler = listAdminDriverEfficiency({
    now: () => 2_000_000,
    driverDirectory: {
      async listRegisteredDriversPage(input) {
        directoryCalls.push(input);
        return {
          drivers: [
            {
              driverId: "driver_1",
              name: "Driver One",
              phone: "+2348000000001",
              plateNumber: "ABC-123",
            },
            {
              driverId: "driver_2",
              name: "Driver Two",
              phone: null,
              plateNumber: null,
            },
          ],
          hasMore: true,
          nextCursor: "driver_2",
        };
      },
    },
    driverEfficiency: {
      async getSummary(input) {
        assert.deepEqual(input, { from: 1_000_000, to: 2_000_000 });
        return {
          acceptedCount: 5,
          completedCount: 3,
          driverCancellationCount: 1,
          trackingCompleteFrom: 900_000,
        };
      },
      async getMetricsForDriverIds(input) {
        assert.deepEqual(input, {
          driverIds: ["driver_1", "driver_2"],
          from: 1_000_000,
          to: 2_000_000,
        });
        return [
          {
            driverId: "driver_1",
            acceptedCount: 4,
            completedCount: 3,
            driverCancellationCount: 1,
          },
        ];
      },
    },
  });

  const response = await invokeHandler(handler, {
    auth: { uid: "admin_1" },
    query: {
      from: "1000000",
      to: "2000000",
      limit: "2",
      cursor: encodeCursor("driver_0"),
    },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(directoryCalls, [{ limit: 2, cursor: "driver_0" }]);
  assert.deepEqual(response.body?.summary, {
    accepted: 5,
    completed: 3,
    completionRate: 60,
    driverCancellations: 1,
    trackingCompleteFrom: 900_000,
  });
  assert.deepEqual(response.body?.drivers[0]?.metrics, {
    accepted: 4,
    completed: 3,
    completionRate: 75,
    driverCancellations: 1,
  });
  assert.deepEqual(response.body?.drivers[1]?.metrics, {
    accepted: 0,
    completed: 0,
    completionRate: null,
    driverCancellations: 0,
  });
  assert.equal(response.body?.pageInfo?.hasMore, true);
  assert.equal(typeof response.body?.pageInfo?.nextCursor, "string");
  assert.deepEqual(response.body?.range, {
    from: 1_000_000,
    to: 2_000_000,
    cohort: "accepted_at",
  });
});

test("listAdminDriverEfficiency rejects invalid and excessive ranges", async () => {
  const handler = listAdminDriverEfficiency({
    driverDirectory: {
      async listRegisteredDriversPage() {
        throw new Error("must not run");
      },
    },
    driverEfficiency: {
      async getSummary() {
        throw new Error("must not run");
      },
      async getMetricsForDriverIds() {
        throw new Error("must not run");
      },
    },
  });

  const reversed = await invokeHandler(handler, {
    query: { from: "2000", to: "1000" },
  });
  assert.equal(reversed.statusCode, 400);
  assert.equal(reversed.body?.error, "to must be later than from.");

  const badCursor = await invokeHandler(handler, {
    query: { from: "1000", to: "2000", cursor: "not-a-cursor" },
  });
  assert.equal(badCursor.statusCode, 400);
  assert.equal(badCursor.body?.error, "cursor is invalid.");
});

test("listAdminDriverEfficiency reports unavailable storage explicitly", async () => {
  const handler = listAdminDriverEfficiency({});
  const response = await invokeHandler(handler, { query: {} });
  assert.equal(response.statusCode, 503);
  assert.equal(
    response.body?.error,
    "Driver efficiency reporting is unavailable."
  );
});
