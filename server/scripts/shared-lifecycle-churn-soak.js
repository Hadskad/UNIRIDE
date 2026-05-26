const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_CYCLE_COUNT = 10;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_DRIVER_COUNT = 6;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_SEAT_CAPACITY = 5;
const DEFAULT_OUTBOX_DRAIN_TIMEOUT_MS = 120_000;
const DEFAULT_OUTBOX_DRAIN_INTERVAL_MS = 5_000;
const STUDENTS_PER_CYCLE = 7;

const ACTIVE_RIDE_STATUSES = [
  "waiting_for_match",
  "waiting",
  "accepted",
  "picked_up",
  "in_progress",
];

const CAMPUS_POINTS = {
  complex: {
    lat: 11.811501437064111,
    lng: 13.204300494794253,
  },
  senate: {
    lat: 11.801857055305284,
    lng: 13.192486257489582,
  },
};

function defaultRunId() {
  return new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
}

function positiveInteger(value, fallback, minimum = 1) {
  if (value == null || `${value}`.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const normalized = Math.trunc(parsed);
  return normalized >= minimum ? normalized : fallback;
}

function booleanEnv(value, fallback = false) {
  if (value == null || `${value}`.trim() === "") return fallback;
  return ["1", "true", "yes", "y"].includes(`${value}`.trim().toLowerCase());
}

function normalizeBaseUrl(value) {
  return (value || DEFAULT_API_BASE_URL).toString().trim().replace(/\/+$/, "");
}

function pathIsProbablyLocalOrStaging(baseUrl) {
  const normalized = baseUrl.toLowerCase();
  return (
    normalized.includes("127.0.0.1") ||
    normalized.includes("localhost") ||
    normalized.includes("staging")
  );
}

function postgresUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    null
  );
}

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  const cycleCount = positiveInteger(
    process.env.SHARED_CHURN_CYCLE_COUNT,
    DEFAULT_CYCLE_COUNT,
    1
  );
  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    cycleCount,
    concurrency: positiveInteger(
      process.env.SHARED_CHURN_CONCURRENCY,
      DEFAULT_CONCURRENCY,
      1
    ),
    driverCount: positiveInteger(
      process.env.SHARED_CHURN_DRIVER_COUNT,
      DEFAULT_DRIVER_COUNT,
      1
    ),
    seatCapacity: positiveInteger(
      process.env.SHARED_CHURN_SEAT_CAPACITY,
      DEFAULT_SEAT_CAPACITY,
      2
    ),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    outboxDrainTimeoutMs: positiveInteger(
      process.env.SHARED_CHURN_OUTBOX_DRAIN_TIMEOUT_MS,
      DEFAULT_OUTBOX_DRAIN_TIMEOUT_MS,
      1_000
    ),
    outboxDrainIntervalMs: positiveInteger(
      process.env.SHARED_CHURN_OUTBOX_DRAIN_INTERVAL_MS,
      DEFAULT_OUTBOX_DRAIN_INTERVAL_MS,
      1_000
    ),
    cleanupBefore: booleanEnv(process.env.CLEANUP_BEFORE, true),
    cleanupOnSuccess: booleanEnv(process.env.CLEANUP_ON_SUCCESS, false),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: process.env.SOAK_CONFIRM?.trim() || "",
    firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
    studentTokenFile: process.env.STUDENT_ID_TOKENS_FILE?.trim() || null,
    driverTokenFile: process.env.DRIVER_ID_TOKENS_FILE?.trim() || null,
  };
}

function assertSafeConfig(config) {
  if (!postgresUrl()) {
    throw new Error(
      "Shared lifecycle churn soak requires SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL for passenger and seat-count invariants."
    );
  }

  if (config.seatCapacity !== 5) {
    throw new Error(
      "This soak expects the server shared seat capacity to be 5. Set SHARED_CHURN_SEAT_CAPACITY=5 unless the backend config changed too."
    );
  }
  if (config.driverCount < 4) {
    throw new Error("Use SHARED_CHURN_DRIVER_COUNT >= 4 so offer-wave withdrawal checks are meaningful.");
  }
  if (config.concurrency > config.driverCount) {
    throw new Error("Use SHARED_CHURN_CONCURRENCY <= SHARED_CHURN_DRIVER_COUNT to avoid ambiguous driver active-ride assertions.");
  }

  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }

  if (
    config.allowNonStaging &&
    config.requireConfirm !== "RUN_SHARED_LIFECYCLE_CHURN_SOAK"
  ) {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_SHARED_LIFECYCLE_CHURN_SOAK."
    );
  }
}

function base64UrlDecodeJson(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      "="
    );
    return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
  } catch (_) {
    return null;
  }
}

function uidFromIdToken(idToken) {
  const parts = typeof idToken === "string" ? idToken.split(".") : [];
  if (parts.length < 2) return null;
  const payload = base64UrlDecodeJson(parts[1]);
  const uid =
    typeof payload?.user_id === "string"
      ? payload.user_id.trim()
      : typeof payload?.sub === "string"
        ? payload.sub.trim()
        : "";
  return uid.length > 0 ? uid : null;
}

function parseTokenItem(item, role, index) {
  const idToken = typeof item === "string" ? item : item?.idToken || item?.token;
  const providedUid = typeof item === "object" && item != null ? item.uid : null;
  const uid = (providedUid && `${providedUid}`.trim()) || uidFromIdToken(idToken);
  if (!idToken || !uid) {
    throw new Error(
      `Token ${index + 1} for ${role} must include a decodable Firebase ID token or an explicit uid.`
    );
  }
  return { uid, idToken };
}

function parseTokenFile(filePath, role) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];

  if (raw.startsWith("[") || raw.startsWith("{")) {
    const decoded = JSON.parse(raw);
    const items = Array.isArray(decoded)
      ? decoded
      : decoded.tokens || decoded[`${role}s`] || decoded[role];
    if (!Array.isArray(items)) {
      throw new Error(`Token file for ${role} must be an array or object with tokens/${role}s.`);
    }
    return items.map((item, index) => parseTokenItem(item, role, index));
  }

  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((idToken, index) => parseTokenItem(idToken, role, index));
}

function loadFirebaseAdmin() {
  const { applicationDefault, cert, getApps, initializeApp } = require("firebase-admin/app");
  const { getAuth } = require("firebase-admin/auth");

  if (getApps().length === 0) {
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
    if (credentialsPath) {
      initializeApp({
        credential: cert(JSON.parse(fs.readFileSync(credentialsPath, "utf8"))),
      });
    } else {
      initializeApp({ credential: applicationDefault() });
    }
  }

  return getAuth();
}

async function exchangeCustomToken({ customToken, firebaseWebApiKey, uid }) {
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(
      firebaseWebApiKey
    )}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    }
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.idToken) {
    throw new Error(
      `Failed to exchange custom token for ${uid}: HTTP ${response.status} ${JSON.stringify(body)}`
    );
  }
  return body.idToken;
}

async function mintFirebaseTokens({ role, count, runId, firebaseWebApiKey }) {
  if (!firebaseWebApiKey) {
    throw new Error(
      `Set ${role === "student" ? "STUDENT" : "DRIVER"}_ID_TOKENS_FILE, or set FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS.`
    );
  }

  const auth = loadFirebaseAdmin();
  const appRole = role === "driver" ? "rider" : "student";
  const label = role === "driver" ? "Driver" : "Student";
  const prefixEnv = role === "driver" ? "TEST_DRIVER_UID_PREFIX" : "TEST_STUDENT_UID_PREFIX";
  const prefix = process.env[prefixEnv]?.trim() || `shared_churn_${runId}_${role}`;
  const tokens = [];

  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Shared Churn ${label} ${padded}` });
    }

    await auth.setCustomUserClaims(uid, {
      role: "authenticated",
      app_role: appRole,
    });
    const customToken = await auth.createCustomToken(uid, {
      role: "authenticated",
      app_role: appRole,
    });
    const idToken = await exchangeCustomToken({
      customToken,
      firebaseWebApiKey,
      uid,
    });
    tokens.push({ uid, idToken });
  }

  return tokens;
}

async function loadIdentityTokens({ role, count, runId, tokenFile, firebaseWebApiKey }) {
  const tokens = tokenFile
    ? parseTokenFile(tokenFile, role)
    : await mintFirebaseTokens({ role, count, runId, firebaseWebApiKey });
  const valid = tokens.filter((item) => item?.uid && item?.idToken);
  if (valid.length < count) {
    throw new Error(`Need ${count} ${role} tokens, got ${valid.length}.`);
  }
  return valid.slice(0, count);
}

async function fetchJson({ config, method = "GET", path, token = null, body = null }) {
  const controller = new AbortController();
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  timer.unref?.();

  try {
    const response = await fetch(`${config.apiBaseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch (_) {
      parsed = { rawBody: text };
    }
    return {
      ok: response.ok,
      statusCode: response.status,
      body: parsed,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: "error",
      body: { error: String(error) },
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function openDb(config) {
  const { Pool } = require("pg");
  const db = new Pool({
    connectionString: postgresUrl(),
    max: Math.max(4, config.concurrency + 3),
  });
  await db.query("select 1");
  return db;
}

function cycleStudents(students, cycleIndex) {
  const start = cycleIndex * STUDENTS_PER_CYCLE;
  return {
    cancelOwner: students[start],
    cancelJoiner: students[start + 1],
    switchOwner: students[start + 2],
    switchJoiner: students[start + 3],
    fullA: students[start + 4],
    fullB: students[start + 5],
    fullC: students[start + 6],
  };
}

function routeFor(config, cycleIndex, lane) {
  const padded = String(cycleIndex + 1).padStart(4, "0");
  return {
    pickup: {
      id: `shared_churn_${config.runId}_${padded}_${lane}_pickup`,
      name: `Shared Churn ${padded} ${lane} Pickup`,
      lat: CAMPUS_POINTS.complex.lat + cycleIndex * 0.00001,
      lng: CAMPUS_POINTS.complex.lng + cycleIndex * 0.00001,
    },
    destination: {
      id: `shared_churn_${config.runId}_${padded}_${lane}_destination`,
      name: `Shared Churn ${padded} ${lane} Destination`,
      lat: CAMPUS_POINTS.senate.lat + cycleIndex * 0.00001,
      lng: CAMPUS_POINTS.senate.lng + cycleIndex * 0.00001,
    },
  };
}

function rideIdFor(config, cycleIndex, lane, sequence) {
  const padded = String(cycleIndex + 1).padStart(4, "0");
  return `shared_churn_${config.runId}_${padded}_${lane}_${sequence}`;
}

function sharedRidePayload({ config, cycleIndex, lane, sequence, route, student, seatCount }) {
  return {
    id: rideIdFor(config, cycleIndex, lane, sequence),
    pickupId: route.pickup.id,
    pickupLat: route.pickup.lat,
    pickupLng: route.pickup.lng,
    pickupName: route.pickup.name,
    destinationId: route.destination.id,
    destLat: route.destination.lat,
    destLng: route.destination.lng,
    destinationName: route.destination.name,
    studentName: `Shared Churn ${student.uid}`,
    studentPhone: `+234808${String(cycleIndex + 1).padStart(4, "0")}${String(sequence).padStart(3, "0")}`,
    rideType: "shared",
    seatCount,
    scheduledTimeLabel: "8:30 AM",
  };
}

async function createSharedRide({ config, cycleIndex, lane, sequence, route, student, seatCount }) {
  return fetchJson({
    config,
    method: "POST",
    path: "/ride-requests",
    token: student.idToken,
    body: sharedRidePayload({
      config,
      cycleIndex,
      lane,
      sequence,
      route,
      student,
      seatCount,
    }),
  });
}

async function cancelSharedSeat({ config, rideId, student }) {
  return fetchJson({
    config,
    method: "POST",
    path: `/rides/${encodeURIComponent(rideId)}/cancel-shared-seat`,
    token: student.idToken,
  });
}

async function switchSharedSeatToPrivate({ config, rideId, student }) {
  return fetchJson({
    config,
    method: "POST",
    path: `/rides/${encodeURIComponent(rideId)}/switch-to-private`,
    token: student.idToken,
  });
}

async function updateRideStatus({ config, rideId, status, token, driverId = null }) {
  return fetchJson({
    config,
    method: "POST",
    path: "/ride-status-update",
    token,
    body: {
      rideId,
      status,
      ...(driverId ? { driverId } : {}),
    },
  });
}

function driverCoordinates(cycleIndex, driverIndex) {
  const angle = ((driverIndex * 41 + cycleIndex * 17) % 360) * (Math.PI / 180);
  const radius = 0.002 + ((driverIndex % 5) * 0.00035);
  return {
    lat: CAMPUS_POINTS.complex.lat + Math.cos(angle) * radius,
    lng: CAMPUS_POINTS.complex.lng + Math.sin(angle) * radius,
  };
}

async function postDriverLocation({ config, driver, cycleIndex, driverIndex }) {
  const coords = driverCoordinates(cycleIndex, driverIndex);
  const now = Date.now();
  return fetchJson({
    config,
    method: "POST",
    path: "/driver-location",
    token: driver.idToken,
    body: {
      driverId: driver.uid,
      lat: coords.lat,
      lng: coords.lng,
      sampledAtMs: now,
      heartbeatAtMs: now,
      accuracyMeters: 8,
      available: true,
    },
  });
}

async function acceptRide({ config, rideId, driver, cycleIndex, driverIndex }) {
  const coords = driverCoordinates(cycleIndex, driverIndex);
  return fetchJson({
    config,
    method: "POST",
    path: "/accept-ride",
    token: driver.idToken,
    body: {
      rideId,
      driverId: driver.uid,
      driverName: `Shared Churn Driver ${driverIndex + 1}`,
      driverPhone: `+234809${String(driverIndex + 1).padStart(7, "0")}`,
      vehicleInfo: `SHARED-${String(driverIndex + 1).padStart(3, "0")}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
  });
}

async function cleanupRunData(db, config) {
  const ridePrefix = `shared_churn_${config.runId}_%`;
  const studentPrefix = `shared_churn_${config.runId}_student_%`;
  const driverPrefix = `shared_churn_${config.runId}_driver_%`;
  const rideTopicPrefix = `ride:shared_churn_${config.runId}_%:state`;
  const driverTopicPrefix = `driver:shared_churn_${config.runId}_driver_%:offers`;

  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query(
      `
      delete from realtime.messages
       where topic like $3
          or topic like $4
          or payload->>'rideId' like $1
          or payload->>'driverId' like $2
      `,
      [ridePrefix, driverPrefix, rideTopicPrefix, driverTopicPrefix]
    );
    await client.query(
      `
      delete from internal.outbox_events
       where aggregate_id in (
         select id from public.rides
          where id like $1
             or pickup_id like $1
             or destination_id like $1
             or student_id like $2
             or driver_id like $3
       )
          or aggregate_id in (
            select offers.id::text
              from internal.driver_offers offers
              join public.rides rides on rides.id = offers.ride_id
             where rides.id like $1
                or rides.pickup_id like $1
                or rides.destination_id like $1
                or rides.student_id like $2
                or rides.driver_id like $3
          )
      `,
      [ridePrefix, studentPrefix, driverPrefix]
    );
    await client.query(
      `
      delete from internal.driver_offers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id like $1
             or destination_id like $1
             or student_id like $2
             or driver_id like $3
       )
      `,
      [ridePrefix, studentPrefix, driverPrefix]
    );
    await client.query(
      `
      delete from internal.ride_search_state
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id like $1
             or destination_id like $1
             or student_id like $2
             or driver_id like $3
       )
      `,
      [ridePrefix, studentPrefix, driverPrefix]
    );
    await client.query(
      `
      delete from public.ride_passengers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id like $1
             or destination_id like $1
             or student_id like $2
             or driver_id like $3
       )
          or student_id like $2
      `,
      [ridePrefix, studentPrefix, driverPrefix]
    );
    await client.query(
      `
      delete from public.rides
       where id like $1
          or pickup_id like $1
          or destination_id like $1
          or student_id like $2
          or driver_id like $3
      `,
      [ridePrefix, studentPrefix, driverPrefix]
    );
    await client.query("delete from public.driver_locations where driver_id like $1", [
      driverPrefix,
    ]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function seedDriverOffers({ db, rideId, drivers, now }) {
  const driverIds = drivers.map((driver) => driver.uid);
  const distances = drivers.map((_, index) => 300 + index * 25);
  const result = await db.query(
    `
    with requested_offers as (
      select *
        from unnest($2::text[], $3::double precision[]) as x(driver_id, distance_meters)
    ),
    existing as (
      select offers.id::text, offers.driver_id
        from internal.driver_offers offers
        join requested_offers on requested_offers.driver_id = offers.driver_id
       where offers.ride_id = $1
         and offers.status = 'pending'
    ),
    inserted as (
      insert into internal.driver_offers (
        ride_id,
        driver_id,
        status,
        search_step,
        distance_meters,
        pickup_name,
        pickup_lat,
        pickup_lng,
        destination_name,
        dest_lat,
        dest_lng,
        scheduled_time_label,
        ride_type,
        seat_count,
        passenger_count,
        seat_capacity,
        fare_preview_naira,
        fare_preview_message,
        created_at,
        updated_at
      )
      select
        rides.id,
        requested_offers.driver_id,
        'pending',
        1,
        requested_offers.distance_meters,
        rides.pickup_name,
        rides.pickup_lat,
        rides.pickup_lng,
        rides.destination_name,
        rides.dest_lat,
        rides.dest_lng,
        rides.scheduled_time_label,
        coalesce(rides.ride_type, 'shared'),
        coalesce(rides.seat_count, 1),
        coalesce(rides.passenger_count, 1),
        coalesce(rides.seat_capacity, 1),
        null,
        null,
        $4,
        $4
        from public.rides as rides
        cross join requested_offers
       where rides.id = $1
         and rides.status = 'waiting'
         and not exists (
           select 1
             from existing
            where existing.driver_id = requested_offers.driver_id
         )
      returning id::text, driver_id
    )
    select id, driver_id from existing
    union all
    select id, driver_id from inserted
    order by driver_id, id
    `,
    [rideId, driverIds, distances, now]
  );
  return result.rows;
}

async function assertOfferWaveTerminal({
  db,
  rideId,
  offerRows,
  winningDriverId,
  stage,
}) {
  const offerIds = (offerRows ?? []).map((row) => row.id).filter(Boolean);
  if (offerIds.length === 0) {
    throw new Error(`${stage}: no offer rows were provided for verification`);
  }

  const result = await db.query(
    `
    select id::text, driver_id, status
      from internal.driver_offers
     where ride_id = $1
       and id = any($2::uuid[])
     order by driver_id, id
    `,
    [rideId, offerIds]
  );
  if (result.rows.length !== offerIds.length) {
    throw new Error(
      `${stage}: expected ${offerIds.length} offer rows, found ${result.rows.length}`
    );
  }

  const accepted = result.rows.filter((row) => row.status === "accepted");
  const pending = result.rows.filter((row) => row.status === "pending");
  const badLosers = result.rows.filter(
    (row) => row.driver_id !== winningDriverId && row.status !== "withdrawn"
  );

  if (accepted.length !== 1 || accepted[0].driver_id !== winningDriverId) {
    throw new Error(
      `${stage}: expected exactly one accepted offer for ${winningDriverId}, got ${JSON.stringify(accepted)}`
    );
  }
  if (pending.length !== 0) {
    throw new Error(`${stage}: pending offers remained ${JSON.stringify(pending)}`);
  }
  if (badLosers.length !== 0) {
    throw new Error(`${stage}: losing offers not withdrawn ${JSON.stringify(badLosers)}`);
  }
}

async function assertNoPendingOffers(db, rideId, stage) {
  const result = await db.query(
    "select count(*)::integer as count from internal.driver_offers where ride_id = $1 and status = 'pending'",
    [rideId]
  );
  const count = result.rows[0]?.count ?? 0;
  if (count !== 0) {
    throw new Error(`${stage}: ${count} pending offers remain for ${rideId}`);
  }
}

async function queryRide(db, rideId) {
  const result = await db.query(
    `
    select
      id,
      status,
      ride_type,
      seat_count,
      seat_capacity,
      passenger_count,
      student_id,
      driver_id,
      ride_state_version
      from public.rides
     where id = $1
     limit 1
    `,
    [rideId]
  );
  return result.rows[0] ?? null;
}

async function queryPassengers(db, rideId) {
  const result = await db.query(
    `
    select student_id, seat_count, status, updated_at
      from public.ride_passengers
     where ride_id = $1
     order by created_at asc, student_id asc
    `,
    [rideId]
  );
  return result.rows;
}

async function queryStudentActivePassengerCount(db, studentId) {
  const result = await db.query(
    `
    select count(*)::integer as count
      from public.ride_passengers
     where student_id = $1
       and status = 'active'
    `,
    [studentId]
  );
  return result.rows[0]?.count ?? 0;
}

async function assertRunInvariants({ db, config, stage }) {
  const ridePrefix = `shared_churn_${config.runId}_%`;
  const studentPrefix = `shared_churn_${config.runId}_student_%`;
  const failures = [];

  const sharedTotals = await db.query(
    `
    select r.id, r.seat_count, r.passenger_count,
           coalesce(sum(p.seat_count) filter (where p.status = 'active'), 0)::integer as active_seats,
           count(p.*) filter (where p.status = 'active')::integer as active_passengers
      from public.rides r
      left join public.ride_passengers p on p.ride_id = r.id
     where (r.id like $1 or r.pickup_id like $1 or r.destination_id like $1)
       and r.ride_type = 'shared'
       and r.status not in ('completed', 'cancelled')
     group by r.id
    having r.seat_count <> coalesce(sum(p.seat_count) filter (where p.status = 'active'), 0)
        or r.passenger_count <> count(p.*) filter (where p.status = 'active')
    `,
    [ridePrefix]
  );
  if (sharedTotals.rows.length > 0) {
    failures.push({
      stage,
      invariant: "shared_totals_match_active_passengers",
      rows: sharedTotals.rows,
    });
  }

  const terminalActive = await db.query(
    `
    select r.id, r.status, p.student_id
      from public.rides r
      join public.ride_passengers p on p.ride_id = r.id
     where (r.id like $1 or r.pickup_id like $1 or r.destination_id like $1)
       and r.status in ('completed', 'cancelled')
       and p.status = 'active'
    `,
    [ridePrefix]
  );
  if (terminalActive.rows.length > 0) {
    failures.push({
      stage,
      invariant: "terminal_rides_have_no_active_passengers",
      rows: terminalActive.rows,
    });
  }

  const duplicateActive = await db.query(
    `
    select student_id, count(*)::integer as count
      from public.ride_passengers
     where student_id like $1
       and status = 'active'
     group by student_id
    having count(*) > 1
    `,
    [studentPrefix]
  );
  if (duplicateActive.rows.length > 0) {
    failures.push({
      stage,
      invariant: "students_have_at_most_one_active_passenger_row",
      rows: duplicateActive.rows,
    });
  }

  const orphanActive = await db.query(
    `
    select p.ride_id, p.student_id, r.status
      from public.ride_passengers p
      left join public.rides r on r.id = p.ride_id
     where p.student_id like $1
       and p.status = 'active'
       and (r.id is null or r.status not in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress'))
    `,
    [studentPrefix]
  );
  if (orphanActive.rows.length > 0) {
    failures.push({
      stage,
      invariant: "active_passengers_belong_to_active_rides",
      rows: orphanActive.rows,
    });
  }

  if (failures.length > 0) {
    throw new Error(`Invariant failure at ${stage}: ${JSON.stringify(failures)}`);
  }
}

async function queryScopedOutbox(db, config) {
  const ridePrefix = `shared_churn_${config.runId}_%`;
  const driverPrefix = `shared_churn_${config.runId}_driver_%`;
  const now = Date.now();
  const result = await db.query(
    `
    select
      coalesce(sum(case when status = 'failed' then 1 else 0 end), 0)::integer as failed_count,
      coalesce(sum(case when status = 'processing' then 1 else 0 end), 0)::integer as processing_count,
      coalesce(sum(case when status in ('pending', 'failed') and available_at <= $2 then 1 else 0 end), 0)::integer as ready_count,
      min(case when status in ('pending', 'failed') and available_at <= $2 then created_at else null end)::bigint as oldest_ready_created_at
     from internal.outbox_events
     where aggregate_id in (
       select id from public.rides
        where id like $1
           or pickup_id like $1
           or destination_id like $1
           or driver_id like $3
     )
        or aggregate_id in (
          select offers.id::text
            from internal.driver_offers offers
            join public.rides rides on rides.id = offers.ride_id
           where rides.id like $1
              or rides.pickup_id like $1
              or rides.destination_id like $1
              or rides.driver_id like $3
        )
    `,
    [ridePrefix, now, driverPrefix]
  );
  const row = result.rows[0] ?? {};
  return {
    failedCount: row.failed_count ?? 0,
    processingCount: row.processing_count ?? 0,
    readyCount: row.ready_count ?? 0,
    oldestReadyAgeMs:
      row.oldest_ready_created_at == null
        ? 0
        : Math.max(0, now - Number(row.oldest_ready_created_at)),
  };
}

async function waitForScopedOutboxDrain({ db, config }) {
  const startedAt = Date.now();
  let latest = await queryScopedOutbox(db, config);
  while (
    latest.failedCount === 0 &&
    (latest.readyCount > 0 || latest.processingCount > 0) &&
    Date.now() - startedAt < config.outboxDrainTimeoutMs
  ) {
    await new Promise((resolve) => setTimeout(resolve, config.outboxDrainIntervalMs));
    latest = await queryScopedOutbox(db, config);
  }

  if (latest.failedCount > 0 || latest.readyCount > 0 || latest.processingCount > 0) {
    throw new Error(`Scoped outbox did not drain: ${JSON.stringify(latest)}`);
  }
  return latest;
}

async function assertSharedRideState({
  db,
  rideId,
  expectedStatus,
  expectedSeats,
  expectedPassengers,
  expectedPassengerStatuses,
  stage,
}) {
  const ride = await queryRide(db, rideId);
  if (!ride) throw new Error(`${stage}: ride ${rideId} missing`);
  if (ride.status !== expectedStatus) {
    throw new Error(`${stage}: ride ${rideId} status ${ride.status}, expected ${expectedStatus}`);
  }
  if (ride.seat_count !== expectedSeats) {
    throw new Error(`${stage}: ride ${rideId} seat_count ${ride.seat_count}, expected ${expectedSeats}`);
  }
  if (ride.passenger_count !== expectedPassengers) {
    throw new Error(`${stage}: ride ${rideId} passenger_count ${ride.passenger_count}, expected ${expectedPassengers}`);
  }
  const passengers = await queryPassengers(db, rideId);
  for (const [studentId, status] of Object.entries(expectedPassengerStatuses)) {
    const row = passengers.find((item) => item.student_id === studentId);
    if (!row) throw new Error(`${stage}: missing passenger ${studentId} on ${rideId}`);
    if (row.status !== status) {
      throw new Error(`${stage}: passenger ${studentId} status ${row.status}, expected ${status}`);
    }
  }
  return { ride, passengers };
}

async function assertSearchState(db, rideId, expectedStatus, stage) {
  const result = await db.query(
    "select status from internal.ride_search_state where ride_id = $1 limit 1",
    [rideId]
  );
  const status = result.rows[0]?.status ?? null;
  if (status !== expectedStatus) {
    throw new Error(`${stage}: search state ${status}, expected ${expectedStatus} for ${rideId}`);
  }
}

function requireOk(response, label, acceptedStatuses = [200, 201]) {
  if (!acceptedStatuses.includes(response.statusCode)) {
    throw new Error(
      `${label} failed: HTTP ${response.statusCode} ${JSON.stringify(response.body)}`
    );
  }
  return response;
}

function responseRideId(response) {
  return response.body?.rideId || response.body?.id || response.body?.ride?.rideId || response.body?.ride?.id;
}

async function proveStudentCanCreateAndCancel({ config, db, cycleIndex, lane, student, sequence }) {
  const route = routeFor(config, cycleIndex, lane);
  const created = requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane,
      sequence,
      route,
      student,
      seatCount: 1,
    }),
    `${lane}: re-entry create`
  );
  const rideId = responseRideId(created);
  if (!rideId) throw new Error(`${lane}: re-entry create did not return a ride id`);
  requireOk(await cancelSharedSeat({ config, rideId, student }), `${lane}: re-entry cancel`);
  const activeCount = await queryStudentActivePassengerCount(db, student.uid);
  if (activeCount !== 0) {
    throw new Error(`${lane}: student ${student.uid} still has ${activeCount} active passenger rows after re-entry cancel`);
  }
}

async function verifyStudentCurrentRide({ config, student, expectedRideId, expectedStatus, label }) {
  const response = await fetchJson({
    config,
    path: "/rides/current",
    token: student.idToken,
  });
  requireOk(response, `${label}: /rides/current`, [200]);
  const ride = response.body?.ride ?? null;
  if (!expectedRideId) {
    if (ride != null) {
      throw new Error(`${label}: expected no current ride, got ${ride.rideId || ride.id}`);
    }
    return;
  }
  if (!ride || (ride.rideId || ride.id) !== expectedRideId || ride.status !== expectedStatus) {
    throw new Error(
      `${label}: current ride mismatch ${JSON.stringify(ride)}, expected ${expectedRideId}/${expectedStatus}`
    );
  }
}

async function verifyDriverCurrentRide({ config, driver, expectedRideId, expectedStatus, label }) {
  const response = await fetchJson({
    config,
    path: "/rides/current-driver",
    token: driver.idToken,
  });
  requireOk(response, `${label}: /rides/current-driver`, [200]);
  const ride = response.body?.ride ?? null;
  if (!expectedRideId) {
    if (ride != null) {
      throw new Error(`${label}: expected no current driver ride, got ${ride.rideId || ride.id}`);
    }
    return;
  }
  if (!ride || (ride.rideId || ride.id) !== expectedRideId || ride.status !== expectedStatus) {
    throw new Error(
      `${label}: current driver ride mismatch ${JSON.stringify(ride)}, expected ${expectedRideId}/${expectedStatus}`
    );
  }
}

async function runCancelBeforeFullLane({ config, db, cycleIndex, students }) {
  const route = routeFor(config, cycleIndex, "cancel");
  const createdA = requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "cancel",
      sequence: 1,
      route,
      student: students.cancelOwner,
      seatCount: 2,
    }),
    "cancel lane: first join"
  );
  const rideId = responseRideId(createdA);
  requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "cancel",
      sequence: 2,
      route,
      student: students.cancelJoiner,
      seatCount: 1,
    }),
    "cancel lane: second join"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting_for_match",
    expectedSeats: 3,
    expectedPassengers: 2,
    expectedPassengerStatuses: {
      [students.cancelOwner.uid]: "active",
      [students.cancelJoiner.uid]: "active",
    },
    stage: "cancel lane after join",
  });
  await assertRunInvariants({ db, config, stage: "cancel lane after join" });

  requireOk(
    await cancelSharedSeat({ config, rideId, student: students.cancelJoiner }),
    "cancel lane: cancel before full"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting_for_match",
    expectedSeats: 2,
    expectedPassengers: 1,
    expectedPassengerStatuses: {
      [students.cancelOwner.uid]: "active",
      [students.cancelJoiner.uid]: "cancelled",
    },
    stage: "cancel lane after cancel",
  });
  await assertRunInvariants({ db, config, stage: "cancel lane after cancel" });
  await proveStudentCanCreateAndCancel({
    config,
    db,
    cycleIndex,
    lane: "cancel_reentry",
    student: students.cancelJoiner,
    sequence: 1,
  });

  requireOk(
    await cancelSharedSeat({ config, rideId, student: students.cancelOwner }),
    "cancel lane: cleanup owner"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "cancelled",
    expectedSeats: 2,
    expectedPassengers: 1,
    expectedPassengerStatuses: {
      [students.cancelOwner.uid]: "cancelled",
      [students.cancelJoiner.uid]: "cancelled",
    },
    stage: "cancel lane after owner cleanup",
  });
  await proveStudentCanCreateAndCancel({
    config,
    db,
    cycleIndex,
    lane: "cancel_owner_reentry",
    student: students.cancelOwner,
    sequence: 1,
  });
  await assertRunInvariants({ db, config, stage: "cancel lane complete" });
}

async function runSwitchToPrivateLane({ config, db, cycleIndex, students }) {
  const route = routeFor(config, cycleIndex, "switch");
  const createdA = requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "switch",
      sequence: 1,
      route,
      student: students.switchOwner,
      seatCount: 2,
    }),
    "switch lane: first join"
  );
  const rideId = responseRideId(createdA);
  requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "switch",
      sequence: 2,
      route,
      student: students.switchJoiner,
      seatCount: 1,
    }),
    "switch lane: second join"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting_for_match",
    expectedSeats: 3,
    expectedPassengers: 2,
    expectedPassengerStatuses: {
      [students.switchOwner.uid]: "active",
      [students.switchJoiner.uid]: "active",
    },
    stage: "switch lane after join",
  });

  const switched = requireOk(
    await switchSharedSeatToPrivate({ config, rideId, student: students.switchJoiner }),
    "switch lane: switch to private"
  );
  const privateRideId = responseRideId(switched);
  if (!privateRideId) throw new Error("switch lane: switch response missing private ride id");

  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting_for_match",
    expectedSeats: 2,
    expectedPassengers: 1,
    expectedPassengerStatuses: {
      [students.switchOwner.uid]: "active",
      [students.switchJoiner.uid]: "switched_private",
    },
    stage: "switch lane after switch",
  });
  const privateRide = await queryRide(db, privateRideId);
  if (!privateRide || privateRide.ride_type !== "private" || privateRide.status !== "waiting") {
    throw new Error(`switch lane: bad private ride ${JSON.stringify(privateRide)}`);
  }
  await assertSearchState(db, privateRideId, "searching", "switch lane private ride");
  await assertRunInvariants({ db, config, stage: "switch lane after switch" });

  requireOk(
    await updateRideStatus({
      config,
      rideId: privateRideId,
      status: "cancelled",
      token: students.switchJoiner.idToken,
    }),
    "switch lane: cancel private ride"
  );
  await verifyStudentCurrentRide({
    config,
    student: students.switchJoiner,
    expectedRideId: null,
    expectedStatus: null,
    label: "switch lane after private cancel",
  });
  await proveStudentCanCreateAndCancel({
    config,
    db,
    cycleIndex,
    lane: "switch_reentry",
    student: students.switchJoiner,
    sequence: 1,
  });

  requireOk(
    await cancelSharedSeat({ config, rideId, student: students.switchOwner }),
    "switch lane: cleanup owner"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "cancelled",
    expectedSeats: 2,
    expectedPassengers: 1,
    expectedPassengerStatuses: {
      [students.switchOwner.uid]: "cancelled",
      [students.switchJoiner.uid]: "switched_private",
    },
    stage: "switch lane after owner cleanup",
  });
  await proveStudentCanCreateAndCancel({
    config,
    db,
    cycleIndex,
    lane: "switch_owner_reentry",
    student: students.switchOwner,
    sequence: 1,
  });
  await assertRunInvariants({ db, config, stage: "switch lane complete" });
}

async function runFilledLifecycleLane({ config, db, cycleIndex, students, drivers }) {
  const route = routeFor(config, cycleIndex, "full");
  const createdA = requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "full",
      sequence: 1,
      route,
      student: students.fullA,
      seatCount: 2,
    }),
    "full lane: first join"
  );
  const rideId = responseRideId(createdA);
  requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "full",
      sequence: 2,
      route,
      student: students.fullB,
      seatCount: 2,
    }),
    "full lane: second join"
  );
  const fullResponse = requireOk(
    await createSharedRide({
      config,
      cycleIndex,
      lane: "full",
      sequence: 3,
      route,
      student: students.fullC,
      seatCount: 1,
    }),
    "full lane: fill to full"
  );
  const fullRideId = responseRideId(fullResponse);
  if (fullRideId !== rideId) {
    throw new Error(`full lane: expected ${rideId}, got ${fullRideId}`);
  }
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting",
    expectedSeats: 5,
    expectedPassengers: 3,
    expectedPassengerStatuses: {
      [students.fullA.uid]: "active",
      [students.fullB.uid]: "active",
      [students.fullC.uid]: "active",
    },
    stage: "full lane after fill",
  });
  await assertSearchState(db, rideId, "searching", "full lane after fill");
  await assertRunInvariants({ db, config, stage: "full lane after fill" });

  const cancelAfterFull = await cancelSharedSeat({
    config,
    rideId,
    student: students.fullB,
  });
  if (cancelAfterFull.statusCode !== 409 || cancelAfterFull.body?.reason !== "not_waiting_for_match") {
    throw new Error(
      `full lane: cancel after full expected 409/not_waiting_for_match, got HTTP ${cancelAfterFull.statusCode} ${JSON.stringify(cancelAfterFull.body)}`
    );
  }
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting",
    expectedSeats: 5,
    expectedPassengers: 3,
    expectedPassengerStatuses: {
      [students.fullA.uid]: "active",
      [students.fullB.uid]: "active",
      [students.fullC.uid]: "active",
    },
    stage: "full lane after rejected cancel",
  });
  await assertRunInvariants({ db, config, stage: "full lane after rejected cancel" });

  const driverIndex = cycleIndex % drivers.length;
  const waveSize = Math.min(drivers.length, 4);
  const offeredDrivers = Array.from({ length: waveSize }, (_, offset) => {
    return drivers[(driverIndex + offset) % drivers.length];
  });
  const driver = offeredDrivers[0];
  const seeded = await seedDriverOffers({
    db,
    rideId,
    drivers: offeredDrivers,
    now: Date.now(),
  });
  if (seeded.length !== offeredDrivers.length) {
    throw new Error(`full lane: seeded ${seeded.length} driver offers, expected ${offeredDrivers.length}`);
  }
  requireOk(
    await acceptRide({ config, rideId, driver, cycleIndex, driverIndex }),
    "full lane: driver accept"
  );
  await assertOfferWaveTerminal({
    db,
    rideId,
    offerRows: seeded,
    winningDriverId: driver.uid,
    stage: "full lane first accept offer wave",
  });
  await assertNoPendingOffers(db, rideId, "full lane after first accept");
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "accepted",
    expectedSeats: 5,
    expectedPassengers: 3,
    expectedPassengerStatuses: {
      [students.fullA.uid]: "active",
      [students.fullB.uid]: "active",
      [students.fullC.uid]: "active",
    },
    stage: "full lane after accept",
  });
  await verifyDriverCurrentRide({
    config,
    driver,
    expectedRideId: rideId,
    expectedStatus: "accepted",
    label: "full lane after accept",
  });
  for (const student of [students.fullA, students.fullB, students.fullC]) {
    await verifyStudentCurrentRide({
      config,
      student,
      expectedRideId: rideId,
      expectedStatus: "accepted",
      label: `full lane accepted ${student.uid}`,
    });
  }
  await assertRunInvariants({ db, config, stage: "full lane after accept" });

  requireOk(
    await updateRideStatus({
      config,
      rideId,
      status: "waiting",
      token: driver.idToken,
      driverId: driver.uid,
    }),
    "full lane: requeue"
  );
  const requeuedRide = await queryRide(db, rideId);
  if (requeuedRide.status !== "waiting" || requeuedRide.driver_id !== null) {
    throw new Error(`full lane: bad requeued ride state ${JSON.stringify(requeuedRide)}`);
  }
  await assertSearchState(db, rideId, "searching", "full lane after requeue");
  await assertNoPendingOffers(db, rideId, "full lane after requeue");
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "waiting",
    expectedSeats: 5,
    expectedPassengers: 3,
    expectedPassengerStatuses: {
      [students.fullA.uid]: "active",
      [students.fullB.uid]: "active",
      [students.fullC.uid]: "active",
    },
    stage: "full lane after requeue",
  });
  await verifyDriverCurrentRide({
    config,
    driver,
    expectedRideId: null,
    expectedStatus: null,
    label: "full lane after requeue",
  });
  await assertRunInvariants({ db, config, stage: "full lane after requeue" });

  const seededAfterRequeue = await seedDriverOffers({
    db,
    rideId,
    drivers: offeredDrivers,
    now: Date.now(),
  });
  if (seededAfterRequeue.length !== offeredDrivers.length) {
    throw new Error(
      `full lane: seeded ${seededAfterRequeue.length} post-requeue driver offers, expected ${offeredDrivers.length}`
    );
  }
  requireOk(
    await acceptRide({ config, rideId, driver, cycleIndex, driverIndex }),
    "full lane: driver accept after requeue"
  );
  await assertOfferWaveTerminal({
    db,
    rideId,
    offerRows: seededAfterRequeue,
    winningDriverId: driver.uid,
    stage: "full lane second accept offer wave",
  });
  await assertNoPendingOffers(db, rideId, "full lane after second accept");
  requireOk(
    await updateRideStatus({
      config,
      rideId,
      status: "completed",
      token: driver.idToken,
      driverId: driver.uid,
    }),
    "full lane: complete"
  );
  await assertSharedRideState({
    db,
    rideId,
    expectedStatus: "completed",
    expectedSeats: 5,
    expectedPassengers: 3,
    expectedPassengerStatuses: {
      [students.fullA.uid]: "completed",
      [students.fullB.uid]: "completed",
      [students.fullC.uid]: "completed",
    },
    stage: "full lane after complete",
  });
  await assertSearchState(db, rideId, "completed", "full lane after complete");
  await assertRunInvariants({ db, config, stage: "full lane after complete" });
  for (const student of [students.fullA, students.fullB, students.fullC]) {
    await verifyStudentCurrentRide({
      config,
      student,
      expectedRideId: null,
      expectedStatus: null,
      label: `full lane completed ${student.uid}`,
    });
    await proveStudentCanCreateAndCancel({
      config,
      db,
      cycleIndex,
      lane: `complete_reentry_${student.uid.split("_").pop()}`,
      student,
      sequence: 1,
    });
  }
}

async function runCycle({ config, db, cycleIndex, students, drivers }) {
  const scopedStudents = cycleStudents(students, cycleIndex);
  const locationResults = await Promise.all(
    drivers.map((driver, index) =>
      postDriverLocation({ config, driver, cycleIndex, driverIndex: index })
    )
  );
  const badLocation = locationResults.find((result) => !result.ok);
  if (badLocation) {
    throw new Error(
      `cycle ${cycleIndex + 1}: driver location failed HTTP ${badLocation.statusCode} ${JSON.stringify(badLocation.body)}`
    );
  }

  await runCancelBeforeFullLane({ config, db, cycleIndex, students: scopedStudents });
  await runSwitchToPrivateLane({ config, db, cycleIndex, students: scopedStudents });
  await runFilledLifecycleLane({
    config,
    db,
    cycleIndex,
    students: scopedStudents,
    drivers,
  });
  await assertRunInvariants({ db, config, stage: `cycle ${cycleIndex + 1} complete` });

  return {
    cycle: cycleIndex + 1,
    ok: true,
  };
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let firstError = null;
  const limit = Math.max(1, Math.min(concurrency, items.length));

  async function runWorker() {
    while (!firstError && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        firstError = firstError ?? error;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (firstError) throw firstError;
  return results;
}

async function preflight({ config }) {
  const health = await fetchJson({ config, path: "/health/deep" });
  if (!health.ok) {
    throw new Error(`Preflight /health/deep failed: HTTP ${health.statusCode}`);
  }
  const flags = health.body?.flags ?? {};
  const failures = [];
  if (flags.outboxWriteEnabled !== true) failures.push("HYBRID_OUTBOX_WRITE_ENABLED is not true");
  if (flags.workerProcessingEnabled !== true) {
    failures.push("HYBRID_WORKER_PROCESSING_ENABLED is not true");
  }
  if (flags.workerRideRequestsEnabled !== true) {
    failures.push("HYBRID_WORKER_RIDE_REQUESTS_ENABLED is not true");
  }
  if (flags.workerRideStateEffectsEnabled !== true) {
    failures.push("HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED is not true");
  }
  if (flags.driverOffersSnapshotSource !== "hybrid") {
    failures.push("HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE is not hybrid");
  }
  if (health.body?.workers?.activeCount == null || health.body.workers.activeCount < 1) {
    failures.push("no active worker reported by /health/deep");
  }
  if (health.body?.workers?.staleCount > 0) {
    failures.push("stale workers reported by /health/deep");
  }
  if (failures.length > 0) {
    throw new Error(`Shared lifecycle churn preflight failed: ${failures.join("; ")}`);
  }
  return health.body;
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(`
Shared lifecycle churn soak

Runs high-concurrency shared ride lifecycle cycles:
  join, cancel before full, switch to private, fill to full,
  rejected individual cancel after full, driver accept, requeue,
  accept again, complete, and student re-entry probes.

Required:
  SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL
  STUDENT_ID_TOKENS_FILE and DRIVER_ID_TOKENS_FILE, or FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS

Useful env:
  API_BASE_URL=https://uniride-api-staging.onrender.com
  SHARED_CHURN_CYCLE_COUNT=10
  SHARED_CHURN_CONCURRENCY=3
  SHARED_CHURN_DRIVER_COUNT=6
  CLEANUP_BEFORE=true
  CLEANUP_ON_SUCCESS=false

Safety:
  Non-local/non-staging targets require SOAK_ALLOW_NON_STAGING=true and SOAK_CONFIRM=RUN_SHARED_LIFECYCLE_CHURN_SOAK.
`.trim());
    return;
  }

  const config = buildConfig();
  assertSafeConfig(config);

  const studentCount = config.cycleCount * STUDENTS_PER_CYCLE;
  console.log(
    JSON.stringify({
      event: "shared_lifecycle_churn_soak_starting",
      runId: config.runId,
      apiBaseUrl: config.apiBaseUrl,
      cycleCount: config.cycleCount,
      concurrency: config.concurrency,
      studentCount,
      driverCount: config.driverCount,
    })
  );

  const [students, drivers] = await Promise.all([
    loadIdentityTokens({
      role: "student",
      count: studentCount,
      runId: config.runId,
      tokenFile: config.studentTokenFile,
      firebaseWebApiKey: config.firebaseWebApiKey,
    }),
    loadIdentityTokens({
      role: "driver",
      count: config.driverCount,
      runId: config.runId,
      tokenFile: config.driverTokenFile,
      firebaseWebApiKey: config.firebaseWebApiKey,
    }),
  ]);

  const db = await openDb(config);
  try {
    if (config.cleanupBefore) {
      await cleanupRunData(db, config);
    }

    await preflight({ config });

    const cycleIndexes = Array.from({ length: config.cycleCount }, (_, index) => index);
    const results = [];
    await runWithConcurrency(cycleIndexes, config.concurrency, async (cycleIndex) => {
      try {
        const result = await runCycle({ config, db, cycleIndex, students, drivers });
        results[cycleIndex] = result;
        console.log(JSON.stringify({ event: "shared_lifecycle_churn_cycle_passed", ...result }));
      } catch (error) {
        const result = {
          cycle: cycleIndex + 1,
          ok: false,
          error: String(error),
          stack: error?.stack ?? null,
        };
        results[cycleIndex] = result;
        console.error(JSON.stringify({ event: "shared_lifecycle_churn_cycle_failed", ...result }));
        throw error;
      }
    });

    await assertRunInvariants({ db, config, stage: "final" });
    const outbox = await waitForScopedOutboxDrain({ db, config });
    const failed = results.filter((result) => !result?.ok);
    const summary = {
      event: "shared_lifecycle_churn_soak_finished",
      ok: failed.length === 0 && results.length === config.cycleCount,
      runId: config.runId,
      cyclesAttempted: results.filter(Boolean).length,
      cyclesExpected: config.cycleCount,
      outbox,
      failures: failed,
    };
    console.log(JSON.stringify(summary, null, 2));

    if (summary.ok && config.cleanupOnSuccess) {
      await cleanupRunData(db, config);
    }

    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    await db.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      event: "shared_lifecycle_churn_soak_crashed",
      error: String(error),
      stack: error?.stack ?? null,
    })
  );
  process.exitCode = 1;
});
