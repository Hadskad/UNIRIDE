const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_COUNT = 100;
const DEFAULT_SEAT_CAPACITY = 5;
const DEFAULT_SEAT_COUNT = 1;
const DEFAULT_CONCURRENCY = 100;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRY_ELAPSED_MS = 12_000;

const RETRY_DELAYS_MS = [
  [400, 800],
  [900, 1500],
  [1800, 3000],
  [3500, 5000],
];

const CAMPUS_POINTS = {
  complex: {
    id: "complex",
    name: "Complex",
    lat: 11.811501437064111,
    lng: 13.204300494794253,
  },
  senate: {
    id: "senate",
    name: "Senate building",
    lat: 11.801857055305284,
    lng: 13.192486257489582,
  },
};

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const normalized = Math.trunc(parsed);
  return normalized > 0 ? normalized : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(value) {
  return (value || DEFAULT_API_BASE_URL).toString().trim().replace(/\/+$/, "");
}

function retryDelayMs(attempt) {
  const [min, max] = RETRY_DELAYS_MS[attempt] ?? [0, 0];
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

function buildConfig() {
  const runId =
    process.env.RUN_ID?.trim() ||
    new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const count = positiveInteger(process.env.COUNT, DEFAULT_COUNT);
  return {
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    runId,
    count,
    concurrency: Math.min(
      count,
      positiveInteger(process.env.CONCURRENCY, DEFAULT_CONCURRENCY)
    ),
    seatCount: positiveInteger(process.env.SEAT_COUNT, DEFAULT_SEAT_COUNT),
    seatCapacity: positiveInteger(process.env.SEAT_CAPACITY, DEFAULT_SEAT_CAPACITY),
    timeoutMs: positiveInteger(process.env.REQUEST_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxRetryElapsedMs: positiveInteger(
      process.env.MAX_RETRY_ELAPSED_MS,
      DEFAULT_MAX_RETRY_ELAPSED_MS
    ),
    tokenFile: process.env.STUDENT_ID_TOKENS_FILE?.trim() || null,
    firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
    studentUidPrefix:
      process.env.TEST_STUDENT_UID_PREFIX?.trim() || `busy_pressure_student_${runId}`,
    pickup: {
      id: process.env.PICKUP_ID?.trim() || CAMPUS_POINTS.complex.id,
      name: process.env.PICKUP_NAME?.trim() || CAMPUS_POINTS.complex.name,
      lat: Number(process.env.PICKUP_LAT ?? CAMPUS_POINTS.complex.lat),
      lng: Number(process.env.PICKUP_LNG ?? CAMPUS_POINTS.complex.lng),
    },
    destination: {
      id: process.env.DESTINATION_ID?.trim() || CAMPUS_POINTS.senate.id,
      name: process.env.DESTINATION_NAME?.trim() || CAMPUS_POINTS.senate.name,
      lat: Number(process.env.DESTINATION_LAT ?? CAMPUS_POINTS.senate.lat),
      lng: Number(process.env.DESTINATION_LNG ?? CAMPUS_POINTS.senate.lng),
    },
  };
}

function parseTokenFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[") || raw.startsWith("{")) {
    const decoded = JSON.parse(raw);
    const items = Array.isArray(decoded) ? decoded : decoded.tokens;
    if (!Array.isArray(items)) {
      throw new Error("Token file JSON must be an array or an object with a tokens array.");
    }
    return items.map((item, index) =>
      typeof item === "string"
        ? { uid: `token_file_student_${index + 1}`, idToken: item }
        : {
            uid: item.uid || `token_file_student_${index + 1}`,
            idToken: item.idToken || item.token,
          }
    );
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((idToken, index) => ({ uid: `token_file_student_${index + 1}`, idToken }));
}

async function mintFirebaseTestStudentTokens(config) {
  if (!config.firebaseWebApiKey) {
    throw new Error(
      "Set STUDENT_ID_TOKENS_FILE, or set FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS."
    );
  }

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

  const auth = getAuth();
  const tokens = [];
  for (let index = 0; index < config.count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${config.studentUidPrefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Busy Pressure Student ${padded}` });
    }
    await auth.setCustomUserClaims(uid, {
      role: "authenticated",
      app_role: "student",
    });
    const customToken = await auth.createCustomToken(uid, {
      role: "authenticated",
      app_role: "student",
    });
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(
        config.firebaseWebApiKey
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
    tokens.push({ uid, idToken: body.idToken });
  }
  return tokens;
}

async function loadStudentTokens(config) {
  const tokens = config.tokenFile
    ? parseTokenFile(config.tokenFile)
    : await mintFirebaseTestStudentTokens(config);
  const valid = tokens.filter((item) => item?.idToken);
  if (valid.length < config.count) {
    throw new Error(`Need ${config.count} student ID tokens, got ${valid.length}.`);
  }
  return valid.slice(0, config.count);
}

function buildRidePayload(config, index) {
  const padded = String(index + 1).padStart(3, "0");
  return {
    id: `busy_pressure_${config.runId}_${padded}`,
    pickupId: config.pickup.id,
    pickupLat: config.pickup.lat,
    pickupLng: config.pickup.lng,
    pickupName: config.pickup.name,
    destinationId: config.destination.id,
    destLat: config.destination.lat,
    destLng: config.destination.lng,
    destinationName: config.destination.name,
    studentName: `Busy Pressure Student ${padded}`,
    studentPhone: `+23480200${String(index + 1).padStart(5, "0")}`,
    rideType: "shared",
    seatCount: config.seatCount,
  };
}

async function postJsonWithTimeout(config, token, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${config.apiBaseUrl}/ride-requests`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch (_) {
      body = { rawBody: text };
    }
    return { statusCode: response.status, ok: response.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

function isSharedRouteBusy(response) {
  return (
    response?.statusCode === 503 &&
    response?.body &&
    response.body.code === "SHARED_ROUTE_BUSY"
  );
}

async function createRideWithRetry(config, token, payload) {
  const startedAt = Date.now();
  let attempt = 0;
  let sharedRouteBusyCount = 0;
  while (true) {
    const response = await postJsonWithTimeout(config, token, payload);
    if (!isSharedRouteBusy(response)) {
      return {
        requestRideId: payload.id,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        elapsedMs: Date.now() - startedAt,
        statusCode: response.statusCode,
        ok: response.ok,
        body: response.body,
      };
    }

    sharedRouteBusyCount += 1;
    if (attempt >= RETRY_DELAYS_MS.length) {
      return {
        requestRideId: payload.id,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        elapsedMs: Date.now() - startedAt,
        statusCode: response.statusCode,
        ok: response.ok,
        body: response.body,
        retryStopped: "max_attempts",
      };
    }

    const delay = retryDelayMs(attempt);
    if (Date.now() - startedAt + delay > config.maxRetryElapsedMs) {
      return {
        requestRideId: payload.id,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        elapsedMs: Date.now() - startedAt,
        statusCode: response.statusCode,
        ok: response.ok,
        body: response.body,
        retryStopped: "max_elapsed",
      };
    }

    attempt += 1;
    await sleep(delay);
  }
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  );
  return results;
}

function postgresUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    null
  );
}

async function verifyWithPostgres(rideIds) {
  const url = postgresUrl();
  if (!url) return null;
  const { Client } = require("pg");
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const groupsResult = await db.query(
      `
      select id, status, seat_count, seat_capacity, passenger_count, created_at
        from public.rides
       where id = any($1::text[])
       order by created_at, id
      `,
      [rideIds]
    );
    const passengersResult = await db.query(
      `
      select ride_id, student_id, seat_count, status
        from public.ride_passengers
       where ride_id = any($1::text[])
       order by ride_id, created_at
      `,
      [rideIds]
    );
    return {
      source: "postgres",
      groups: attachPassengers(groupsResult.rows, passengersResult.rows),
    };
  } finally {
    await db.end();
  }
}

async function verifyWithSupabase(rideIds) {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceKey) return null;

  const { createClient } = require("@supabase/supabase-js");
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: groups, error: groupsError } = await supabase
    .from("rides")
    .select("id,status,seat_count,seat_capacity,passenger_count,created_at")
    .in("id", rideIds)
    .order("created_at", { ascending: true });
  if (groupsError) throw groupsError;

  const { data: passengers, error: passengersError } = await supabase
    .from("ride_passengers")
    .select("ride_id,student_id,seat_count,status")
    .in("ride_id", rideIds)
    .order("created_at", { ascending: true });
  if (passengersError) throw passengersError;

  return {
    source: "supabase",
    groups: attachPassengers(groups || [], passengers || []),
  };
}

function attachPassengers(groups, passengers) {
  const byRide = new Map();
  for (const passenger of passengers) {
    const list = byRide.get(passenger.ride_id) || [];
    list.push({
      studentId: passenger.student_id,
      seatCount: passenger.seat_count,
      status: passenger.status,
    });
    byRide.set(passenger.ride_id, list);
  }
  return groups.map((group) => ({
    id: group.id,
    status: group.status,
    seatCount: group.seat_count,
    seatCapacity: group.seat_capacity,
    passengerCount: group.passenger_count,
    passengers: byRide.get(group.id) || [],
  }));
}

async function verifyDatabase(rideIds) {
  if (rideIds.length === 0) return null;
  return (await verifyWithPostgres(rideIds)) || (await verifyWithSupabase(rideIds));
}

function assertResponses(config, responses) {
  const failures = responses.filter((response) => !response.ok);
  if (failures.length > 0) {
    throw new Error(`Some requests failed after retry: ${JSON.stringify(failures, null, 2)}`);
  }

  const uniqueRideIds = new Set(
    responses.map((response) => response.body?.rideId || response.body?.id).filter(Boolean)
  );
  const expectedGroupCount = Math.ceil(
    (config.count * config.seatCount) / config.seatCapacity
  );
  if (uniqueRideIds.size !== expectedGroupCount) {
    throw new Error(
      `Expected ${expectedGroupCount} resulting shared groups, got ${uniqueRideIds.size}.`
    );
  }
}

function assertDatabaseState(config, verification) {
  if (!verification) {
    console.warn("No DB verification credentials provided; API responses were checked only.");
    return;
  }

  const expectedGroupCount = Math.ceil(
    (config.count * config.seatCount) / config.seatCapacity
  );
  const groups = verification.groups;
  const overfilled = groups.filter((group) => group.seatCount > group.seatCapacity);
  const wrongCapacity = groups.filter((group) => group.seatCapacity !== config.seatCapacity);
  const wrongSeats = groups.filter((group) => group.seatCount !== config.seatCapacity);
  const wrongPassengers = groups.filter(
    (group) => group.passengerCount !== config.seatCapacity
  );
  const notWaiting = groups.filter((group) => group.status !== "waiting");

  if (groups.length !== expectedGroupCount) {
    throw new Error(`Expected ${expectedGroupCount} DB groups, got ${groups.length}.`);
  }
  if (overfilled.length > 0) {
    throw new Error(`Overfilled DB groups found: ${JSON.stringify(overfilled, null, 2)}`);
  }
  if (wrongCapacity.length > 0) {
    throw new Error(`Wrong capacity groups found: ${JSON.stringify(wrongCapacity, null, 2)}`);
  }
  if (wrongSeats.length > 0) {
    throw new Error(`Not all groups filled: ${JSON.stringify(wrongSeats, null, 2)}`);
  }
  if (wrongPassengers.length > 0) {
    throw new Error(
      `Passenger count mismatch: ${JSON.stringify(wrongPassengers, null, 2)}`
    );
  }
  if (notWaiting.length > 0) {
    throw new Error(`Filled groups should be waiting: ${JSON.stringify(notWaiting, null, 2)}`);
  }
}

function summarize(config, responses) {
  const busyResponses = responses.filter((response) => response.sharedRouteBusyCount > 0);
  const attempts = responses.map((response) => response.attempts);
  return {
    requestCount: responses.length,
    concurrency: config.concurrency,
    successfulCount: responses.filter((response) => response.ok).length,
    sharedRouteBusyTotal: responses.reduce(
      (sum, response) => sum + response.sharedRouteBusyCount,
      0
    ),
    requestsThatSawSharedRouteBusy: busyResponses.length,
    maxAttempts: Math.max(...attempts),
    maxElapsedMs: Math.max(...responses.map((response) => response.elapsedMs)),
  };
}

async function main() {
  const config = buildConfig();
  const tokens = await loadStudentTokens(config);
  const items = tokens.map((token, index) => ({
    token: token.idToken,
    payload: buildRidePayload(config, index),
  }));

  const responses = await mapWithConcurrency(
    items,
    config.concurrency,
    (item) => createRideWithRetry(config, item.token, item.payload)
  );

  assertResponses(config, responses);
  const rideIds = [
    ...new Set(responses.map((response) => response.body?.rideId || response.body?.id)),
  ].filter(Boolean);
  const verification = await verifyDatabase(rideIds);
  assertDatabaseState(config, verification);

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: "shared_route_busy_pressure_api",
        apiBaseUrl: config.apiBaseUrl,
        runId: config.runId,
        route: {
          pickupId: config.pickup.id,
          pickupName: config.pickup.name,
          destinationId: config.destination.id,
          destinationName: config.destination.name,
        },
        seatCount: config.seatCount,
        seatCapacity: config.seatCapacity,
        summary: summarize(config, responses),
        responses,
        verification,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
