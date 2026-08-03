const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { apiObservability } = require("../services/apiObservability");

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

test("getCurrentOrLatestScheduledRideByStudent uses the scheduled recovery RPC after active lookup", async () => {
  const calls = [];
  let rpcCall = null;
  const fakeSupabase = {
    from(table) {
      calls.push(table);
      if (table === "rides") {
        return {
          _mode: "active-direct",
          select() {
            return this;
          },
          eq() {
            return this;
          },
          in(column) {
            this._mode = column === "id" ? "active-passenger-rides" : "active-direct";
            return this;
          },
          order() {
            return this;
          },
          limit() {
            return this;
          },
          async maybeSingle() {
            return { data: null, error: null };
          },
          then(resolve) {
            return Promise.resolve({
              data: [],
              error: null,
            }).then(resolve);
          },
        };
      }
      assert.equal(table, "ride_passengers");
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        then(resolve) {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
    },
    schema(name) {
      assert.equal(name, "api");
      return {
        async rpc(functionName, args) {
          rpcCall = { functionName, args };
          return {
            data: {
              id: "ride-new",
              pickup_name: "Gate",
              pickup_lat: 11.85,
              pickup_lng: 13.16,
              dest_lat: 11.86,
              dest_lng: 13.17,
              destination_name: "Library",
              status: "cancelled",
              ride_type: "shared",
              schedule_type: "scheduled",
              passenger_id: "passenger-new",
              passenger_status: "cancelled",
              passenger_seat_count: 2,
              created_at: 4000,
              updated_at: 5000,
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

    const ride = await stores.rides.getCurrentOrLatestScheduledRideByStudent("student-1", [
      "waiting",
      "accepted",
    ]);

    assert.equal(ride?.id, "ride-new");
    assert.equal(ride?.passengerId, "passenger-new");
    assert.equal(ride?.passengerStatus, "cancelled");
    assert.equal(ride?.passengerSeatCount, 2);
    assert.deepEqual(calls, ["rides", "ride_passengers"]);
    assert.deepEqual(rpcCall, {
      functionName: "get_current_or_latest_scheduled_ride",
      args: { p_student_id: "student-1" },
    });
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
      scheduledDispatchLeadMinutes: 60,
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
    assert.equal(rpcCall?.args?.p_scheduled_dispatch_lead_minutes, 60);
  });
});

test("getActiveRidePaymentContextByStudent uses one pricing RPC", async () => {
  let rpcCall = null;
  const fakeSupabase = {
    from() {
      throw new Error("table API should not be used for payment context.");
    },
    schema(name) {
      assert.equal(name, "api");
      return {
        async rpc(functionName, args) {
          rpcCall = { functionName, args };
          return {
            data: {
              hasActiveRide: true,
              rideId: "ride-shared",
              rideStatus: "in_progress",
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
    const context = await stores.rides.getActiveRidePaymentContextByStudent(
      "student-1",
      ["waiting", "in_progress"]
    );

    assert.deepEqual(context, {
      hasActiveRide: true,
      rideId: "ride-shared",
      rideStatus: "in_progress",
    });
    assert.deepEqual(rpcCall, {
      functionName: "get_student_active_ride_payment_context",
      args: {
        p_student_id: "student-1",
        p_active_statuses: ["waiting", "in_progress"],
      },
    });
  });
});

test("getActiveRidePaymentContextByStudentAndDriver uses one driver-matched RPC", async () => {
  let rpcCall = null;
  const fakeSupabase = {
    from() {
      throw new Error("table API should not be used for payment context.");
    },
    schema(name) {
      assert.equal(name, "api");
      return {
        async rpc(functionName, args) {
          rpcCall = { functionName, args };
          return {
            data: {
              hasActiveRide: true,
              rideId: "ride-driver-match",
              rideStatus: "accepted",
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
    const context =
      await stores.rides.getActiveRidePaymentContextByStudentAndDriver(
        "student-1",
        "driver-1",
        ["waiting", "in_progress"]
      );

    assert.deepEqual(context, {
      hasActiveRide: true,
      rideId: "ride-driver-match",
      rideStatus: "accepted",
    });
    assert.deepEqual(rpcCall, {
      functionName: "get_student_driver_active_ride_payment_context",
      args: {
        p_student_id: "student-1",
        p_driver_id: "driver-1",
        p_active_statuses: ["waiting", "in_progress"],
      },
    });
  });
});

test("workflow scheduledRideLifecycle.scheduleReminderJobs passes reminder timing", async () => {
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
          return { data: { ok: true, scheduledCount: 2 }, error: null };
        },
      };
    },
  };

  await withMockedSupabaseClient(fakeSupabase, async () => {
    const stores = await createSupabaseStores({
      supabaseUrl: "https://example.supabase.co",
      serviceKey: "service-role-key",
    });

    await stores.workflow.scheduledRideLifecycle.scheduleReminderJobs({
      rideId: "scheduled-timing-ride",
      scheduledDepartureAt: 1_780_548_000_000,
      now: 1_780_546_200_000,
      pickupReminderLeadMinutes: 30,
      finalReminderLeadMinutes: 10,
    });

    assert.equal(rpcCall?.functionName, "schedule_ride_reminder_jobs");
    assert.deepEqual(rpcCall?.args, {
      p_ride_id: "scheduled-timing-ride",
      p_scheduled_departure_at: 1_780_548_000_000,
      p_now: 1_780_546_200_000,
      p_pickup_reminder_lead_minutes: 30,
      p_final_reminder_lead_minutes: 10,
    });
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

test("workflow scheduledRideLifecycle.advanceDue passes scheduled config to Supabase RPC", async () => {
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
              enqueuedCount: 1,
              duplicateCount: 0,
              pickupApproaching20mCount: 0,
              pickupApproaching10mCount: 0,
              matchingFailedCount: 0,
              driverAssignmentFailedCount: 0,
              keepWaitingClosedCount: 1,
              rideIds: ["ride-1"],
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

    const result = await stores.workflow.scheduledRideLifecycle.advanceDue({
      now: 1_780_547_100_000,
      limit: 25,
      scheduledBatchCapacity: 50,
      scheduledDispatchLeadMinutes: 60,
      scheduledPickupReminderLeadMinutes: 30,
      scheduledFinalReminderLeadMinutes: 10,
      scheduledMatchingFailureLeadMinutes: 35,
      scheduledDriverAssignmentFailureLeadMinutes: 25,
      scheduledKeepWaitingEndLeadMinutes: 15,
    });

    assert.equal(result.keepWaitingClosedCount, 1);
    assert.equal(rpcCall?.functionName, "advance_scheduled_ride_lifecycle");
    assert.equal(rpcCall?.args?.p_now, 1_780_547_100_000);
    assert.equal(rpcCall?.args?.p_limit, 25);
    assert.equal(rpcCall?.args?.p_scheduled_batch_capacity, 50);
    assert.equal(rpcCall?.args?.p_scheduled_dispatch_lead_minutes, 60);
    assert.equal(rpcCall?.args?.p_pickup_reminder_lead_minutes, 30);
    assert.equal(rpcCall?.args?.p_final_reminder_lead_minutes, 10);
    assert.equal(rpcCall?.args?.p_matching_failure_lead_minutes, 35);
    assert.equal(rpcCall?.args?.p_driver_assignment_failure_lead_minutes, 25);
    assert.equal(rpcCall?.args?.p_keep_waiting_end_lead_minutes, 15);
  });
});

test("workflow scheduledGraceWindows.claimExpired calls Supabase grace-expiry RPC", async () => {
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
              missedCount: 1,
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

    const result = await stores.workflow.scheduledGraceWindows.claimExpired({
      now: 1_780_547_700_000,
      limit: 12,
    });

    assert.deepEqual(result, {
      ok: true,
      claimedCount: 1,
      missedCount: 1,
      rideIds: ["scheduled_rpc_ride"],
    });
    assert.equal(rpcCall?.functionName, "expire_scheduled_grace_windows");
    assert.deepEqual(rpcCall?.args, {
      p_now: 1_780_547_700_000,
      p_limit: 12,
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
    studentStatusDetail: "grace_window",
    graceWindowEndsAt: 1_780_547_700_000,
    keepWaitingUntil: 1_780_546_800_000,
    driverAssignmentFailureStartedAt: 1_780_546_200_000,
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
  assert.equal(payload.student_status_detail, "grace_window");
  assert.equal(payload.grace_window_ends_at, 1_780_547_700_000);
  assert.equal(payload.keep_waiting_until, 1_780_546_800_000);
  assert.equal(
    payload.driver_assignment_failure_started_at,
    1_780_546_200_000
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


test("createSupabaseStores records RPC observability results", async () => {
  apiObservability.reset();
  const logEntries = [];
  const logger = {
    info(entry) {
      logEntries.push({ level: "info", ...entry });
    },
    warn(entry) {
      logEntries.push({ level: "warn", ...entry });
    },
  };

  await withMockedSupabaseClient(
    {
      schema(name) {
        assert.equal(name, "api");
        return {
          async rpc(rpcName) {
            if (rpcName === "get_outbox_runtime_metrics") {
              return { data: { readyCount: 1 }, error: null };
            }
            return { data: { ok: true }, error: null };
          },
        };
      },
    },
    async () => {
      const stores = await createSupabaseStores({
        supabaseUrl: "https://example.supabase.co",
        serviceKey: "service-role-key",
        logger,
      });
      const result = await stores.runtime.getOutboxMetrics({ now: 123 });
      assert.equal(result.readyCount, 1);
    }
  );

  const snapshot = apiObservability.getSnapshot();
  assert.equal(snapshot.writes.rpc.get_outbox_runtime_metrics.successCount, 1);
  const rpcLog = logEntries.find((entry) => entry.event === "supabase_rpc_completed");
  assert.equal(rpcLog?.rpcName, "get_outbox_runtime_metrics");
  assert.equal(rpcLog?.ok, true);
  apiObservability.reset();
});
