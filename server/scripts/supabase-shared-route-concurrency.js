const assert = require("node:assert/strict");
const { Client } = require("pg");

const DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function databaseUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    DEFAULT_DATABASE_URL
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function client() {
  const db = new Client({ connectionString: databaseUrl() });
  await db.connect();
  return db;
}

async function cleanupRoute(db, pickupId, destinationId) {
  await db.query(
    `
    delete from public.ride_passengers
     where ride_id in (
       select id from public.rides where pickup_id = $1 and destination_id = $2
     )
    `,
    [pickupId, destinationId]
  );
  await db.query(
    `
    delete from internal.driver_offers
     where ride_id in (
       select id from public.rides where pickup_id = $1 and destination_id = $2
     )
    `,
    [pickupId, destinationId]
  );
  await db.query(
    `
    delete from internal.ride_search_state
     where ride_id in (
       select id from public.rides where pickup_id = $1 and destination_id = $2
     )
    `,
    [pickupId, destinationId]
  );
  await db.query(
    `
    delete from internal.outbox_events
     where aggregate_id in (
       select id from public.rides where pickup_id = $1 and destination_id = $2
     )
    `,
    [pickupId, destinationId]
  );
  await db.query("delete from public.rides where pickup_id = $1 and destination_id = $2", [
    pickupId,
    destinationId,
  ]);
}

async function createSharedRide(db, {
  rideId,
  pickupId,
  destinationId,
  studentId,
  seatCount,
  createdAt,
}) {
  const result = await db.query(
    `
    select api.create_ride_request(
      $1::text,
      $2::text,
      $3::text,
      11.855::double precision,
      13.152::double precision,
      $4::text,
      11.86::double precision,
      13.16::double precision,
      $5::text,
      $6::text,
      $7::text,
      '+2348000000999'::text,
      null::text,
      'shared'::text,
      $8::integer,
      5::integer,
      $9::bigint,
      $9::bigint,
      1000::integer,
      5000::integer,
      10000::integer
    ) as result
    `,
    [
      rideId,
      pickupId,
      pickupId,
      destinationId,
      destinationId,
      studentId,
      studentId,
      seatCount,
      createdAt,
    ]
  );
  return result.rows[0].result;
}

async function routeRideCount(db, pickupId, destinationId) {
  const result = await db.query(
    `
    select count(*)::integer as count
      from public.rides
     where pickup_id = $1
       and destination_id = $2
       and ride_type = 'shared'
    `,
    [pickupId, destinationId]
  );
  return result.rows[0].count;
}

async function rideSnapshot(db, rideId) {
  const result = await db.query(
    "select id, status, seat_count, passenger_count from public.rides where id = $1",
    [rideId]
  );
  return result.rows[0] ?? null;
}

async function assertPromiseStillPending(promise, message) {
  const marker = Symbol("pending");
  const result = await Promise.race([
    promise.then(
      (value) => ({ settled: true, value }),
      (error) => ({ settled: true, error })
    ),
    sleep(350).then(() => marker),
  ]);
  assert.equal(result, marker, message);
}

async function assertPromiseSettlesWithin(promise, ms, message) {
  const marker = Symbol("timeout");
  const result = await Promise.race([
    promise.then(
      (value) => ({ settled: true, value }),
      (error) => ({ settled: true, error })
    ),
    sleep(ms).then(() => marker),
  ]);
  assert.notEqual(result, marker, message);
  if (result.error) {
    throw result.error;
  }
  return result.value;
}

async function testActiveRideRejectsBeforeRouteLock() {
  const main = await client();
  const locker = await client();
  const contender = await client();
  const activePickupId = "prelock_active_gate_5";
  const activeDestinationId = "prelock_active_complex";
  const lockedPickupId = "prelock_locked_gate_5";
  const lockedDestinationId = "prelock_locked_complex";

  try {
    await cleanupRoute(main, activePickupId, activeDestinationId);
    await cleanupRoute(main, lockedPickupId, lockedDestinationId);
    await createSharedRide(main, {
      rideId: "prelock_active_group",
      pickupId: activePickupId,
      destinationId: activeDestinationId,
      studentId: "prelock_active_student",
      seatCount: 1,
      createdAt: 500,
    });

    await locker.query("begin");
    await locker.query(
      "select pg_advisory_xact_lock(internal.shared_route_lock_key($1, $2))",
      [lockedPickupId, lockedDestinationId]
    );

    const rejectedCreate = createSharedRide(contender, {
      rideId: "prelock_active_rejected",
      pickupId: lockedPickupId,
      destinationId: lockedDestinationId,
      studentId: "prelock_active_student",
      seatCount: 1,
      createdAt: 600,
    });

    const response = await assertPromiseSettlesWithin(
      rejectedCreate,
      1000,
      "active ride conflicts must be rejected before waiting on the route advisory lock"
    );
    assert.equal(response.ok, false);
    assert.equal(response.reason, "active_ride_exists");
    assert.equal(response.rideId, "prelock_active_group");
    assert.equal(await routeRideCount(main, lockedPickupId, lockedDestinationId), 0);
  } finally {
    try {
      await locker.query("rollback");
    } catch (_) {}
    await cleanupRoute(main, activePickupId, activeDestinationId);
    await cleanupRoute(main, lockedPickupId, lockedDestinationId);
    await Promise.all([main.end(), locker.end(), contender.end()]);
  }
}

async function testDuplicateRideIdRejectsBeforeRouteLock() {
  const main = await client();
  const locker = await client();
  const contender = await client();
  const existingPickupId = "prelock_duplicate_existing_gate_5";
  const existingDestinationId = "prelock_duplicate_existing_complex";
  const lockedPickupId = "prelock_duplicate_locked_gate_5";
  const lockedDestinationId = "prelock_duplicate_locked_complex";

  try {
    await cleanupRoute(main, existingPickupId, existingDestinationId);
    await cleanupRoute(main, lockedPickupId, lockedDestinationId);
    await createSharedRide(main, {
      rideId: "prelock_duplicate_ride",
      pickupId: existingPickupId,
      destinationId: existingDestinationId,
      studentId: "prelock_duplicate_existing_student",
      seatCount: 1,
      createdAt: 700,
    });

    await locker.query("begin");
    await locker.query(
      "select pg_advisory_xact_lock(internal.shared_route_lock_key($1, $2))",
      [lockedPickupId, lockedDestinationId]
    );

    const rejectedCreate = createSharedRide(contender, {
      rideId: "prelock_duplicate_ride",
      pickupId: lockedPickupId,
      destinationId: lockedDestinationId,
      studentId: "prelock_duplicate_new_student",
      seatCount: 1,
      createdAt: 800,
    });

    const response = await assertPromiseSettlesWithin(
      rejectedCreate,
      1000,
      "duplicate ride ids must be rejected before waiting on the route advisory lock"
    );
    assert.equal(response.ok, false);
    assert.equal(response.reason, "duplicate_ride_id");
    assert.equal(response.rideId, "prelock_duplicate_ride");
    assert.equal(await routeRideCount(main, lockedPickupId, lockedDestinationId), 0);
  } finally {
    try {
      await locker.query("rollback");
    } catch (_) {}
    await cleanupRoute(main, existingPickupId, existingDestinationId);
    await cleanupRoute(main, lockedPickupId, lockedDestinationId);
    await Promise.all([main.end(), locker.end(), contender.end()]);
  }
}

async function testRowLockWaitsWithoutFragmenting() {
  const main = await client();
  const locker = await client();
  const contender = await client();
  const pickupId = "row_lock_gate_5";
  const destinationId = "row_lock_complex";

  try {
    await cleanupRoute(main, pickupId, destinationId);
    await createSharedRide(main, {
      rideId: "row_lock_group",
      pickupId,
      destinationId,
      studentId: "row_lock_student_a",
      seatCount: 3,
      createdAt: 1000,
    });

    await locker.query("begin");
    await locker.query("select id from public.rides where id = 'row_lock_group' for update");

    const pendingCreate = createSharedRide(contender, {
      rideId: "row_lock_joiner",
      pickupId,
      destinationId,
      studentId: "row_lock_student_b",
      seatCount: 1,
      createdAt: 1100,
    });

    await assertPromiseStillPending(
      pendingCreate,
      "same-route shared request must wait on locked oldest group instead of creating a new group"
    );
    assert.equal(await routeRideCount(main, pickupId, destinationId), 1);

    await locker.query("commit");
    const response = await pendingCreate;
    assert.equal(response.ok, true);
    assert.equal(response.rideId, "row_lock_group");
    assert.equal(response.status, "waiting_for_match");

    const group = await rideSnapshot(main, "row_lock_group");
    assert.equal(group.seat_count, 4);
    assert.equal(group.passenger_count, 2);
    assert.equal(await routeRideCount(main, pickupId, destinationId), 1);
  } finally {
    try {
      await locker.query("rollback");
    } catch (_) {}
    await cleanupRoute(main, pickupId, destinationId);
    await Promise.all([main.end(), locker.end(), contender.end()]);
  }
}

async function testAdvisoryLockWaitsWithoutFragmenting() {
  const main = await client();
  const locker = await client();
  const contender = await client();
  const pickupId = "advisory_gate_5";
  const destinationId = "advisory_complex";

  try {
    await cleanupRoute(main, pickupId, destinationId);
    await createSharedRide(main, {
      rideId: "advisory_group",
      pickupId,
      destinationId,
      studentId: "advisory_student_a",
      seatCount: 4,
      createdAt: 2000,
    });

    await locker.query("begin");
    await locker.query(
      "select pg_advisory_xact_lock(internal.shared_route_lock_key($1, $2))",
      [pickupId, destinationId]
    );

    const pendingCreate = createSharedRide(contender, {
      rideId: "advisory_joiner",
      pickupId,
      destinationId,
      studentId: "advisory_student_b",
      seatCount: 1,
      createdAt: 2100,
    });

    await assertPromiseStillPending(
      pendingCreate,
      "same-route shared request must wait on route advisory lock"
    );
    assert.equal(await routeRideCount(main, pickupId, destinationId), 1);

    await locker.query("commit");
    const response = await pendingCreate;
    assert.equal(response.ok, true);
    assert.equal(response.rideId, "advisory_group");
    assert.equal(response.status, "waiting");

    const group = await rideSnapshot(main, "advisory_group");
    assert.equal(group.status, "waiting");
    assert.equal(group.seat_count, 5);
    assert.equal(group.passenger_count, 2);
    assert.equal(await routeRideCount(main, pickupId, destinationId), 1);
  } finally {
    try {
      await locker.query("rollback");
    } catch (_) {}
    await cleanupRoute(main, pickupId, destinationId);
    await Promise.all([main.end(), locker.end(), contender.end()]);
  }
}

async function main() {
  await testActiveRideRejectsBeforeRouteLock();
  await testDuplicateRideIdRejectsBeforeRouteLock();
  await testRowLockWaitsWithoutFragmenting();
  await testAdvisoryLockWaitsWithoutFragmenting();
  console.log("Supabase shared route concurrency tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
