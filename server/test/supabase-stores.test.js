const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const {
  availableDriverWithinRadiusFromRpc,
  createSupabaseStores,
  driverLocationGeographyEwkt,
  driverLocationToDb,
  driverOfferDraftToRpcJson,
  ridePickupGeographyEwkt,
  rideToDb,
} = require("../storage/supabaseStores");

async function withMockedSupabaseClient(fakeSupabase, fn) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === "@supabase/supabase-js") {
      return {
        createClient() {
          return fakeSupabase;
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return await fn();
  } finally {
    Module._load = originalLoad;
  }
}

function createResolvedQuery(result) {
  return {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    in() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return this;
    },
    async maybeSingle() {
      return result;
    },
  };
}

test("driverOfferDraftToRpcJson maps worker offer drafts to apply_search_dispatch payload", () => {
  const payload = driverOfferDraftToRpcJson({
    driverId: "driver-1",
    searchStep: 2,
    distanceMeters: 345.6,
    pickupName: "Pickup",
    pickupLat: 6.1,
    pickupLng: 3.1,
    destinationName: "Destination",
    destLat: 6.2,
    destLng: 3.2,
    scheduledTimeLabel: "Now",
    scheduleType: "scheduled",
    scheduledDate: "2026-06-04",
    scheduledDepartureAt: 1_780_548_000_000,
    latestArrivalAt: 1_780_550_400_000,
    dispatchAt: 1_780_547_100_000,
    scheduleGroupKey: "pickup:destination:2026-06-04:1780548000000",
    farePreviewNaira: 1200,
    farePreviewMessage: "Estimated fare",
  });

  assert.deepEqual(payload, {
    driver_id: "driver-1",
    search_step: 2,
    distance_meters: 345.6,
    pickup_name: "Pickup",
    pickup_lat: 6.1,
    pickup_lng: 3.1,
    destination_name: "Destination",
    dest_lat: 6.2,
    dest_lng: 3.2,
    scheduled_time_label: "Now",
    ride_type: "private",
    seat_count: 1,
    passenger_count: 1,
    seat_capacity: 1,
    schedule_type: "scheduled",
    scheduled_date: "2026-06-04",
    scheduled_departure_at: 1_780_548_000_000,
    latest_arrival_at: 1_780_550_400_000,
    dispatch_at: 1_780_547_100_000,
    schedule_group_key: "pickup:destination:2026-06-04:1780548000000",
    fare_preview_naira: 1200,
    fare_preview_message: "Estimated fare",
  });
});

test("driverLocationToDb writes a PostGIS geography point from lng/lat", () => {
  const payload = driverLocationToDb({
    driverId: "driver-1",
    lat: 11.855,
    lng: 13.152,
    sampledAt: 123,
    updatedAt: 456,
    available: true,
  });

  assert.deepEqual(payload, {
    driver_id: "driver-1",
    lat: 11.855,
    lng: 13.152,
    location_geog: "SRID=4326;POINT(13.152 11.855)",
    sampled_at: 123,
    updated_at: 456,
    available: true,
  });
  assert.equal(
    driverLocationGeographyEwkt({ lat: 11.855, lng: 13.152 }),
    "SRID=4326;POINT(13.152 11.855)"
  );
});

test("driverLocationToDb rejects invalid coordinates before persistence", () => {
  assert.throws(
    () =>
      driverLocationToDb({
        driverId: "driver-1",
        lat: 91,
        lng: 13.152,
        updatedAt: 456,
        available: true,
      }),
    /Invalid driver location coordinates/
  );
});

test("availableDriverWithinRadiusFromRpc maps PostGIS RPC rows", () => {
  assert.deepEqual(
    availableDriverWithinRadiusFromRpc({
      driver_id: "driver-1",
      distance_meters: 123.45,
    }),
    {
      driverId: "driver-1",
      distanceMeters: 123.45,
    }
  );

  assert.equal(
    availableDriverWithinRadiusFromRpc({
      driver_id: "",
      distance_meters: 123.45,
    }),
    null
  );
  assert.equal(
    availableDriverWithinRadiusFromRpc({
      driver_id: "driver-1",
      distance_meters: -1,
    }),
    null
  );
});

test("getLatestActiveRideByStudent skips passenger lookup when direct active ride exists", async () => {
  const queriedTables = [];
  const directRide = {
    id: "ride-direct",
    pickup_name: "Female Hostel",
    pickup_lat: 11.85,
    pickup_lng: 13.16,
    dest_lat: 11.86,
    dest_lng: 13.17,
    destination_name: "Library",
    status: "waiting",
    student_id: "student-1",
    created_at: 1000,
    updated_at: 2000,
  };
  const fakeSupabase = {
    from(table) {
      queriedTables.push(table);
      if (table === "ride_passengers") {
        throw new Error("ride_passengers should not be queried when direct ride exists.");
      }
      assert.equal(table, "rides");
      return createResolvedQuery({ data: directRide, error: null });
    },
    schema() {
      throw new Error("RPC schema should not be used in this test.");
    },
  };

  await withMockedSupabaseClient(fakeSupabase, async () => {
    const stores = await createSupabaseStores({
      supabaseUrl: "https://example.supabase.co",
      serviceKey: "service-role-key",
    });

    const ride = await stores.rides.getLatestActiveRideByStudent("student-1", [
      "waiting",
      "accepted",
    ]);

    assert.equal(ride?.id, "ride-direct");
    assert.deepEqual(queriedTables, ["rides"]);
  });
});

test("workflow createRideRequest passes shared scheduled batch capacity to Supabase RPC", async () => {
  let rpcCall = null;
  const fakeSupabase = {
    from() {
      throw new Error("table API should not be used in this test.");
    },
    schema(name) {
      assert.equal(name, "api");
      return {
        async rpc(functionName, args) {
          rpcCall = { functionName, args };
          return {
            data: { ok: true, rideId: args.p_ride_id, status: "waiting_for_match" },
            error: null,
          };
        },
      };
    },
  };

  await withMockedSupabaseClient(fakeSupabase, async () => {
    const stores = await createSupabaseStores({
      supabaseUrl: "https://example.supabase.co",
      serviceKey: "service-role-key",
    });

    const result = await stores.workflow.rides.createRideRequest({
      rideId: "scheduled_rpc_ride",
      pickupId: "female_hostel",
      pickupName: "Female Hostel",
      pickupLat: 11.85,
      pickupLng: 13.16,
      destinationId: "library",
      destLat: 11.86,
      destLng: 13.17,
      destinationName: "Library",
      studentId: "student-rpc",
      studentName: "Ada",
      studentPhone: "+2348000000000",
      scheduledTimeLabel: "6:20 AM",
      rideType: "shared",
      seatCount: 2,
      seatCapacity: 5,
      scheduleType: "scheduled",
      scheduledDate: "2026-06-04",
      scheduledDepartureAt: 1_780_548_000_000,
      latestArrivalAt: 1_780_550_400_000,
      dispatchAt: 1_780_547_100_000,
      scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
      scheduledBatchCapacity: 50,
      createdAt: 123,
      updatedAt: 456,
      stepMeters: 500,
      maxMeters: 3000,
      stepIntervalMs: 30_000,
    });

    assert.equal(result?.ok, true);
    assert.equal(rpcCall?.functionName, "create_ride_request");
    assert.equal(rpcCall?.args?.p_schedule_type, "scheduled");
    assert.equal(rpcCall?.args?.p_scheduled_batch_capacity, 50);
  });
});

test("workflow scheduledDispatch.claimDue calls Supabase dispatch RPC with matching config", async () => {
  let rpcCall = null;
  const fakeSupabase = {
    from() {
      throw new Error("table API should not be used in this test.");
    },
    schema(name) {
      assert.equal(name, "api");
      return {
        async rpc(functionName, args) {
          rpcCall = { functionName, args };
          return {
            data: {
              ok: true,
              claimedCount: 1,
              dispatchedCount: 1,
              enqueuedCount: 1,
              rideIds: ["scheduled_rpc_ride"],
            },
            error: null,
          };
        },
      };
    },
  };

  await withMockedSupabaseClient(fakeSupabase, async () => {
    const stores = await createSupabaseStores({
      supabaseUrl: "https://example.supabase.co",
      serviceKey: "service-role-key",
    });

    const result = await stores.workflow.scheduledDispatch.claimDue({
      now: 1_780_547_100_000,
      limit: 25,
      stepMeters: 500,
      maxMeters: 5000,
      stepIntervalMs: 30_000,
    });

    assert.deepEqual(result, {
      ok: true,
      claimedCount: 1,
      dispatchedCount: 1,
      enqueuedCount: 1,
      rideIds: ["scheduled_rpc_ride"],
    });
    assert.equal(rpcCall?.functionName, "dispatch_due_scheduled_rides");
    assert.deepEqual(rpcCall?.args, {
      p_now: 1_780_547_100_000,
      p_limit: 25,
      p_step_meters: 500,
      p_max_meters: 5000,
      p_step_interval_ms: 30_000,
    });
  });
});

test("rideToDb writes a PostGIS pickup geography point from lng/lat", () => {
  const payload = rideToDb({
    id: "ride-1",
    pickupId: "female_hostel",
    pickupName: "Female Hostel",
    pickupLat: 11.855,
    pickupLng: 13.152,
    destinationId: "library",
    destLat: 11.86,
    destLng: 13.16,
    destinationName: "Library",
    status: "waiting",
    studentId: "student-1",
    studentName: "Ada",
    studentPhone: "+2348000000000",
    scheduledTimeLabel: null,
    scheduleType: "scheduled",
    scheduledDate: "2026-06-04",
    scheduledDepartureAt: 1_780_548_000_000,
    latestArrivalAt: 1_780_550_400_000,
    dispatchAt: 1_780_547_100_000,
    scheduleGroupKey: "female_hostel:library:2026-06-04:1780548000000",
    driverId: null,
    driverName: null,
    driverPhone: null,
    vehicleInfo: null,
    createdAt: 123,
    updatedAt: 456,
  });

  assert.equal(payload.pickup_lat, 11.855);
  assert.equal(payload.pickup_lng, 13.152);
  assert.equal(payload.pickup_geog, "SRID=4326;POINT(13.152 11.855)");
  assert.equal(payload.schedule_type, "scheduled");
  assert.equal(payload.scheduled_date, "2026-06-04");
  assert.equal(payload.scheduled_departure_at, 1_780_548_000_000);
  assert.equal(payload.latest_arrival_at, 1_780_550_400_000);
  assert.equal(payload.dispatch_at, 1_780_547_100_000);
  assert.equal(
    payload.schedule_group_key,
    "female_hostel:library:2026-06-04:1780548000000"
  );
  assert.equal(
    ridePickupGeographyEwkt({ pickupLat: 11.855, pickupLng: 13.152 }),
    "SRID=4326;POINT(13.152 11.855)"
  );
});

test("rideToDb rejects invalid pickup coordinates before persistence", () => {
  assert.throws(
    () =>
      rideToDb({
        id: "ride-1",
        pickupName: "Female Hostel",
        pickupLat: 11.855,
        pickupLng: 181,
        destLat: 11.86,
        destLng: 13.16,
        destinationName: "Library",
        status: "waiting",
        createdAt: 123,
        updatedAt: 456,
      }),
    /Invalid ride pickup coordinates/
  );
});
