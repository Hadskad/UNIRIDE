const { Pool } = require("pg");

const DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const DEFAULT_COUNT = 20;
const DEFAULT_SEAT_CAPACITY = 5;
const DEFAULT_SEAT_COUNT = 1;

const CAMPUS_POINTS = {
  senate: {
    id: "senate",
    name: "Senate building",
    lat: 11.801857055305284,
    lng: 13.192486257489582,
  },
  complex: {
    id: "complex",
    name: "Complex",
    lat: 11.811501437064111,
    lng: 13.204300494794253,
  },
};

function databaseUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    DEFAULT_DATABASE_URL
  );
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : fallback;
}

function envBool(value, fallback = false) {
  if (value == null || value === "") return fallback;
  const normalized = value.toString().trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function safeIdPart(value) {
  return value.toString().trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_");
}

function buildConfig() {
  const runId =
    process.env.RUN_ID?.trim() ||
    new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const isolatedRoute = envBool(process.env.ISOLATED_ROUTE, false);
  const pickupBase = process.env.PICKUP_ID?.trim() || CAMPUS_POINTS.complex.id;
  const destinationBase =
    process.env.DESTINATION_ID?.trim() || CAMPUS_POINTS.senate.id;
  const pickupId = isolatedRoute
    ? `${safeIdPart(pickupBase)}_race_${safeIdPart(runId)}`
    : pickupBase;
  const destinationId = isolatedRoute
    ? `${safeIdPart(destinationBase)}_race_${safeIdPart(runId)}`
    : destinationBase;

  return {
    runId,
    count: positiveInteger(process.env.COUNT, DEFAULT_COUNT),
    seatCapacity: positiveInteger(process.env.SEAT_CAPACITY, DEFAULT_SEAT_CAPACITY),
    seatCount: positiveInteger(process.env.SEAT_COUNT, DEFAULT_SEAT_COUNT),
    cleanupRun: envBool(process.env.CLEANUP_RUN, false),
    pickup: {
      id: pickupId,
      name: process.env.PICKUP_NAME?.trim() || CAMPUS_POINTS.complex.name,
      lat: Number(process.env.PICKUP_LAT ?? CAMPUS_POINTS.complex.lat),
      lng: Number(process.env.PICKUP_LNG ?? CAMPUS_POINTS.complex.lng),
    },
    destination: {
      id: destinationId,
      name: process.env.DESTINATION_NAME?.trim() || CAMPUS_POINTS.senate.name,
      lat: Number(process.env.DESTINATION_LAT ?? CAMPUS_POINTS.senate.lat),
      lng: Number(process.env.DESTINATION_LNG ?? CAMPUS_POINTS.senate.lng),
    },
  };
}

async function cleanupRun(pool, runId) {
  const pattern = `race_${runId}_%`;
  await pool.query(
    `
    delete from public.ride_passengers
     where ride_id in (
       select id from public.rides where id like $1
     )
    `,
    [pattern]
  );
  await pool.query(
    `
    delete from internal.driver_offers
     where ride_id in (
       select id from public.rides where id like $1
     )
    `,
    [pattern]
  );
  await pool.query(
    `
    delete from internal.ride_search_state
     where ride_id in (
       select id from public.rides where id like $1
     )
    `,
    [pattern]
  );
  await pool.query(
    `
    delete from internal.outbox_events
     where aggregate_id in (
       select id from public.rides where id like $1
     )
    `,
    [pattern]
  );
  await pool.query("delete from public.rides where id like $1", [pattern]);
}

async function createSharedRequest(pool, config, index) {
  const createdAt = Date.now() + index;
  const padded = String(index + 1).padStart(2, "0");
  const rideId = `race_${config.runId}_${padded}`;
  const studentId = `race_student_${config.runId}_${padded}`;

  const result = await pool.query(
    `
    select api.create_ride_request(
      $1::text,
      $2::text,
      $3::text,
      $4::double precision,
      $5::double precision,
      $6::text,
      $7::double precision,
      $8::double precision,
      $9::text,
      $10::text,
      $11::text,
      $12::text,
      null::text,
      'shared'::text,
      $13::integer,
      $14::integer,
      $15::bigint,
      $15::bigint,
      1000::integer,
      5000::integer,
      10000::integer
    ) as result
    `,
    [
      rideId,
      config.pickup.id,
      config.pickup.name,
      config.pickup.lat,
      config.pickup.lng,
      config.destination.id,
      config.destination.lat,
      config.destination.lng,
      config.destination.name,
      studentId,
      `Race Student ${padded}`,
      `+23480000${String(index + 1).padStart(5, "0")}`,
      config.seatCount,
      config.seatCapacity,
      createdAt,
    ]
  );

  return {
    requestRideId: rideId,
    studentId,
    result: result.rows[0]?.result,
  };
}

async function loadGroups(pool, config) {
  const result = await pool.query(
    `
    select
      r.id,
      r.status,
      r.ride_type,
      r.seat_count,
      r.seat_capacity,
      r.passenger_count,
      r.pickup_id,
      r.destination_id,
      r.created_at,
      r.updated_at,
      coalesce(
        json_agg(
          json_build_object(
            'studentId', rp.student_id,
            'seatCount', rp.seat_count,
            'status', rp.status
          )
          order by rp.created_at
        ) filter (where rp.id is not null),
        '[]'::json
      ) as passengers
    from public.rides r
    left join public.ride_passengers rp on rp.ride_id = r.id
    where r.pickup_id = $1
      and r.destination_id = $2
      and r.ride_type = 'shared'
    group by r.id
    order by r.created_at, r.id
    `,
    [config.pickup.id, config.destination.id]
  );
  return result.rows;
}

async function loadOutbox(pool, rideIds) {
  if (rideIds.length === 0) return [];
  const result = await pool.query(
    `
    select aggregate_id, event_type, status, attempts, available_at
      from internal.outbox_events
     where aggregate_id = any($1::text[])
     order by available_at, aggregate_id, event_type
    `,
    [rideIds]
  );
  return result.rows;
}

function assertRaceResult({ config, responses, groups }) {
  const failures = responses.filter((item) => item.result?.ok !== true);
  if (failures.length > 0) {
    throw new Error(`Some requests failed: ${JSON.stringify(failures, null, 2)}`);
  }

  const expectedGroups = Math.ceil((config.count * config.seatCount) / config.seatCapacity);
  const overfilled = groups.filter((group) => group.seat_count > group.seat_capacity);
  const wrongCapacity = groups.filter((group) => group.seat_capacity !== config.seatCapacity);
  const wrongSeats = groups.filter(
    (group) => group.seat_count !== config.seatCapacity
  );

  if (groups.length !== expectedGroups) {
    throw new Error(`Expected ${expectedGroups} groups, got ${groups.length}.`);
  }
  if (overfilled.length > 0) {
    throw new Error(`Overfilled groups found: ${JSON.stringify(overfilled, null, 2)}`);
  }
  if (wrongCapacity.length > 0) {
    throw new Error(
      `Groups with wrong capacity found: ${JSON.stringify(wrongCapacity, null, 2)}`
    );
  }
  if (wrongSeats.length > 0) {
    throw new Error(
      `Expected all groups to be full for this test: ${JSON.stringify(wrongSeats, null, 2)}`
    );
  }
}

async function main() {
  const config = buildConfig();
  const pool = new Pool({
    connectionString: databaseUrl(),
    max: Math.min(config.count, 25),
    connectionTimeoutMillis: 10_000,
  });

  try {
    if (config.cleanupRun) {
      await cleanupRun(pool, config.runId);
    }

    const responses = await Promise.all(
      Array.from({ length: config.count }, (_, index) =>
        createSharedRequest(pool, config, index)
      )
    );
    const groups = await loadGroups(pool, config);
    const outbox = await loadOutbox(
      pool,
      groups.map((group) => group.id)
    );

    assertRaceResult({ config, responses, groups });

    console.log(
      JSON.stringify(
        {
          ok: true,
          runId: config.runId,
          route: {
            pickupId: config.pickup.id,
            pickupName: config.pickup.name,
            destinationId: config.destination.id,
            destinationName: config.destination.name,
          },
          requestCount: config.count,
          seatCountPerRequest: config.seatCount,
          seatCapacity: config.seatCapacity,
          responses,
          groups,
          outbox,
        },
        null,
        2
      )
    );
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
