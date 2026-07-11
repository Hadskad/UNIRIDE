const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_RIDE_COUNT = 20;
const DEFAULT_DRIVER_COUNT = 20;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_SETTLE_MS = 1_000;
const DEFAULT_COMPLETE_AFTER_RACE = true;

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

function buildRoute(runId) {
  return {
    pickup: {
      id: process.env.PICKUP_ID?.trim() || `accept_race_${runId}_pickup`,
      name: process.env.PICKUP_NAME?.trim() || `Accept Race ${runId} Pickup`,
      lat: Number(process.env.PICKUP_LAT ?? CAMPUS_POINTS.complex.lat),
      lng: Number(process.env.PICKUP_LNG ?? CAMPUS_POINTS.complex.lng),
    },
    destination: {
      id: process.env.DESTINATION_ID?.trim() || `accept_race_${runId}_destination`,
      name:
        process.env.DESTINATION_NAME?.trim() ||
        `Accept Race ${runId} Destination`,
      lat: Number(process.env.DESTINATION_LAT ?? CAMPUS_POINTS.senate.lat),
      lng: Number(process.env.DESTINATION_LNG ?? CAMPUS_POINTS.senate.lng),
    },
  };
}

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  const driverCount = positiveInteger(
    process.env.ACCEPT_RACE_DRIVER_COUNT,
    DEFAULT_DRIVER_COUNT,
    2
  );
  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    rideCount: positiveInteger(
      process.env.ACCEPT_RACE_RIDE_COUNT,
      DEFAULT_RIDE_COUNT,
      1
    ),
    driverCount,
    attemptsPerRide: positiveInteger(
      process.env.ACCEPT_RACE_ATTEMPTS_PER_RIDE,
      driverCount * 2,
      driverCount
    ),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    settleMs: positiveInteger(process.env.ACCEPT_RACE_SETTLE_MS, DEFAULT_SETTLE_MS, 0),
    cleanupBefore: booleanEnv(process.env.CLEANUP_BEFORE, true),
    cleanupOnSuccess: booleanEnv(process.env.CLEANUP_ON_SUCCESS, false),
    completeAfterRace: booleanEnv(
      process.env.ACCEPT_RACE_COMPLETE_AFTER,
      DEFAULT_COMPLETE_AFTER_RACE
    ),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: process.env.SOAK_CONFIRM?.trim() || "",
    firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
    studentTokenFile: process.env.STUDENT_ID_TOKENS_FILE?.trim() || null,
    driverTokenFile: process.env.DRIVER_ID_TOKENS_FILE?.trim() || null,
    route: buildRoute(runId),
  };
}

function assertSafeConfig(config) {
  if (!postgresUrl()) {
    throw new Error(
      "Accept-race soak requires SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL for offer and split-brain invariants."
    );
  }

  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }

  if (config.allowNonStaging && config.requireConfirm !== "RUN_ACCEPT_RACE_SOAK") {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_ACCEPT_RACE_SOAK."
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
  const prefix = process.env[prefixEnv]?.trim() || `accept_race_${runId}_${role}`;
  const tokens = [];

  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Accept Race ${label} ${padded}` });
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function openDb() {
  const { Client } = require("pg");
  const db = new Client({ connectionString: postgresUrl() });
  await db.connect();
  return db;
}

async function cleanupRunData(db, config, identities = {}) {
  const ridePrefix = `accept_race_${config.runId}_ride_%`;
  const studentPrefix = `accept_race_${config.runId}_student_%`;
  const driverPrefix = `accept_race_${config.runId}_driver_%`;
  const studentIds = (identities.students ?? []).map((item) => item.uid).filter(Boolean);
  const driverIds = (identities.drivers ?? []).map((item) => item.uid).filter(Boolean);

  await db.query("begin");
  try {
    await db.query(
      `
      delete from internal.outbox_events
       where aggregate_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
             or student_id = any($4::text[])
             or driver_id = any($5::text[])
       )
          or aggregate_id in (
            select offers.id::text
              from internal.driver_offers offers
              join public.rides rides on rides.id = offers.ride_id
             where rides.id like $1
                or rides.pickup_id = $2
                or rides.destination_id = $3
                or rides.student_id = any($4::text[])
                or rides.driver_id = any($5::text[])
          )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id, studentIds, driverIds]
    );
    await db.query(
      `
      delete from internal.driver_offers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
             or student_id = any($4::text[])
             or driver_id = any($5::text[])
       )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id, studentIds, driverIds]
    );
    await db.query(
      `
      delete from internal.ride_search_state
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
             or student_id = any($4::text[])
             or driver_id = any($5::text[])
       )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id, studentIds, driverIds]
    );
    await db.query(
      `
      delete from public.ride_passengers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
             or student_id = any($4::text[])
             or driver_id = any($5::text[])
       )
          or student_id like $6
          or student_id = any($4::text[])
      `,
      [
        ridePrefix,
        config.route.pickup.id,
        config.route.destination.id,
        studentIds,
        driverIds,
        studentPrefix,
      ]
    );
    await db.query(
      `
      delete from public.rides
       where id like $1
          or pickup_id = $2
          or destination_id = $3
          or student_id like $4
          or driver_id like $5
          or student_id = any($6::text[])
          or driver_id = any($7::text[])
      `,
      [
        ridePrefix,
        config.route.pickup.id,
        config.route.destination.id,
        studentPrefix,
        driverPrefix,
        studentIds,
        driverIds,
      ]
    );
    await db.query(
      "delete from public.driver_locations where driver_id like $1 or driver_id = any($2::text[])",
      [driverPrefix, driverIds]
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback").catch(() => {});
    throw error;
  }
}

function buildRidePayload({ config, index }) {
  const padded = String(index + 1).padStart(5, "0");
  return {
    id: `accept_race_${config.runId}_ride_${padded}`,
    pickupId: config.route.pickup.id,
    pickupLat: config.route.pickup.lat,
    pickupLng: config.route.pickup.lng,
    pickupName: config.route.pickup.name,
    destinationId: config.route.destination.id,
    destLat: config.route.destination.lat,
    destLng: config.route.destination.lng,
    destinationName: config.route.destination.name,
    studentName: `Accept Race Student ${padded}`,
    studentPhone: `+234807${String(index + 1).padStart(7, "0")}`,
    rideType: "private",
    seatCount: 1,
    scheduledTimeLabel: "8:30 AM",
  };
}

function driverCoordinates(config, index) {
  const angle = ((index * 37) % 360) * (Math.PI / 180);
  const radius = 0.002 + ((index % 7) * 0.00035);
  return {
    lat: config.route.pickup.lat + Math.cos(angle) * radius,
    lng: config.route.pickup.lng + Math.sin(angle) * radius,
  };
}

async function postDriverLocation({ config, driver, index }) {
  const coords = driverCoordinates(config, index);
  return fetchJson({
    config,
    method: "POST",
    path: "/driver-location",
    token: driver.idToken,
    body: {
      driverId: driver.uid,
      lat: coords.lat,
      lng: coords.lng,
      sampledAtMs: Date.now(),
      heartbeatAtMs: Date.now(),
      accuracyMeters: 8,
      available: true,
    },
  });
}

async function createRide({ config, student, payload }) {
  return fetchJson({
    config,
    method: "POST",
    path: "/ride-requests",
    token: student.idToken,
    body: payload,
  });
}

async function seedDriverOffers({ db, rideId, drivers, now }) {
  const driverIds = drivers.map((driver) => driver.uid);
  const distances = drivers.map((_, index) => 250 + index * 17);
  const result = await db.query(
    `
    with requested_offers as (
      select *
        from unnest($2::text[], $3::double precision[]) as x(driver_id, distance_meters)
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
        coalesce(rides.ride_type, 'private'),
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
             from internal.driver_offers as existing
            where existing.ride_id = rides.id
              and existing.driver_id = requested_offers.driver_id
              and existing.status = 'pending'
         )
      returning id::text, driver_id
    )
    select id, driver_id from inserted
    `,
    [rideId, driverIds, distances, now]
  );
  return result.rows;
}

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildAcceptAttempts({ drivers, attemptsPerRide }) {
  const attempts = [...drivers];
  while (attempts.length < attemptsPerRide) {
    attempts.push(drivers[attempts.length % drivers.length]);
  }
  return shuffled(attempts.slice(0, attemptsPerRide));
}

async function acceptRide({ config, rideId, driver, driverIndex }) {
  const coords = driverCoordinates(config, driverIndex);
  return fetchJson({
    config,
    method: "POST",
    path: "/accept-ride",
    token: driver.idToken,
    body: {
      rideId,
      driverId: driver.uid,
      driverName: `Accept Race Driver ${driverIndex + 1}`,
      driverPhone: `+234806${String(driverIndex + 1).padStart(7, "0")}`,
      vehicleInfo: `RACE-${String(driverIndex + 1).padStart(3, "0")}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
  });
}

async function queryRaceState({ db, rideId, studentId, driverIds }) {
  const ride = await db.query(
    `
    select
      id,
      status,
      student_id,
      driver_id,
      driver_name,
      ride_state_version,
      updated_at
      from public.rides
     where id = $1
     limit 1
    `,
    [rideId]
  );
  const offers = await db.query(
    `
    select driver_id, status, count(*)::integer as count
      from internal.driver_offers
     where ride_id = $1
     group by driver_id, status
     order by driver_id, status
    `,
    [rideId]
  );
  const pendingOffers = await db.query(
    "select count(*)::integer as count from internal.driver_offers where ride_id = $1 and status = 'pending'",
    [rideId]
  );
  const acceptedOffers = await db.query(
    `
    select driver_id, count(*)::integer as count
      from internal.driver_offers
     where ride_id = $1 and status = 'accepted'
     group by driver_id
     order by driver_id
    `,
    [rideId]
  );
  const withdrawnByDriver = await db.query(
    `
    select driver_id
      from internal.driver_offers
     where ride_id = $1 and status = 'withdrawn'
     group by driver_id
     order by driver_id
    `,
    [rideId]
  );
  const acceptedOutbox = await db.query(
    `
    select count(*)::integer as count
      from internal.outbox_events
     where aggregate_id = $1
       and event_type = 'ride.accepted'
    `,
    [rideId]
  );
  const activeStudentRides = await db.query(
    `
    select count(*)::integer as count
      from public.rides
     where student_id = $1
       and status = any($2::text[])
    `,
    [studentId, ACTIVE_RIDE_STATUSES]
  );
  const activeDriverRides = await db.query(
    `
    select driver_id, count(*)::integer as count
      from public.rides
     where driver_id = any($1::text[])
       and status in ('accepted', 'picked_up', 'in_progress')
     group by driver_id
     order by driver_id
    `,
    [driverIds]
  );
  return {
    ride: ride.rows[0] ?? null,
    offers: offers.rows,
    pendingOffers: pendingOffers.rows[0]?.count ?? 0,
    acceptedOffers: acceptedOffers.rows,
    withdrawnDriverIds: withdrawnByDriver.rows.map((row) => row.driver_id),
    acceptedOutboxCount: acceptedOutbox.rows[0]?.count ?? 0,
    activeStudentRideCount: activeStudentRides.rows[0]?.count ?? 0,
    activeDriverRideCounts: activeDriverRides.rows,
  };
}

function verifyRaceResponses({ rideId, responses }) {
  const accepted = responses.filter((item) => item.response.ok);
  const failures = [];

  if (accepted.length !== 1) {
    failures.push(`expected exactly one accepted API response, got ${accepted.length}`);
  }

  for (const item of responses) {
    const statusCode = item.response.statusCode;
    if (item.response.ok) continue;
    if (statusCode !== 409) {
      failures.push(
        `driver ${item.driver.uid} returned ${statusCode} instead of 409 after losing ${rideId}`
      );
    }
  }

  return {
    failures,
    acceptedDriver: accepted[0]?.driver ?? null,
    acceptedResponse: accepted[0]?.response ?? null,
  };
}

function verifyDbState({ rideId, state, expectedDriverIds, acceptedDriverId }) {
  const failures = [];
  const ride = state.ride;
  if (!ride) {
    return [`ride ${rideId} missing from database`];
  }
  if (ride.status !== "accepted") {
    failures.push(`ride ${rideId} status is ${ride.status}, expected accepted`);
  }
  if (!ride.driver_id) {
    failures.push(`ride ${rideId} has no accepted driver_id`);
  }
  if (acceptedDriverId && ride.driver_id !== acceptedDriverId) {
    failures.push(
      `API winner ${acceptedDriverId} does not match DB winner ${ride.driver_id}`
    );
  }
  if (state.acceptedOffers.length !== 1) {
    failures.push(`expected exactly one accepted offer, got ${state.acceptedOffers.length}`);
  } else if (state.acceptedOffers[0].driver_id !== ride.driver_id) {
    failures.push(
      `accepted offer driver ${state.acceptedOffers[0].driver_id} does not match ride driver ${ride.driver_id}`
    );
  } else if (state.acceptedOffers[0].count !== 1) {
    failures.push(`accepted driver has ${state.acceptedOffers[0].count} accepted offer rows`);
  }
  if (state.pendingOffers !== 0) {
    failures.push(`expected zero pending offers, got ${state.pendingOffers}`);
  }
  const withdrawn = new Set(state.withdrawnDriverIds);
  for (const driverId of expectedDriverIds) {
    if (driverId === ride.driver_id) continue;
    if (!withdrawn.has(driverId)) {
      failures.push(`losing driver ${driverId} has no withdrawn offer`);
    }
  }
  if (state.acceptedOutboxCount !== 1) {
    failures.push(`expected one ride.accepted outbox event, got ${state.acceptedOutboxCount}`);
  }
  if (state.activeStudentRideCount !== 1) {
    failures.push(
      `student active ride count is ${state.activeStudentRideCount}, expected 1 before completion`
    );
  }
  const activeDriverRows = state.activeDriverRideCounts.filter((row) => row.count > 0);
  if (activeDriverRows.length !== 1) {
    failures.push(`expected one driver with an active ride, got ${activeDriverRows.length}`);
  } else {
    const row = activeDriverRows[0];
    if (row.driver_id !== ride.driver_id || row.count !== 1) {
      failures.push(
        `active driver ride state is ${row.driver_id}:${row.count}, expected ${ride.driver_id}:1`
      );
    }
  }
  return failures;
}

async function verifyApiState({ config, rideId, student, drivers, winningDriverId }) {
  const failures = [];
  const studentStatus = await fetchJson({
    config,
    path: `/ride-status/${encodeURIComponent(rideId)}`,
    token: student.idToken,
  });
  if (!studentStatus.ok) {
    failures.push(`student ride-status returned ${studentStatus.statusCode}`);
  } else if (
    studentStatus.body?.status !== "accepted" ||
    studentStatus.body?.driverId !== winningDriverId
  ) {
    failures.push(
      `student ride-status split-brain: status=${studentStatus.body?.status}, driverId=${studentStatus.body?.driverId}`
    );
  }

  const currentStudent = await fetchJson({
    config,
    path: "/rides/current",
    token: student.idToken,
  });
  const currentRide = currentStudent.body?.ride ?? null;
  if (!currentStudent.ok) {
    failures.push(`student current ride returned ${currentStudent.statusCode}`);
  } else if (!currentRide || currentRide.rideId !== rideId || currentRide.driverId !== winningDriverId) {
    failures.push(
      `student current ride split-brain: rideId=${currentRide?.rideId}, driverId=${currentRide?.driverId}`
    );
  }

  for (const driver of drivers) {
    const currentDriver = await fetchJson({
      config,
      path: "/rides/current-driver",
      token: driver.idToken,
    });
    if (!currentDriver.ok) {
      failures.push(`driver ${driver.uid} current ride returned ${currentDriver.statusCode}`);
      continue;
    }
    const ride = currentDriver.body?.ride ?? null;
    if (driver.uid === winningDriverId) {
      if (!ride || ride.rideId !== rideId || ride.driverId !== winningDriverId) {
        failures.push(
          `winner ${driver.uid} current ride mismatch: rideId=${ride?.rideId}, driverId=${ride?.driverId}`
        );
      }
    } else if (ride?.rideId === rideId) {
      failures.push(`losing driver ${driver.uid} kept stale active ride ${rideId}`);
    }

    const available = await fetchJson({
      config,
      path: `/available-rides?lat=${encodeURIComponent(config.route.pickup.lat)}&lng=${encodeURIComponent(config.route.pickup.lng)}&limit=100`,
      token: driver.idToken,
    });
    if (!available.ok) {
      failures.push(`driver ${driver.uid} available-rides returned ${available.statusCode}`);
      continue;
    }
    const offers = Array.isArray(available.body) ? available.body : [];
    if (offers.some((offer) => offer?.id === rideId || offer?.rideId === rideId)) {
      failures.push(`driver ${driver.uid} still sees stale available offer for ${rideId}`);
    }
  }

  return failures;
}

async function completeRide({ config, rideId, winningDriver }) {
  return fetchJson({
    config,
    method: "POST",
    path: "/ride-status-update",
    token: winningDriver.idToken,
    body: {
      rideId,
      status: "completed",
    },
  });
}

async function runOneRace({ config, db, students, drivers, index }) {
  const student = students[index % students.length];
  const payload = buildRidePayload({ config, index });
  const rideId = payload.id;
  const created = await createRide({ config, student, payload });
  if (!created.ok) {
    throw new Error(
      `create ride ${rideId} failed: HTTP ${created.statusCode} ${JSON.stringify(created.body)}`
    );
  }

  const seeded = await seedDriverOffers({
    db,
    rideId,
    drivers,
    now: Date.now(),
  });
  if (seeded.length !== drivers.length) {
    throw new Error(`seeded ${seeded.length} offers for ${rideId}, expected ${drivers.length}`);
  }

  const attempts = buildAcceptAttempts({
    drivers,
    attemptsPerRide: config.attemptsPerRide,
  });
  const byUid = new Map(drivers.map((driver, driverIndex) => [driver.uid, driverIndex]));
  const responses = await Promise.all(
    attempts.map(async (driver, attemptIndex) => ({
      attemptIndex,
      driver,
      response: await acceptRide({
        config,
        rideId,
        driver,
        driverIndex: byUid.get(driver.uid) ?? 0,
      }),
    }))
  );

  if (config.settleMs > 0) {
    await sleep(config.settleMs);
  }

  const responseCheck = verifyRaceResponses({ rideId, responses });
  const acceptedDriver = responseCheck.acceptedDriver;
  const dbState = await queryRaceState({
    db,
    rideId,
    studentId: student.uid,
    driverIds: drivers.map((driver) => driver.uid),
  });
  const dbFailures = verifyDbState({
    rideId,
    state: dbState,
    expectedDriverIds: drivers.map((driver) => driver.uid),
    acceptedDriverId: acceptedDriver?.uid ?? null,
  });
  const apiFailures =
    dbState.ride?.driver_id
      ? await verifyApiState({
          config,
          rideId,
          student,
          drivers,
          winningDriverId: dbState.ride.driver_id,
        })
      : ["skipped API state verification because DB winner is missing"];

  const failures = [...responseCheck.failures, ...dbFailures, ...apiFailures];
  const winningDriver =
    drivers.find((driver) => driver.uid === dbState.ride?.driver_id) ?? acceptedDriver;

  let completed = null;
  if (failures.length === 0 && config.completeAfterRace && winningDriver) {
    completed = await completeRide({ config, rideId, winningDriver });
    if (!completed.ok) {
      failures.push(
        `completion failed for ${rideId}: HTTP ${completed.statusCode} ${JSON.stringify(completed.body)}`
      );
    }
  }

  return {
    rideId,
    ok: failures.length === 0,
    failures,
    acceptedDriverId: dbState.ride?.driver_id ?? null,
    acceptedResponses: responses.filter((item) => item.response.ok).length,
    conflictResponses: responses.filter((item) => item.response.statusCode === 409).length,
    unexpectedResponses: responses
      .filter((item) => !item.response.ok && item.response.statusCode !== 409)
      .map((item) => ({
        driverId: item.driver.uid,
        statusCode: item.response.statusCode,
        body: item.response.body,
      })),
    stateVersion: dbState.ride?.ride_state_version ?? null,
    completed: completed ? completed.ok : false,
  };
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
Accept-race soak

Runs repeated races where many drivers concurrently POST /accept-ride for the same ride.

Required:
  SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL
  STUDENT_ID_TOKENS_FILE and DRIVER_ID_TOKENS_FILE, or FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS

Useful env:
  API_BASE_URL=http://127.0.0.1:3000
  ACCEPT_RACE_RIDE_COUNT=20
  ACCEPT_RACE_DRIVER_COUNT=20
  ACCEPT_RACE_ATTEMPTS_PER_RIDE=40
  ACCEPT_RACE_COMPLETE_AFTER=true
  CLEANUP_BEFORE=true
  CLEANUP_ON_SUCCESS=false

Safety:
  Non-local/non-staging targets require SOAK_ALLOW_NON_STAGING=true and SOAK_CONFIRM=RUN_ACCEPT_RACE_SOAK.
`.trim());
    return;
  }

  const config = buildConfig();
  assertSafeConfig(config);

  console.log(
    JSON.stringify({
      event: "accept_race_soak_starting",
      runId: config.runId,
      apiBaseUrl: config.apiBaseUrl,
      rideCount: config.rideCount,
      driverCount: config.driverCount,
      attemptsPerRide: config.attemptsPerRide,
      route: config.route,
    })
  );

  const [students, drivers] = await Promise.all([
    loadIdentityTokens({
      role: "student",
      count: config.rideCount,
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

  const db = await openDb();
  try {
    if (config.cleanupBefore) {
      await cleanupRunData(db, config, { students, drivers });
    }

    await preflight({ config });

    const locationResults = await Promise.all(
      drivers.map((driver, index) => postDriverLocation({ config, driver, index }))
    );
    const badLocation = locationResults.find((result) => !result.ok);
    if (badLocation) {
      throw new Error(
        `driver location preflight failed: HTTP ${badLocation.statusCode} ${JSON.stringify(badLocation.body)}`
      );
    }

    const results = [];
    for (let index = 0; index < config.rideCount; index += 1) {
      const result = await runOneRace({
        config,
        db,
        students,
        drivers,
        index,
      });
      results.push(result);
      console.log(
        JSON.stringify({
          event: result.ok ? "accept_race_passed" : "accept_race_failed",
          index: index + 1,
          ...result,
        })
      );
      if (!result.ok) {
        break;
      }
    }

    const failed = results.filter((result) => !result.ok);
    const summary = {
      event: "accept_race_soak_finished",
      ok: failed.length === 0 && results.length === config.rideCount,
      runId: config.runId,
      racesAttempted: results.length,
      racesExpected: config.rideCount,
      failures: failed,
      acceptedDrivers: results.map((result) => result.acceptedDriverId),
    };
    console.log(JSON.stringify(summary, null, 2));

    if (summary.ok && config.cleanupOnSuccess) {
      await cleanupRunData(db, config, { students, drivers });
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
      event: "accept_race_soak_crashed",
      error: String(error),
      stack: error?.stack ?? null,
    })
  );
  process.exitCode = 1;
});
