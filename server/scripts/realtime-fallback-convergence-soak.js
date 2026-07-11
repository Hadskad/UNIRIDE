const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_CYCLE_COUNT = 3;
const DEFAULT_DRIVER_COUNT = 4;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_CONVERGENCE_TIMEOUT_MS = 45_000;
const DEFAULT_CONVERGENCE_INTERVAL_MS = 1_000;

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
  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    cycleCount: positiveInteger(
      process.env.REALTIME_CONVERGENCE_CYCLE_COUNT,
      DEFAULT_CYCLE_COUNT,
      1
    ),
    driverCount: positiveInteger(
      process.env.REALTIME_CONVERGENCE_DRIVER_COUNT,
      DEFAULT_DRIVER_COUNT,
      3
    ),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    convergenceTimeoutMs: positiveInteger(
      process.env.REALTIME_CONVERGENCE_TIMEOUT_MS,
      DEFAULT_CONVERGENCE_TIMEOUT_MS,
      1_000
    ),
    convergenceIntervalMs: positiveInteger(
      process.env.REALTIME_CONVERGENCE_INTERVAL_MS,
      DEFAULT_CONVERGENCE_INTERVAL_MS,
      100
    ),
    cleanupBefore: booleanEnv(process.env.CLEANUP_BEFORE, true),
    cleanupOnSuccess: booleanEnv(process.env.CLEANUP_ON_SUCCESS, false),
    strictOutbox: booleanEnv(process.env.REALTIME_CONVERGENCE_STRICT_OUTBOX, false),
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
      "Realtime fallback convergence soak requires SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL."
    );
  }
  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }
  if (
    config.allowNonStaging &&
    config.requireConfirm !== "RUN_REALTIME_FALLBACK_CONVERGENCE_SOAK"
  ) {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_REALTIME_FALLBACK_CONVERGENCE_SOAK."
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

async function mintFirebaseTokens({ count, runId, firebaseWebApiKey, role }) {
  if (!firebaseWebApiKey) {
    throw new Error(
      `Set ${role.toUpperCase()}_ID_TOKENS_FILE, or set FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS.`
    );
  }

  const auth = loadFirebaseAdmin();
  const appRole = role === "driver" ? "rider" : "student";
  const defaultPrefix = `realtime_conv_${runId}_${role}`;
  const prefix =
    (role === "driver"
      ? process.env.TEST_DRIVER_UID_PREFIX?.trim()
      : process.env.TEST_STUDENT_UID_PREFIX?.trim()) || defaultPrefix;
  const tokens = [];

  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(4, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Realtime ${role} ${padded}` });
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

async function loadTokens({ count, runId, tokenFile, firebaseWebApiKey, role }) {
  const tokens = tokenFile
    ? parseTokenFile(tokenFile, role)
    : await mintFirebaseTokens({ count, runId, firebaseWebApiKey, role });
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
    max: Math.max(6, config.driverCount + 2),
  });
  await db.query("select 1");
  return db;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requireOk(response, label) {
  if (!response?.ok) {
    throw new Error(`${label} failed: HTTP ${response?.statusCode} ${JSON.stringify(response?.body)}`);
  }
  return response;
}

async function waitFor(label, config, fn) {
  const deadline = Date.now() + config.convergenceTimeoutMs;
  let last = null;
  while (Date.now() <= deadline) {
    last = await fn();
    if (last?.ok) return last;
    await sleep(config.convergenceIntervalMs);
  }
  throw new Error(`${label} did not converge: ${JSON.stringify(last)}`);
}

function routeFor(config, cycleIndex) {
  const padded = String(cycleIndex + 1).padStart(4, "0");
  return {
    pickup: {
      id: `realtime_conv_${config.runId}_${padded}_pickup`,
      name: `Realtime Convergence ${padded} Pickup`,
      lat: CAMPUS_POINTS.complex.lat + cycleIndex * 0.00002,
      lng: CAMPUS_POINTS.complex.lng + cycleIndex * 0.00002,
    },
    destination: {
      id: `realtime_conv_${config.runId}_${padded}_destination`,
      name: `Realtime Convergence ${padded} Destination`,
      lat: CAMPUS_POINTS.senate.lat + cycleIndex * 0.00002,
      lng: CAMPUS_POINTS.senate.lng + cycleIndex * 0.00002,
    },
  };
}

function rideIdFor(config, cycleIndex) {
  return `realtime_conv_${config.runId}_ride_${String(cycleIndex + 1).padStart(4, "0")}`;
}

function buildRidePayload({ config, cycleIndex, student }) {
  const route = routeFor(config, cycleIndex);
  return {
    id: rideIdFor(config, cycleIndex),
    pickupId: route.pickup.id,
    pickupLat: route.pickup.lat,
    pickupLng: route.pickup.lng,
    pickupName: route.pickup.name,
    destinationId: route.destination.id,
    destLat: route.destination.lat,
    destLng: route.destination.lng,
    destinationName: route.destination.name,
    studentName: `Realtime Convergence ${student.uid}`,
    studentPhone: `+234812${String(cycleIndex + 1).padStart(7, "0")}`,
    rideType: "private",
    seatCount: 1,
    scheduledTimeLabel: "8:30 AM",
  };
}

function driverCoordinates(cycleIndex, driverIndex) {
  const angle = ((driverIndex * 43 + cycleIndex * 19) % 360) * (Math.PI / 180);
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

async function createRide({ config, student, payload }) {
  return fetchJson({
    config,
    method: "POST",
    path: "/ride-requests",
    token: student.idToken,
    body: payload,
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
      driverName: `Realtime Driver ${driverIndex + 1}`,
      driverPhone: `+234813${String(driverIndex + 1).padStart(7, "0")}`,
      vehicleInfo: `RT-${String(driverIndex + 1).padStart(3, "0")}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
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

async function seedDriverOffers({ db, rideId, drivers, now }) {
  const driverIds = drivers.map((driver) => driver.uid);
  const distances = drivers.map((_, index) => 220 + index * 19);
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

async function cleanupRunData(db, config) {
  const ridePrefix = `realtime_conv_${config.runId}_%`;
  const studentPrefix = `realtime_conv_${config.runId}_student_%`;
  const driverPrefix = `realtime_conv_${config.runId}_driver_%`;
  const fcmTokenPrefix = `realtime_conv_${config.runId}_bad_fcm_%`;
  const rideTopicPrefix = `ride:realtime_conv_${config.runId}_%:state`;
  const driverTopicPrefix = `driver:realtime_conv_${config.runId}_driver_%:offers`;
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
          or driver_id like $3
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
    await client.query(
      "delete from public.driver_locations where driver_id like $1",
      [driverPrefix]
    );
    await client.query(
      "delete from public.user_fcm_tokens where uid like $1 or uid like $2 or token like $3",
      [studentPrefix, driverPrefix, fcmTokenPrefix]
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function insertBadFcmTokens({ db, config, students, drivers }) {
  const now = Date.now();
  const users = [...students, ...drivers];
  const values = users.map((user, index) => ({
    uid: user.uid,
    token: `realtime_conv_${config.runId}_bad_fcm_${String(index + 1).padStart(4, "0")}`,
    platform: index % 2 === 0 ? "android" : "ios",
  }));
  await db.query(
    `
    insert into public.user_fcm_tokens(uid, token, platform, updated_at)
    select item.uid, item.token, item.platform, $2
      from jsonb_to_recordset($1::jsonb) as item(uid text, token text, platform text)
    on conflict (token) do update
      set uid = excluded.uid,
          platform = excluded.platform,
          updated_at = excluded.updated_at
    `,
    [JSON.stringify(values), now]
  );
  return values.length;
}

async function deleteRealtimeMessagesForCycle({ db, rideId, drivers }) {
  const driverTopics = drivers.map((driver) => `driver:${driver.uid}:offers`);
  const result = await db.query(
    `
    delete from realtime.messages
     where topic = $1
        or topic = any($2::text[])
        or payload->>'rideId' = $3
    `,
    [`ride:${rideId}:state`, driverTopics, rideId]
  );
  return result.rowCount ?? 0;
}

async function queryRide(db, rideId) {
  const result = await db.query(
    `
    select id, status, student_id, driver_id, ride_type, ride_state_version, updated_at
      from public.rides
     where id = $1
     limit 1
    `,
    [rideId]
  );
  return result.rows[0] ?? null;
}

async function queryOfferSummary(db, rideId) {
  const result = await db.query(
    `
    select driver_id, status, count(*)::integer as count
      from internal.driver_offers
     where ride_id = $1
     group by driver_id, status
     order by driver_id, status
    `,
    [rideId]
  );
  return result.rows;
}

async function queryRunInvariants(db, config, studentIds, driverIds) {
  const ridePrefix = `realtime_conv_${config.runId}_%`;
  const duplicateStudents = await db.query(
    `
    select student_id, count(*)::integer as count
      from public.rides
     where student_id = any($1::text[])
       and status = any($2::text[])
     group by student_id
    having count(*) > 1
    `,
    [studentIds, ACTIVE_RIDE_STATUSES]
  );
  const duplicateDrivers = await db.query(
    `
    select driver_id, count(*)::integer as count
      from public.rides
     where driver_id = any($1::text[])
       and status in ('accepted', 'picked_up', 'in_progress')
     group by driver_id
    having count(*) > 1
    `,
    [driverIds]
  );
  const stalePendingOffers = await db.query(
    `
    select offers.ride_id, offers.driver_id, rides.status, count(*)::integer as count
      from internal.driver_offers offers
      join public.rides rides on rides.id = offers.ride_id
     where rides.id like $1
       and offers.status = 'pending'
       and rides.status <> 'waiting'
     group by offers.ride_id, offers.driver_id, rides.status
    `,
    [ridePrefix]
  );
  const duplicatePendingOffers = await db.query(
    `
    select ride_id, driver_id, count(*)::integer as count
      from internal.driver_offers
     where ride_id like $1
       and status = 'pending'
     group by ride_id, driver_id
    having count(*) > 1
    `,
    [ridePrefix]
  );
  const activeCompleted = await db.query(
    `
    select id, student_id, driver_id, status
      from public.rides
     where id like $1
       and status in ('completed', 'cancelled')
       and (
         student_id = any($2::text[])
         or driver_id = any($3::text[])
       )
    `,
    [ridePrefix, studentIds, driverIds]
  );
  return {
    duplicateStudents: duplicateStudents.rows,
    duplicateDrivers: duplicateDrivers.rows,
    stalePendingOffers: stalePendingOffers.rows,
    duplicatePendingOffers: duplicatePendingOffers.rows,
    terminalRideRows: activeCompleted.rows,
  };
}

async function queryOutboxSummary(db, config) {
  const ridePrefix = `realtime_conv_${config.runId}_%`;
  const now = Date.now();
  const result = await db.query(
    `
    select
      coalesce(sum(case when status = 'failed' then 1 else 0 end), 0)::integer as failed_count,
      coalesce(sum(case when status = 'processing' then 1 else 0 end), 0)::integer as processing_count,
      coalesce(sum(case when status in ('pending', 'failed') and available_at <= $2 then 1 else 0 end), 0)::integer as ready_count,
      coalesce(sum(case when status = 'pending' and available_at > $2 then 1 else 0 end), 0)::integer as delayed_count
     from internal.outbox_events
     where aggregate_id in (
       select id from public.rides
        where id like $1
           or pickup_id like $1
           or destination_id like $1
     )
        or aggregate_id in (
          select offers.id::text
            from internal.driver_offers offers
            join public.rides rides on rides.id = offers.ride_id
           where rides.id like $1
              or rides.pickup_id like $1
              or rides.destination_id like $1
        )
    `,
    [ridePrefix, now]
  );
  return result.rows[0] ?? {
    failed_count: 0,
    processing_count: 0,
    ready_count: 0,
    delayed_count: 0,
  };
}

async function authorizeTopic(db, { uid, appRole, topic }) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query(
      "select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: uid, app_role: appRole })]
    );
    const result = await client.query(
      "select public.authorize_uniride_realtime_read($1) as allowed",
      [topic]
    );
    await client.query("commit");
    return result.rows[0]?.allowed === true;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function assertRealtimeAuth({ db, rideId, student, winner, loser, stranger }) {
  const checks = [
    {
      label: "student can read own ride state",
      expected: true,
      actual: await authorizeTopic(db, {
        uid: student.uid,
        appRole: "student",
        topic: `ride:${rideId}:state`,
      }),
    },
    {
      label: "winner can read assigned ride state",
      expected: true,
      actual: await authorizeTopic(db, {
        uid: winner.uid,
        appRole: "rider",
        topic: `ride:${rideId}:state`,
      }),
    },
    {
      label: "loser cannot read accepted ride state",
      expected: false,
      actual: await authorizeTopic(db, {
        uid: loser.uid,
        appRole: "rider",
        topic: `ride:${rideId}:state`,
      }),
    },
    {
      label: "stranger cannot read ride state",
      expected: false,
      actual: await authorizeTopic(db, {
        uid: stranger.uid,
        appRole: "student",
        topic: `ride:${rideId}:state`,
      }),
    },
    {
      label: "driver can read own offers topic",
      expected: true,
      actual: await authorizeTopic(db, {
        uid: winner.uid,
        appRole: "rider",
        topic: `driver:${winner.uid}:offers`,
      }),
    },
    {
      label: "student cannot read driver offers topic",
      expected: false,
      actual: await authorizeTopic(db, {
        uid: student.uid,
        appRole: "student",
        topic: `driver:${winner.uid}:offers`,
      }),
    },
    {
      label: "driver cannot read another driver's offers topic",
      expected: false,
      actual: await authorizeTopic(db, {
        uid: loser.uid,
        appRole: "rider",
        topic: `driver:${winner.uid}:offers`,
      }),
    },
    {
      label: "malformed topic is rejected",
      expected: false,
      actual: await authorizeTopic(db, {
        uid: winner.uid,
        appRole: "rider",
        topic: "ride::state",
      }),
    },
  ];
  const failures = checks.filter((check) => check.actual !== check.expected);
  if (failures.length > 0) {
    throw new Error(`realtime auth failures: ${JSON.stringify(failures)}`);
  }
  return checks.length;
}

function responseRideId(response) {
  return response.body?.rideId || response.body?.id || response.body?.ride?.rideId || response.body?.ride?.id;
}

function currentRideFromResponse(response) {
  if (
    response?.body &&
    typeof response.body === "object" &&
    Object.prototype.hasOwnProperty.call(response.body, "ride")
  ) {
    return response.body.ride;
  }
  return response?.body ?? null;
}

async function fetchAvailableRides({ config, driver, cycleIndex, driverIndex }) {
  const coords = driverCoordinates(cycleIndex, driverIndex);
  return fetchJson({
    config,
    path: `/available-rides?lat=${encodeURIComponent(coords.lat)}&lng=${encodeURIComponent(coords.lng)}&limit=100`,
    token: driver.idToken,
  });
}

function bodyContainsRide(body, rideId) {
  const items = Array.isArray(body) ? body : [];
  return items.some((offer) => offer?.id === rideId || offer?.rideId === rideId);
}

async function assertDriverOfferSnapshots({ config, rideId, drivers, cycleIndex, expectedVisible }) {
  const failures = [];
  for (let index = 0; index < drivers.length; index += 1) {
    const driver = drivers[index];
    const response = await fetchAvailableRides({
      config,
      driver,
      cycleIndex,
      driverIndex: index,
    });
    if (!response.ok) {
      failures.push(`driver ${driver.uid} available-rides returned ${response.statusCode}`);
      continue;
    }
    const visible = bodyContainsRide(response.body, rideId);
    const shouldBeVisible = expectedVisible.has(driver.uid);
    if (visible !== shouldBeVisible) {
      failures.push(
        `driver ${driver.uid} available-rides visible=${visible}, expected ${shouldBeVisible}`
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join("; "));
  }
}

async function assertAcceptedSnapshots({ config, rideId, student, drivers, winner }) {
  await waitFor(`student ride-status accepted ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: `/ride-status/${encodeURIComponent(rideId)}`,
      token: student.idToken,
    });
    return {
      ok: response.ok &&
        response.body?.status === "accepted" &&
        response.body?.driverId === winner.uid,
      response,
    };
  });

  await waitFor(`student current ride accepted ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: "/rides/current",
      token: student.idToken,
    });
    const ride = currentRideFromResponse(response);
    return {
      ok: response.ok &&
        ride?.rideId === rideId &&
        ride?.status === "accepted" &&
        ride?.driverId === winner.uid,
      response,
    };
  });

  for (const driver of drivers) {
    await waitFor(`driver current ride accepted/empty ${driver.uid}`, config, async () => {
      const response = await fetchJson({
        config,
        path: "/rides/current-driver",
        token: driver.idToken,
      });
      const ride = currentRideFromResponse(response);
      const ok = driver.uid === winner.uid
        ? response.ok && ride?.rideId === rideId && ride?.status === "accepted"
        : response.ok && (!ride || ride.rideId !== rideId);
      return { ok, response };
    });
  }
}

async function assertWaitingSnapshots({ config, rideId, student, drivers }) {
  await waitFor(`student ride-status waiting ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: `/ride-status/${encodeURIComponent(rideId)}`,
      token: student.idToken,
    });
    return {
      ok: response.ok &&
        response.body?.status === "waiting" &&
        !response.body?.driverId,
      response,
    };
  });

  await waitFor(`student current ride waiting ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: "/rides/current",
      token: student.idToken,
    });
    const ride = currentRideFromResponse(response);
    return {
      ok: response.ok &&
        ride?.rideId === rideId &&
        ride?.status === "waiting" &&
        !ride?.driverId,
      response,
    };
  });

  for (const driver of drivers) {
    await waitFor(`driver current ride empty after requeue ${driver.uid}`, config, async () => {
      const response = await fetchJson({
        config,
        path: "/rides/current-driver",
        token: driver.idToken,
      });
      const ride = currentRideFromResponse(response);
      return { ok: response.ok && (!ride || ride.rideId !== rideId), response };
    });
  }
}

async function assertCompletedSnapshots({ config, rideId, student, drivers }) {
  await waitFor(`student ride-status completed ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: `/ride-status/${encodeURIComponent(rideId)}`,
      token: student.idToken,
    });
    return {
      ok: response.ok && response.body?.status === "completed",
      response,
    };
  });

  await waitFor(`student current ride cleared ${rideId}`, config, async () => {
    const response = await fetchJson({
      config,
      path: "/rides/current",
      token: student.idToken,
    });
    const ride = currentRideFromResponse(response);
    return { ok: response.ok && (!ride || ride.rideId !== rideId), response };
  });

  for (const driver of drivers) {
    await waitFor(`driver current ride cleared after complete ${driver.uid}`, config, async () => {
      const response = await fetchJson({
        config,
        path: "/rides/current-driver",
        token: driver.idToken,
      });
      const ride = currentRideFromResponse(response);
      return { ok: response.ok && (!ride || ride.rideId !== rideId), response };
    });
  }
}

async function assertNoUiDangerousState({ db, config, studentIds, driverIds, stage }) {
  const invariants = await queryRunInvariants(db, config, studentIds, driverIds);
  const failures = [];
  if (invariants.duplicateStudents.length > 0) {
    failures.push(`duplicate active student rides ${JSON.stringify(invariants.duplicateStudents)}`);
  }
  if (invariants.duplicateDrivers.length > 0) {
    failures.push(`duplicate active driver rides ${JSON.stringify(invariants.duplicateDrivers)}`);
  }
  if (invariants.stalePendingOffers.length > 0) {
    failures.push(`pending offers on non-waiting rides ${JSON.stringify(invariants.stalePendingOffers)}`);
  }
  if (invariants.duplicatePendingOffers.length > 0) {
    failures.push(`duplicate pending driver offers ${JSON.stringify(invariants.duplicatePendingOffers)}`);
  }
  if (failures.length > 0) {
    throw new Error(`${stage}: ${failures.join("; ")}`);
  }
}

async function runCycle({ config, db, cycleIndex, students, drivers }) {
  const student = students[cycleIndex];
  const stranger = students[students.length - 1];
  const rideId = rideIdFor(config, cycleIndex);
  const payload = buildRidePayload({ config, cycleIndex, student });
  const offeredDrivers = drivers.slice(0, Math.min(config.driverCount, drivers.length - 1));
  const winner = offeredDrivers[cycleIndex % offeredDrivers.length];
  const loser = offeredDrivers.find((driver) => driver.uid !== winner.uid) ?? offeredDrivers[0];

  for (let index = 0; index < drivers.length; index += 1) {
    requireOk(
      await postDriverLocation({ config, driver: drivers[index], cycleIndex, driverIndex: index }),
      `cycle ${cycleIndex + 1}: post driver location ${drivers[index].uid}`
    );
  }

  const created = requireOk(
    await createRide({ config, student, payload }),
    `cycle ${cycleIndex + 1}: create ride`
  );
  const createdRideId = responseRideId(created);
  if (createdRideId !== rideId) {
    throw new Error(`cycle ${cycleIndex + 1}: expected ride ${rideId}, got ${createdRideId}`);
  }

  const seeded = await seedDriverOffers({
    db,
    rideId,
    drivers: offeredDrivers,
    now: Date.now(),
  });
  if (seeded.length !== offeredDrivers.length) {
    throw new Error(
      `cycle ${cycleIndex + 1}: seeded ${seeded.length} driver offers, expected ${offeredDrivers.length}`
    );
  }
  await assertDriverOfferSnapshots({
    config,
    rideId,
    drivers,
    cycleIndex,
    expectedVisible: new Set(offeredDrivers.map((driver) => driver.uid)),
  });

  const removedBeforeAccept = await deleteRealtimeMessagesForCycle({
    db,
    rideId,
    drivers,
  });

  requireOk(
    await acceptRide({
      config,
      rideId,
      driver: winner,
      cycleIndex,
      driverIndex: drivers.findIndex((driver) => driver.uid === winner.uid),
    }),
    `cycle ${cycleIndex + 1}: accept ride`
  );

  const removedAfterAccept = await deleteRealtimeMessagesForCycle({
    db,
    rideId,
    drivers,
  });
  await assertAcceptedSnapshots({ config, rideId, student, drivers, winner });
  await assertDriverOfferSnapshots({
    config,
    rideId,
    drivers,
    cycleIndex,
    expectedVisible: new Set(),
  });
  await assertRealtimeAuth({ db, rideId, student, winner, loser, stranger });

  requireOk(
    await updateRideStatus({
      config,
      rideId,
      status: "waiting",
      token: winner.idToken,
      driverId: winner.uid,
    }),
    `cycle ${cycleIndex + 1}: requeue ride`
  );
  const removedAfterRequeue = await deleteRealtimeMessagesForCycle({
    db,
    rideId,
    drivers,
  });
  await assertWaitingSnapshots({ config, rideId, student, drivers });
  await assertNoUiDangerousState({
    db,
    config,
    studentIds: students.map((item) => item.uid),
    driverIds: drivers.map((item) => item.uid),
    stage: `cycle ${cycleIndex + 1} after requeue`,
  });

  const secondOffers = await seedDriverOffers({
    db,
    rideId,
    drivers: offeredDrivers,
    now: Date.now(),
  });
  if (secondOffers.length !== offeredDrivers.length) {
    throw new Error(
      `cycle ${cycleIndex + 1}: seeded ${secondOffers.length} post-requeue offers, expected ${offeredDrivers.length}`
    );
  }
  await assertDriverOfferSnapshots({
    config,
    rideId,
    drivers,
    cycleIndex,
    expectedVisible: new Set(offeredDrivers.map((driver) => driver.uid)),
  });

  requireOk(
    await acceptRide({
      config,
      rideId,
      driver: winner,
      cycleIndex,
      driverIndex: drivers.findIndex((driver) => driver.uid === winner.uid),
    }),
    `cycle ${cycleIndex + 1}: accept ride after requeue`
  );
  await deleteRealtimeMessagesForCycle({ db, rideId, drivers });
  await assertAcceptedSnapshots({ config, rideId, student, drivers, winner });

  requireOk(
    await updateRideStatus({
      config,
      rideId,
      status: "completed",
      token: winner.idToken,
      driverId: winner.uid,
    }),
    `cycle ${cycleIndex + 1}: complete ride`
  );
  const removedAfterComplete = await deleteRealtimeMessagesForCycle({
    db,
    rideId,
    drivers,
  });
  await assertCompletedSnapshots({ config, rideId, student, drivers });
  await assertDriverOfferSnapshots({
    config,
    rideId,
    drivers,
    cycleIndex,
    expectedVisible: new Set(),
  });
  await assertNoUiDangerousState({
    db,
    config,
    studentIds: students.map((item) => item.uid),
    driverIds: drivers.map((item) => item.uid),
    stage: `cycle ${cycleIndex + 1} complete`,
  });

  const ride = await queryRide(db, rideId);
  const offers = await queryOfferSummary(db, rideId);
  return {
    cycle: cycleIndex + 1,
    ok: true,
    rideId,
    finalStatus: ride?.status ?? null,
    winner: winner.uid,
    offeredDrivers: offeredDrivers.length,
    offerSummary: offers,
    realtimeMessagesRemoved:
      removedBeforeAccept + removedAfterAccept + removedAfterRequeue + removedAfterComplete,
  };
}

async function preflight({ config }) {
  const health = await fetchJson({ config, path: "/health/deep" });
  if (!health.ok) {
    throw new Error(`Preflight /health/deep failed: HTTP ${health.statusCode}`);
  }
  const flags = health.body?.flags ?? {};
  if (flags.driverOffersSnapshotSource !== "hybrid") {
    throw new Error(
      `This soak requires HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE=hybrid so /available-rides reflects durable driver offers. health.flags.driverOffersSnapshotSource=${JSON.stringify(flags.driverOffersSnapshotSource)}`
    );
  }
  return health.body;
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(`
Realtime fallback convergence soak

Backend-only convergence test for missed realtime delivery, realtime auth rejection,
bad FCM tokens, and delayed/bypassed worker broadcasts. It validates snapshot/polling
truth through /ride-status, /rides/current, /rides/current-driver, and /available-rides.

Required:
  SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL
  STUDENT_ID_TOKENS_FILE and DRIVER_ID_TOKENS_FILE, or FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS

Useful env:
  API_BASE_URL=https://uniride-api-staging.onrender.com
  REALTIME_CONVERGENCE_CYCLE_COUNT=3
  REALTIME_CONVERGENCE_DRIVER_COUNT=4
  REALTIME_CONVERGENCE_TIMEOUT_MS=45000
  CLEANUP_BEFORE=true
  CLEANUP_ON_SUCCESS=false
  REALTIME_CONVERGENCE_STRICT_OUTBOX=false

Safety:
  Non-local/non-staging targets require SOAK_ALLOW_NON_STAGING=true and SOAK_CONFIRM=RUN_REALTIME_FALLBACK_CONVERGENCE_SOAK.
`.trim());
    return;
  }

  const config = buildConfig();
  assertSafeConfig(config);
  const studentCount = config.cycleCount + 1;
  const driverCount = config.driverCount + 1;

  console.log(
    JSON.stringify({
      event: "realtime_fallback_convergence_soak_starting",
      runId: config.runId,
      apiBaseUrl: config.apiBaseUrl,
      cycleCount: config.cycleCount,
      driverCount: config.driverCount,
      studentCount,
      strictOutbox: config.strictOutbox,
    })
  );

  const students = await loadTokens({
    count: studentCount,
    runId: config.runId,
    tokenFile: config.studentTokenFile,
    firebaseWebApiKey: config.firebaseWebApiKey,
    role: "student",
  });
  const drivers = await loadTokens({
    count: driverCount,
    runId: config.runId,
    tokenFile: config.driverTokenFile,
    firebaseWebApiKey: config.firebaseWebApiKey,
    role: "driver",
  });

  const db = await openDb(config);
  try {
    if (config.cleanupBefore) {
      await cleanupRunData(db, config);
    }
    await preflight({ config });
    const badFcmTokenCount = await insertBadFcmTokens({
      db,
      config,
      students,
      drivers,
    });

    const results = [];
    for (let cycleIndex = 0; cycleIndex < config.cycleCount; cycleIndex += 1) {
      const result = await runCycle({
        config,
        db,
        cycleIndex,
        students,
        drivers,
      });
      results.push(result);
      console.log(JSON.stringify({ event: "realtime_fallback_convergence_cycle_passed", ...result }));
    }

    const outbox = await queryOutboxSummary(db, config);
    if (
      config.strictOutbox &&
      (outbox.failed_count > 0 || outbox.processing_count > 0 || outbox.ready_count > 0)
    ) {
      throw new Error(`strict outbox check failed: ${JSON.stringify(outbox)}`);
    }

    const summary = {
      event: "realtime_fallback_convergence_soak_finished",
      ok: results.every((item) => item.ok),
      runId: config.runId,
      cyclesAttempted: results.length,
      cyclesExpected: config.cycleCount,
      badFcmTokenCount,
      outbox,
      results,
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
      event: "realtime_fallback_convergence_soak_crashed",
      error: String(error),
      stack: error?.stack ?? null,
    })
  );
  process.exitCode = 1;
});
