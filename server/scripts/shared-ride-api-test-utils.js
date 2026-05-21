const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_TIMEOUT_MS = 20_000;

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

function normalizeBaseUrl(value) {
  return (value || DEFAULT_API_BASE_URL).toString().trim().replace(/\/+$/, "");
}

function defaultRunId() {
  return new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
}

function routeConfigFromEnv() {
  return {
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

async function mintFirebaseTestStudentTokens({
  count,
  firebaseWebApiKey,
  studentUidPrefix,
}) {
  if (!firebaseWebApiKey) {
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
  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${studentUidPrefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Shared Test Student ${padded}` });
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
    tokens.push({ uid, idToken: body.idToken });
  }
  return tokens;
}

async function loadStudentTokens({ count, runId, prefixLabel }) {
  const tokenFile = process.env.STUDENT_ID_TOKENS_FILE?.trim() || null;
  const tokens = tokenFile
    ? parseTokenFile(tokenFile)
    : await mintFirebaseTestStudentTokens({
        count,
        firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
        studentUidPrefix:
          process.env.TEST_STUDENT_UID_PREFIX?.trim() || `${prefixLabel}_${runId}`,
      });
  const valid = tokens.filter((item) => item?.idToken);
  if (valid.length < count) {
    throw new Error(`Need ${count} student ID tokens, got ${valid.length}.`);
  }
  return valid.slice(0, count);
}

function buildRidePayload({ runId, route, index, seatCount, idPrefix, namePrefix }) {
  const padded = String(index + 1).padStart(3, "0");
  return {
    id: `${idPrefix}_${runId}_${padded}`,
    pickupId: route.pickup.id,
    pickupLat: route.pickup.lat,
    pickupLng: route.pickup.lng,
    pickupName: route.pickup.name,
    destinationId: route.destination.id,
    destLat: route.destination.lat,
    destLng: route.destination.lng,
    destinationName: route.destination.name,
    studentName: `${namePrefix} ${padded}`,
    studentPhone: `+23480300${String(index + 1).padStart(5, "0")}`,
    rideType: "shared",
    seatCount,
  };
}

async function postRideRequest({ apiBaseUrl, timeoutMs, token, payload }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetch(`${apiBaseUrl}/ride-requests`, {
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
    return {
      requestRideId: payload.id,
      requestedSeats: payload.seatCount,
      statusCode: response.status,
      ok: response.ok,
      body,
    };
  } finally {
    clearTimeout(timer);
  }
}

function postgresUrl() {
  return (
    process.env.SUPABASE_DB_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    null
  );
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
    pickupId: group.pickup_id,
    destinationId: group.destination_id,
    createdAt: group.created_at,
    passengers: byRide.get(group.id) || [],
  }));
}

async function queryGroupsWithPostgres({ route, rideIds, status }) {
  const url = postgresUrl();
  if (!url) return null;
  const { Client } = require("pg");
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const params = [route.pickup.id, route.destination.id];
    let filter = "where pickup_id = $1 and destination_id = $2 and ride_type = 'shared'";
    if (Array.isArray(rideIds) && rideIds.length > 0) {
      params.push(rideIds);
      filter += ` and id = any($${params.length}::text[])`;
    }
    if (status) {
      params.push(status);
      filter += ` and status = $${params.length}`;
    }

    const groupsResult = await db.query(
      `
      select id, status, seat_count, seat_capacity, passenger_count,
             pickup_id, destination_id, created_at
        from public.rides
       ${filter}
       order by created_at, id
      `,
      params
    );
    const groupIds = groupsResult.rows.map((row) => row.id);
    const passengersResult =
      groupIds.length === 0
        ? { rows: [] }
        : await db.query(
            `
            select ride_id, student_id, seat_count, status
              from public.ride_passengers
             where ride_id = any($1::text[])
             order by ride_id, created_at
            `,
            [groupIds]
          );
    return {
      source: "postgres",
      groups: attachPassengers(groupsResult.rows, passengersResult.rows),
    };
  } finally {
    await db.end();
  }
}

async function queryGroupsWithSupabase({ route, rideIds, status }) {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceKey) return null;

  const { createClient } = require("@supabase/supabase-js");
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let query = supabase
    .from("rides")
    .select("id,status,seat_count,seat_capacity,passenger_count,pickup_id,destination_id,created_at")
    .eq("pickup_id", route.pickup.id)
    .eq("destination_id", route.destination.id)
    .eq("ride_type", "shared");
  if (Array.isArray(rideIds) && rideIds.length > 0) {
    query = query.in("id", rideIds);
  }
  if (status) {
    query = query.eq("status", status);
  }
  const { data: groups, error: groupsError } = await query.order("created_at", {
    ascending: true,
  });
  if (groupsError) throw groupsError;

  const groupIds = (groups || []).map((row) => row.id);
  let passengers = [];
  if (groupIds.length > 0) {
    const { data, error } = await supabase
      .from("ride_passengers")
      .select("ride_id,student_id,seat_count,status")
      .in("ride_id", groupIds)
      .order("created_at", { ascending: true });
    if (error) throw error;
    passengers = data || [];
  }

  return {
    source: "supabase",
    groups: attachPassengers(groups || [], passengers),
  };
}

async function querySharedGroups(options) {
  return (
    (await queryGroupsWithPostgres(options)) ||
    (await queryGroupsWithSupabase(options))
  );
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  buildRidePayload,
  defaultRunId,
  loadStudentTokens,
  normalizeBaseUrl,
  positiveInteger,
  postRideRequest,
  querySharedGroups,
  routeConfigFromEnv,
};
