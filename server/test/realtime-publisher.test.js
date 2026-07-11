const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildBroadcastEndpoint,
  createRealtimePublisher,
} = require("../services/realtimePublisher");

test("buildBroadcastEndpoint normalizes the Supabase REST broadcast endpoint", () => {
  assert.equal(
    buildBroadcastEndpoint("https://example.supabase.co/"),
    "https://example.supabase.co/realtime/v1/api/broadcast"
  );
  assert.equal(buildBroadcastEndpoint(""), null);
});

test("createRealtimePublisher disabled mode skips network publishing", async () => {
  let calls = 0;
  const publisher = await createRealtimePublisher({
    enabled: false,
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, async text() { return ""; } };
    },
  });

  const result = await publisher.publishRideState({
    rideId: "ride_1",
    event: "ride.accepted",
    payload: { rideId: "ride_1" },
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(calls, 0);

  const driverOfferResult = await publisher.publishDriverOfferOrThrow({
    driverId: "driver_1",
    event: "offer.created",
    payload: { offerId: "offer_1" },
  });

  assert.equal(driverOfferResult.ok, true);
  assert.equal(driverOfferResult.skipped, true);
  assert.equal(calls, 0);
});

test("publishRideState sends one REST broadcast message to the ride topic", async () => {
  const requests = [];
  const publisher = await createRealtimePublisher({
    enabled: true,
    supabaseUrl: "https://example.supabase.co/",
    serviceKey: "service_role_secret",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 202,
        async text() {
          return '{"ok":true}';
        },
      };
    },
  });

  const result = await publisher.publishRideState({
    rideId: "ride_live",
    event: "driver.location_updated",
    payload: { rideId: "ride_live", driverId: "driver_1", lat: 11.85, lng: 13.16 },
  });

  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    "https://example.supabase.co/realtime/v1/api/broadcast"
  );
  assert.equal(requests[0].options.method, "POST");
  assert.equal(requests[0].options.headers.apikey, "service_role_secret");
  assert.equal(
    requests[0].options.headers.authorization,
    "Bearer service_role_secret"
  );
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    messages: [
      {
        topic: "ride:ride_live:state",
        event: "driver.location_updated",
        private: true,
        payload: {
          rideId: "ride_live",
          driverId: "driver_1",
          lat: 11.85,
          lng: 13.16,
        },
      },
    ],
  });
});

test("publishDriverOffer sends one REST broadcast message to the driver topic", async () => {
  const requests = [];
  const publisher = await createRealtimePublisher({
    enabled: true,
    supabaseUrl: "https://example.supabase.co",
    serviceKey: "service_role_secret",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true,
        status: 202,
        async text() {
          return "";
        },
      };
    },
  });

  const result = await publisher.publishDriverOffer({
    driverId: "driver_1",
    event: "offer.created",
    payload: { offerId: "offer_1" },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    messages: [
      {
        topic: "driver:driver_1:offers",
        event: "offer.created",
        private: true,
        payload: { offerId: "offer_1" },
      },
    ],
  });
});

test("publishRideStateOrThrow throws when REST broadcast is rejected", async () => {
  const publisher = await createRealtimePublisher({
    enabled: true,
    supabaseUrl: "https://example.supabase.co",
    serviceKey: "service_role_secret",
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      async text() {
        return "server error";
      },
    }),
  });

  await assert.rejects(
    () =>
      publisher.publishRideStateOrThrow({
        rideId: "ride_1",
        event: "ride.completed",
        payload: { rideId: "ride_1" },
      }),
    /Realtime REST broadcast returned HTTP 500/
  );
});

test("publishDriverOfferOrThrow throws when REST broadcast is rejected", async () => {
  const publisher = await createRealtimePublisher({
    enabled: true,
    supabaseUrl: "https://example.supabase.co",
    serviceKey: "service_role_secret",
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async text() {
        return "temporarily unavailable";
      },
    }),
  });

  await assert.rejects(
    () =>
      publisher.publishDriverOfferOrThrow({
        driverId: "driver_1",
        event: "offer.created",
        payload: { offerId: "offer_1" },
      }),
    /Realtime REST broadcast returned HTTP 503/
  );
});

test("createRealtimePublisher enabled mode requires Supabase credentials", async () => {
  await assert.rejects(
    () => createRealtimePublisher({ enabled: true, supabaseUrl: "", serviceKey: "" }),
    /requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/
  );
});
