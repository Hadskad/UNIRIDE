const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_ROUTE_COUNT = 2;
const DEFAULT_REQUESTS_PER_ROUTE = 25;
const DEFAULT_ROUTE_CONCURRENCY = 2;
const DEFAULT_WAVE_COUNT = 3;
const DEFAULT_WAVE_DELAY_MS = 750;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_SEAT_CAPACITY = 5;

const SHARED_ROUTE_BUSY_RETRY_DELAYS_MS = [
  [250, 600],
  [700, 1200],
  [1300, 2200],
  [2500, 4000],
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
  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    routeCount: positiveInteger(
      process.env.SHARED_JOIN_ROUTE_COUNT,
      DEFAULT_ROUTE_COUNT,
      1
    ),
    requestsPerRoute: positiveInteger(
      process.env.SHARED_JOIN_REQUESTS_PER_ROUTE,
      DEFAULT_REQUESTS_PER_ROUTE,
      1
    ),
    routeConcurrency: positiveInteger(
      process.env.SHARED_JOIN_ROUTE_CONCURRENCY,
      DEFAULT_ROUTE_CONCURRENCY,
      1
    ),
    waveCount: positiveInteger(
      process.env.SHARED_JOIN_WAVE_COUNT,
      DEFAULT_WAVE_COUNT,
      1
    ),
    waveDelayMs: positiveInteger(
      process.env.SHARED_JOIN_WAVE_DELAY_MS,
      DEFAULT_WAVE_DELAY_MS,
      0
    ),
    seatCapacity: positiveInteger(
      process.env.SHARED_JOIN_SEAT_CAPACITY,
      DEFAULT_SEAT_CAPACITY,
      2
    ),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    cleanupBefore: booleanEnv(process.env.CLEANUP_BEFORE, true),
    cleanupOnSuccess: booleanEnv(process.env.CLEANUP_ON_SUCCESS, false),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: process.env.SOAK_CONFIRM?.trim() || "",
    firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
    studentTokenFile: process.env.STUDENT_ID_TOKENS_FILE?.trim() || null,
  };
}

function assertSafeConfig(config) {
  if (!postgresUrl()) {
    throw new Error(
      "Shared join grouping soak requires SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL for grouping invariants."
    );
  }
  if (config.seatCapacity !== 5) {
    throw new Error(
      "This soak expects the server shared seat capacity to be 5. Set SHARED_JOIN_SEAT_CAPACITY=5 unless the backend config changed too."
    );
  }
  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }
  if (
    config.allowNonStaging &&
    config.requireConfirm !== "RUN_SHARED_JOIN_GROUPING_SOAK"
  ) {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_SHARED_JOIN_GROUPING_SOAK."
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

async function mintFirebaseStudentTokens({ count, runId, firebaseWebApiKey }) {
  if (!firebaseWebApiKey) {
    throw new Error(
      "Set STUDENT_ID_TOKENS_FILE, or set FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS."
    );
  }

  const auth = loadFirebaseAdmin();
  const prefix = process.env.TEST_STUDENT_UID_PREFIX?.trim() || `shared_join_${runId}_student`;
  const tokens = [];

  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(4, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Shared Join Student ${padded}` });
    }

    await auth.setCustomUserClaims(uid, {
      role: "authenticated",
      app_role: "student",
    });
    const customToken = await auth.createCustomToken(uid, {
      role: "authenticated",
      app_role: "student",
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

async function loadStudentTokens({ count, runId, tokenFile, firebaseWebApiKey }) {
  const tokens = tokenFile
    ? parseTokenFile(tokenFile, "student")
    : await mintFirebaseStudentTokens({ count, runId, firebaseWebApiKey });
  const valid = tokens.filter((item) => item?.uid && item?.idToken);
  if (valid.length < count) {
    throw new Error(`Need ${count} student tokens, got ${valid.length}.`);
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
    max: Math.max(4, config.routeConcurrency + 2),
  });
  await db.query("select 1");
  return db;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function routeFor(config, routeIndex) {
  const padded = String(routeIndex + 1).padStart(3, "0");
  return {
    key: `route_${padded}`,
    pickup: {
      id: `shared_join_${config.runId}_${padded}_pickup`,
      name: `Shared Join ${padded} Pickup`,
      lat: CAMPUS_POINTS.complex.lat + routeIndex * 0.00003,
      lng: CAMPUS_POINTS.complex.lng + routeIndex * 0.00003,
    },
    destination: {
      id: `shared_join_${config.runId}_${padded}_destination`,
      name: `Shared Join ${padded} Destination`,
      lat: CAMPUS_POINTS.senate.lat + routeIndex * 0.00003,
      lng: CAMPUS_POINTS.senate.lng + routeIndex * 0.00003,
    },
  };
}

function rideIdFor(config, routeIndex, requestIndex) {
  return `shared_join_${config.runId}_route${String(routeIndex + 1).padStart(3, "0")}_req${String(requestIndex + 1).padStart(4, "0")}`;
}

function buildRidePayload({ config, route, routeIndex, requestIndex, student }) {
  return {
    id: rideIdFor(config, routeIndex, requestIndex),
    pickupId: route.pickup.id,
    pickupLat: route.pickup.lat,
    pickupLng: route.pickup.lng,
    pickupName: route.pickup.name,
    destinationId: route.destination.id,
    destLat: route.destination.lat,
    destLng: route.destination.lng,
    destinationName: route.destination.name,
    studentName: `Shared Join ${student.uid}`,
    studentPhone: `+234810${String(routeIndex + 1).padStart(3, "0")}${String(requestIndex + 1).padStart(4, "0")}`,
    rideType: "shared",
    seatCount: 1,
    scheduledTimeLabel: "8:30 AM",
  };
}

function isSharedRouteBusy(response) {
  return (
    response?.statusCode === 503 &&
    response?.body &&
    response.body.code === "SHARED_ROUTE_BUSY"
  );
}

function retryDelayMs(attempt) {
  const [min, max] = SHARED_ROUTE_BUSY_RETRY_DELAYS_MS[attempt] ?? [0, 0];
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

async function createSharedRequestWithRetry({
  config,
  route,
  routeIndex,
  requestIndex,
  student,
}) {
  const payload = buildRidePayload({
    config,
    route,
    routeIndex,
    requestIndex,
    student,
  });
  let attempts = 0;
  let busyCount = 0;

  while (true) {
    attempts += 1;
    const response = await fetchJson({
      config,
      method: "POST",
      path: "/ride-requests",
      token: student.idToken,
      body: payload,
    });
    if (!isSharedRouteBusy(response) || attempts > SHARED_ROUTE_BUSY_RETRY_DELAYS_MS.length + 1) {
      return {
        requestIndex,
        student,
        payload,
        response,
        attempts,
        busyCount,
      };
    }
    busyCount += 1;
    await sleep(retryDelayMs(attempts - 1));
  }
}

function responseRideId(response) {
  return response.body?.rideId || response.body?.id || response.body?.ride?.rideId || response.body?.ride?.id;
}

function splitIntoWaves(items, waveCount) {
  const waves = Array.from({ length: waveCount }, () => []);
  items.forEach((item, index) => {
    waves[index % waveCount].push(item);
  });
  return waves.filter((wave) => wave.length > 0);
}

async function cleanupRunData(db, config) {
  const ridePrefix = `shared_join_${config.runId}_%`;
  const studentPrefix = `shared_join_${config.runId}_student_%`;
  const rideTopicPrefix = `ride:shared_join_${config.runId}_%:state`;
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query(
      `
      delete from realtime.messages
       where topic like $2
          or payload->>'rideId' like $1
      `,
      [ridePrefix, rideTopicPrefix]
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
       )
          or aggregate_id in (
            select offers.id::text
              from internal.driver_offers offers
              join public.rides rides on rides.id = offers.ride_id
             where rides.id like $1
                or rides.pickup_id like $1
                or rides.destination_id like $1
                or rides.student_id like $2
          )
      `,
      [ridePrefix, studentPrefix]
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
       )
      `,
      [ridePrefix, studentPrefix]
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
       )
      `,
      [ridePrefix, studentPrefix]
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
       )
          or student_id like $2
      `,
      [ridePrefix, studentPrefix]
    );
    await client.query(
      `
      delete from public.rides
       where id like $1
          or pickup_id like $1
          or destination_id like $1
          or student_id like $2
      `,
      [ridePrefix, studentPrefix]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function queryRouteGroups(db, route) {
  const rides = await db.query(
    `
    select id, status, seat_count, seat_capacity, passenger_count, created_at, updated_at
      from public.rides
     where pickup_id = $1
       and destination_id = $2
       and ride_type = 'shared'
     order by created_at asc, id asc
    `,
    [route.pickup.id, route.destination.id]
  );
  const rideIds = rides.rows.map((row) => row.id);
  const passengers =
    rideIds.length === 0
      ? { rows: [] }
      : await db.query(
          `
          select ride_id, student_id, seat_count, status
            from public.ride_passengers
           where ride_id = any($1::text[])
           order by ride_id asc, student_id asc
          `,
          [rideIds]
        );
  return {
    rides: rides.rows,
    passengers: passengers.rows,
  };
}

async function assertRouteGrouping({ db, config, route, routeIndex, results }) {
  const failures = [];
  const successful = results.filter((item) => item.response.ok);
  const failed = results.filter((item) => !item.response.ok);
  const expectedRequests = config.requestsPerRoute;
  const expectedGroups = Math.ceil(expectedRequests / config.seatCapacity);
  const expectedFullGroups = Math.floor(expectedRequests / config.seatCapacity);
  const expectedRemainder = expectedRequests % config.seatCapacity;

  if (successful.length !== expectedRequests) {
    failures.push(
      `route ${route.key}: expected ${expectedRequests} successful requests, got ${successful.length}; failures=${JSON.stringify(failed.map((item) => ({ statusCode: item.response.statusCode, body: item.response.body })))}`
    );
  }

  const { rides, passengers } = await queryRouteGroups(db, route);
  if (rides.length !== expectedGroups) {
    failures.push(
      `route ${route.key}: expected ${expectedGroups} groups, got ${rides.length}`
    );
  }

  const totalRideSeats = rides.reduce(
    (sum, ride) => sum + Number(ride.seat_count ?? 0),
    0
  );
  const totalRidePassengers = rides.reduce(
    (sum, ride) => sum + Number(ride.passenger_count ?? 0),
    0
  );
  if (totalRideSeats !== expectedRequests) {
    failures.push(
      `route ${route.key}: total ride seats=${totalRideSeats}, expected ${expectedRequests}`
    );
  }
  if (totalRidePassengers !== expectedRequests) {
    failures.push(
      `route ${route.key}: total ride passenger_count=${totalRidePassengers}, expected ${expectedRequests}`
    );
  }

  const passengersByRide = new Map();
  for (const passenger of passengers) {
    const list = passengersByRide.get(passenger.ride_id) ?? [];
    list.push(passenger);
    passengersByRide.set(passenger.ride_id, list);
  }

  for (const ride of rides) {
    const active = (passengersByRide.get(ride.id) ?? []).filter(
      (item) => item.status === "active"
    );
    const activeSeats = active.reduce((sum, item) => sum + Number(item.seat_count ?? 0), 0);
    if (ride.seat_count !== activeSeats) {
      failures.push(
        `route ${route.key}: ride ${ride.id} seat_count=${ride.seat_count} activeSeats=${activeSeats}`
      );
    }
    if (ride.passenger_count !== active.length) {
      failures.push(
        `route ${route.key}: ride ${ride.id} passenger_count=${ride.passenger_count} activePassengers=${active.length}`
      );
    }
    if (ride.seat_count > config.seatCapacity) {
      failures.push(`route ${route.key}: ride ${ride.id} over capacity ${ride.seat_count}`);
    }
  }

  const fullGroups = rides.filter(
    (ride) => ride.seat_count === config.seatCapacity && ride.status === "waiting"
  );
  const underfilled = rides.filter((ride) => ride.seat_count < config.seatCapacity);
  const waitingForMatch = rides.filter((ride) => ride.status === "waiting_for_match");

  if (fullGroups.length !== expectedFullGroups) {
    failures.push(
      `route ${route.key}: expected ${expectedFullGroups} full waiting groups, got ${fullGroups.length}`
    );
  }
  if (expectedRemainder === 0) {
    if (underfilled.length !== 0) {
      failures.push(
        `route ${route.key}: expected no underfilled groups, got ${JSON.stringify(underfilled)}`
      );
    }
    if (waitingForMatch.length !== 0) {
      failures.push(
        `route ${route.key}: expected no waiting_for_match groups, got ${waitingForMatch.length}`
      );
    }
  } else {
    if (underfilled.length !== 1) {
      failures.push(
        `route ${route.key}: expected one underfilled remainder group, got ${underfilled.length}`
      );
    } else {
      const remainder = underfilled[0];
      if (remainder.status !== "waiting_for_match") {
        failures.push(
          `route ${route.key}: remainder group ${remainder.id} status=${remainder.status}, expected waiting_for_match`
        );
      }
      if (remainder.seat_count !== expectedRemainder) {
        failures.push(
          `route ${route.key}: remainder seats=${remainder.seat_count}, expected ${expectedRemainder}`
        );
      }
    }
    if (waitingForMatch.length !== 1) {
      failures.push(
        `route ${route.key}: expected one waiting_for_match remainder group, got ${waitingForMatch.length}`
      );
    }
  }

  const responseRideIds = new Set(successful.map((item) => responseRideId(item.response)).filter(Boolean));
  const dbRideIds = new Set(rides.map((ride) => ride.id));
  for (const rideId of responseRideIds) {
    if (!dbRideIds.has(rideId)) {
      failures.push(`route ${route.key}: response referenced non-route group ${rideId}`);
    }
  }

  const expectedStudentIds = new Set(results.map((item) => item.student.uid));
  const activePassengerStudents = passengers
    .filter((item) => item.status === "active")
    .map((item) => item.student_id);
  const nonActivePassengers = passengers.filter((item) => item.status !== "active");
  if (nonActivePassengers.length > 0) {
    failures.push(
      `route ${route.key}: expected only active passenger rows, got ${JSON.stringify(nonActivePassengers)}`
    );
  }
  const wrongSeatRows = passengers.filter((item) => Number(item.seat_count) !== 1);
  if (wrongSeatRows.length > 0) {
    failures.push(
      `route ${route.key}: expected every passenger row to reserve exactly 1 seat, got ${JSON.stringify(wrongSeatRows)}`
    );
  }
  const activeStudentSet = new Set(activePassengerStudents);
  if (activePassengerStudents.length !== expectedStudentIds.size) {
    failures.push(
      `route ${route.key}: expected ${expectedStudentIds.size} active passenger rows, got ${activePassengerStudents.length}`
    );
  }
  for (const studentId of expectedStudentIds) {
    if (!activeStudentSet.has(studentId)) {
      failures.push(`route ${route.key}: student ${studentId} missing active passenger row`);
    }
  }
  const duplicates = activePassengerStudents.filter(
    (studentId, index) => activePassengerStudents.indexOf(studentId) !== index
  );
  if (duplicates.length > 0) {
    failures.push(`route ${route.key}: duplicate active passenger students ${JSON.stringify(duplicates)}`);
  }

  const duplicateActive = await db.query(
    `
    select student_id, count(*)::integer as count
      from public.ride_passengers
     where student_id = any($1::text[])
       and status = 'active'
     group by student_id
    having count(*) > 1
    `,
    [Array.from(expectedStudentIds)]
  );
  if (duplicateActive.rows.length > 0) {
    failures.push(
      `route ${route.key}: duplicate active passenger rows ${JSON.stringify(duplicateActive.rows)}`
    );
  }

  if (failures.length > 0) {
    throw new Error(failures.join("; "));
  }

  return {
    route: route.key,
    routeIndex: routeIndex + 1,
    ok: true,
    requests: successful.length,
    expectedGroups,
    groups: rides.length,
    fullGroups: fullGroups.length,
    remainderSeats: expectedRemainder,
    busyRetries: results.reduce((sum, item) => sum + item.busyCount, 0),
  };
}

async function runRoute({ config, db, routeIndex, students }) {
  const route = routeFor(config, routeIndex);
  const requests = students.map((student, requestIndex) => ({
    student,
    requestIndex,
  }));
  const waves = splitIntoWaves(requests, config.waveCount);
  const results = [];

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
    const wave = waves[waveIndex];
    const waveResults = await Promise.all(
      wave.map(({ student, requestIndex }) =>
        createSharedRequestWithRetry({
          config,
          route,
          routeIndex,
          requestIndex,
          student,
        })
      )
    );
    results.push(...waveResults);
    if (waveIndex < waves.length - 1 && config.waveDelayMs > 0) {
      await sleep(config.waveDelayMs);
    }
  }

  return assertRouteGrouping({
    db,
    config,
    route,
    routeIndex,
    results,
  });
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
  return health.body;
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(`
Shared join grouping soak

Creates many one-seat shared ride requests against the same route(s), in simultaneous and delayed waves.
It then asserts the backend produced the minimum possible number of shared groups, no duplicate
underfilled groups while capacity existed, and exact passenger/seat totals.

Required:
  SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL
  STUDENT_ID_TOKENS_FILE, or FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS

Useful env:
  API_BASE_URL=https://uniride-api-staging.onrender.com
  SHARED_JOIN_ROUTE_COUNT=2
  SHARED_JOIN_REQUESTS_PER_ROUTE=25
  SHARED_JOIN_ROUTE_CONCURRENCY=2
  SHARED_JOIN_WAVE_COUNT=3
  SHARED_JOIN_WAVE_DELAY_MS=750
  CLEANUP_BEFORE=true
  CLEANUP_ON_SUCCESS=false

Safety:
  Non-local/non-staging targets require SOAK_ALLOW_NON_STAGING=true and SOAK_CONFIRM=RUN_SHARED_JOIN_GROUPING_SOAK.
`.trim());
    return;
  }

  const config = buildConfig();
  assertSafeConfig(config);
  const studentCount = config.routeCount * config.requestsPerRoute;

  console.log(
    JSON.stringify({
      event: "shared_join_grouping_soak_starting",
      runId: config.runId,
      apiBaseUrl: config.apiBaseUrl,
      routeCount: config.routeCount,
      requestsPerRoute: config.requestsPerRoute,
      routeConcurrency: config.routeConcurrency,
      waveCount: config.waveCount,
      waveDelayMs: config.waveDelayMs,
      studentCount,
    })
  );

  const students = await loadStudentTokens({
    count: studentCount,
    runId: config.runId,
    tokenFile: config.studentTokenFile,
    firebaseWebApiKey: config.firebaseWebApiKey,
  });

  const db = await openDb(config);
  try {
    if (config.cleanupBefore) {
      await cleanupRunData(db, config);
    }
    await preflight({ config });

    const routeIndexes = Array.from({ length: config.routeCount }, (_, index) => index);
    const results = await runWithConcurrency(
      routeIndexes,
      config.routeConcurrency,
      async (routeIndex) => {
        const start = routeIndex * config.requestsPerRoute;
        const routeStudents = students.slice(start, start + config.requestsPerRoute);
        const result = await runRoute({
          config,
          db,
          routeIndex,
          students: routeStudents,
        });
        console.log(JSON.stringify({ event: "shared_join_grouping_route_passed", ...result }));
        return result;
      }
    );

    const summary = {
      event: "shared_join_grouping_soak_finished",
      ok: results.every((item) => item?.ok === true),
      runId: config.runId,
      routesAttempted: results.filter(Boolean).length,
      routesExpected: config.routeCount,
      totalRequests: results.reduce((sum, item) => sum + (item?.requests ?? 0), 0),
      totalGroups: results.reduce((sum, item) => sum + (item?.groups ?? 0), 0),
      totalBusyRetries: results.reduce((sum, item) => sum + (item?.busyRetries ?? 0), 0),
      routes: results,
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
      event: "shared_join_grouping_soak_crashed",
      error: String(error),
      stack: error?.stack ?? null,
    })
  );
  process.exitCode = 1;
});
