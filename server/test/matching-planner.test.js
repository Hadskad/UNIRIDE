const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildDispatchPolicyConfig,
  listAvailableDriversForDispatch,
  listAvailableDriversWithinRadius,
} = require("../services/matchingPlanner");

test("listAvailableDriversWithinRadius uses the PostGIS radius store path when available", async () => {
  const calls = [];
  const result = await listAvailableDriversWithinRadius({
    driverLocations: {
      async listAvailableWithinRadius(args) {
        calls.push(args);
        return [
          { driverId: "driver-far", distanceMeters: 900 },
          { driverId: "driver-near", distanceMeters: 100 },
          { driverId: "driver-outside", distanceMeters: 1001 },
          { driverId: "", distanceMeters: 50 },
        ];
      },
      async listAvailableSinceInBounds() {
        throw new Error("legacy bounding-box path should not be used");
      },
    },
    pickupLat: 11.85,
    pickupLng: 13.16,
    radiusMeters: 1000,
    nowMs: 100000,
    staleDriverMs: 90000,
    limit: 50,
  });

  assert.deepEqual(calls, [
    {
      pickupLat: 11.85,
      pickupLng: 13.16,
      radiusMeters: 1000,
      sinceMs: 10000,
      limit: 50,
    },
  ]);
  assert.deepEqual(result, [
    { driverId: "driver-near", distanceMeters: 100 },
    { driverId: "driver-far", distanceMeters: 900 },
  ]);
});

test("buildDispatchPolicyConfig reads the simplified dispatch env policy", () => {
  const config = buildDispatchPolicyConfig({
    DRIVER_STALE_MS: "120000",
    MAX_DRIVER_OFFERS_PER_RIDE: "25",
    DRIVER_OFFER_FALLBACK_DELAY_MS: "9000",
    ENABLE_ITERATIVE_RADIUS_DISPATCH: "false",
  });

  assert.deepEqual(config, {
    staleDriverMs: 120000,
    maxDriverOffersPerRide: 25,
    fallbackDelayMs: 9000,
    enableIterativeRadiusDispatch: false,
  });
});

test("listAvailableDriversForDispatch loads all drivers and caps in source order", async () => {
  const calls = [];
  const result = await listAvailableDriversForDispatch({
    driverLocations: {
      async listAvailableForDispatch(args) {
        calls.push(args);
        return [
          { driverId: "driver-first", lat: 11.86, lng: 13.18, updatedAt: 100050, available: false },
          { driverId: "driver-second", lat: 11.8502, lng: 13.1602, updatedAt: 100040, available: true },
          { driverId: "driver-third", lat: 11.8501, lng: 13.1601, updatedAt: 5000, available: false },
          { driverId: "driver-second", lat: 11.8502, lng: 13.1602, updatedAt: 100040, available: true },
        ];
      },
    },
    pickupLat: 11.85,
    pickupLng: 13.16,
    nowMs: 100000,
    staleDriverMs: 90000,
    maxDrivers: 2,
  });

  assert.deepEqual(calls, [{}]);
  assert.deepEqual(result, [
    { driverId: "driver-first", distanceMeters: result[0].distanceMeters },
    { driverId: "driver-second", distanceMeters: result[1].distanceMeters },
  ]);
  assert.equal(typeof result[0].distanceMeters, "number");
  assert.equal(typeof result[1].distanceMeters, "number");
});
