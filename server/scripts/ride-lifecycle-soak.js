const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_DURATION_MINUTES = 30;
const DEFAULT_MIN_DURATION_MINUTES = 30;
const DEFAULT_MAX_DURATION_MINUTES = 60;
const DEFAULT_STUDENT_COUNT = 40;
const DEFAULT_DRIVER_COUNT = 12;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_HEALTH_INTERVAL_MS = 5_000;
const DEFAULT_INVARIANT_INTERVAL_MS = 15_000;
const DEFAULT_STATUS_POLL_INTERVAL_MS = 8_000;
const DEFAULT_STUDENT_ACTION_INTERVAL_MS = 5_000;
const DEFAULT_DRIVER_LOCATION_INTERVAL_MS = 5_000;
const DEFAULT_DRIVER_OFFER_INTERVAL_MS = 3_000;
const DEFAULT_DRIVER_CHURN_INTERVAL_MS = 4_000;
const DEFAULT_FINAL_DRAIN_TIMEOUT_MS = 120_000;
const DEFAULT_FINAL_DRAIN_INTERVAL_MS = 5_000;
const DEFAULT_MAX_READY_OUTBOX_AGE_MS = 120_000;
const DEFAULT_STUCK_WAITING_MS = 10 * 60_000;
const DEFAULT_MAX_OUTBOX_ATTEMPT_COUNT = 5;
const DEFAULT_MAX_OPERATION_P95_MS = 10_000;
const DEFAULT_LATENCY_GROWTH_FACTOR = 3;
const DEFAULT_SEAT_CAPACITY = 5;
const DEFAULT_SHARED_REQUEST_PERCENT = 35;
const DEFAULT_CANCEL_WAITING_PERCENT = 18;
const DEFAULT_CANCEL_SHARED_MATCH_PERCENT = 45;
const DEFAULT_REQUEUE_ACCEPTED_PERCENT = 25;
const DEFAULT_PROGRESS_ACCEPTED_PERCENT = 30;
const DEFAULT_COMPLETE_ACCEPTED_PERCENT = 55;
const DEFAULT_AVAILABLE_PERCENT = 85;
const DEFAULT_AVAILABLE_RIDES_LIMIT = 20;
const DEFAULT_MIN_CREATE_COUNT = 5;
const DEFAULT_MIN_SHARED_CREATE_COUNT = 1;
const DEFAULT_MIN_PRIVATE_CREATE_COUNT = 1;
const DEFAULT_MIN_ACCEPT_COUNT = 1;
const DEFAULT_MIN_REQUEUE_COUNT = 1;
const DEFAULT_MIN_COMPLETE_COUNT = 1;
const DEFAULT_MIN_CANCEL_COUNT = 1;
const DEFAULT_MIN_AVAILABILITY_TRUE_COUNT = 1;
const DEFAULT_MIN_AVAILABILITY_FALSE_COUNT = 1;
const DEFAULT_MAX_SHARED_ROUTE_BUSY_EXHAUSTED = 0;
const DEFAULT_ALLOW_FINAL_ACTIVE_RIDES = true;

const SHARED_ROUTE_BUSY_RETRY_DELAYS_MS = [
  [400, 800],
  [900, 1500],
  [1800, 3000],
  [3500, 5000],
];

const CAMPUS_POINTS = {
  complex: {
    name: "Complex",
    lat: 11.811501437064111,
    lng: 13.204300494794253,
  },
  senate: {
    name: "Senate building",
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

function positiveNumber(value, fallback, minimum = 0) {
  if (value == null || `${value}`.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback;
}

function percent(value, fallback) {
  return Math.min(100, Math.max(0, positiveInteger(value, fallback, 0)));
}

function booleanEnv(value, fallback = false) {
  if (value == null || `${value}`.trim() === "") return fallback;
  return ["1", "true", "yes", "y"].includes(`${value}`.trim().toLowerCase());
}

function normalizeBaseUrl(value) {
  return (value || DEFAULT_API_BASE_URL).toString().trim().replace(/\/+$/, "");
}

function jitterMs(baseMs, ratio = 0.25) {
  const base = Math.max(1, Math.trunc(baseMs));
  const span = Math.max(1, Math.trunc(base * ratio));
  return Math.max(1, base + Math.trunc(Math.random() * (span * 2 + 1)) - span);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sleepWithStop(ms, stop) {
  const endAt = Date.now() + Math.max(0, ms);
  while (!stop.requested && Date.now() < endAt) {
    await sleep(Math.min(500, endAt - Date.now()));
  }
}

function chance(percentValue) {
  return Math.random() * 100 < percentValue;
}

function choose(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return items[Math.floor(Math.random() * items.length)];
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
      id: process.env.PICKUP_ID?.trim() || `soak_${runId}_pickup_complex`,
      name: process.env.PICKUP_NAME?.trim() || `Soak ${runId} Complex`,
      lat: Number(process.env.PICKUP_LAT ?? CAMPUS_POINTS.complex.lat),
      lng: Number(process.env.PICKUP_LNG ?? CAMPUS_POINTS.complex.lng),
    },
    destination: {
      id: process.env.DESTINATION_ID?.trim() || `soak_${runId}_destination_senate`,
      name: process.env.DESTINATION_NAME?.trim() || `Soak ${runId} Senate`,
      lat: Number(process.env.DESTINATION_LAT ?? CAMPUS_POINTS.senate.lat),
      lng: Number(process.env.DESTINATION_LNG ?? CAMPUS_POINTS.senate.lng),
    },
  };
}

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  const apiBaseUrl = normalizeBaseUrl(process.env.API_BASE_URL);
  const allowShortSoak = booleanEnv(process.env.ALLOW_SHORT_SOAK, false);
  const allowNonStaging = booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false);
  const durationMinutes = positiveNumber(
    process.env.SOAK_DURATION_MINUTES,
    DEFAULT_DURATION_MINUTES,
    allowShortSoak ? 0.05 : DEFAULT_MIN_DURATION_MINUTES
  );
  const maxDurationMinutes = positiveNumber(
    process.env.SOAK_MAX_DURATION_MINUTES,
    DEFAULT_MAX_DURATION_MINUTES,
    1
  );

  return {
    apiBaseUrl,
    runId,
    durationMinutes: Math.min(durationMinutes, maxDurationMinutes),
    allowShortSoak,
    allowNonStaging,
    requireConfirm: process.env.SOAK_CONFIRM?.trim() || "",
    studentCount: positiveInteger(process.env.SOAK_STUDENT_COUNT, DEFAULT_STUDENT_COUNT),
    driverCount: positiveInteger(process.env.SOAK_DRIVER_COUNT, DEFAULT_DRIVER_COUNT),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    healthIntervalMs: positiveInteger(
      process.env.HEALTH_INTERVAL_MS,
      DEFAULT_HEALTH_INTERVAL_MS,
      1_000
    ),
    invariantIntervalMs: positiveInteger(
      process.env.INVARIANT_INTERVAL_MS,
      DEFAULT_INVARIANT_INTERVAL_MS,
      1_000
    ),
    statusPollIntervalMs: positiveInteger(
      process.env.STATUS_POLL_INTERVAL_MS,
      DEFAULT_STATUS_POLL_INTERVAL_MS,
      1_000
    ),
    studentActionIntervalMs: positiveInteger(
      process.env.STUDENT_ACTION_INTERVAL_MS,
      DEFAULT_STUDENT_ACTION_INTERVAL_MS,
      1_000
    ),
    driverLocationIntervalMs: positiveInteger(
      process.env.DRIVER_LOCATION_INTERVAL_MS,
      DEFAULT_DRIVER_LOCATION_INTERVAL_MS,
      1_000
    ),
    driverOfferIntervalMs: positiveInteger(
      process.env.DRIVER_OFFER_INTERVAL_MS,
      DEFAULT_DRIVER_OFFER_INTERVAL_MS,
      1_000
    ),
    driverChurnIntervalMs: positiveInteger(
      process.env.DRIVER_CHURN_INTERVAL_MS,
      DEFAULT_DRIVER_CHURN_INTERVAL_MS,
      1_000
    ),
    finalDrainTimeoutMs: positiveInteger(
      process.env.FINAL_DRAIN_TIMEOUT_MS,
      DEFAULT_FINAL_DRAIN_TIMEOUT_MS,
      1_000
    ),
    finalDrainIntervalMs: positiveInteger(
      process.env.FINAL_DRAIN_INTERVAL_MS,
      DEFAULT_FINAL_DRAIN_INTERVAL_MS,
      1_000
    ),
    maxReadyOutboxAgeMs: positiveInteger(
      process.env.MAX_READY_OUTBOX_AGE_MS,
      DEFAULT_MAX_READY_OUTBOX_AGE_MS,
      1_000
    ),
    stuckWaitingMs: positiveInteger(
      process.env.STUCK_WAITING_MS,
      DEFAULT_STUCK_WAITING_MS,
      30_000
    ),
    maxOutboxAttemptCount: positiveInteger(
      process.env.MAX_OUTBOX_ATTEMPT_COUNT,
      DEFAULT_MAX_OUTBOX_ATTEMPT_COUNT,
      1
    ),
    maxOperationP95Ms: positiveInteger(
      process.env.MAX_OPERATION_P95_MS,
      DEFAULT_MAX_OPERATION_P95_MS,
      100
    ),
    latencyGrowthFactor: positiveNumber(
      process.env.LATENCY_GROWTH_FACTOR,
      DEFAULT_LATENCY_GROWTH_FACTOR,
      1
    ),
    seatCapacity: positiveInteger(process.env.SEAT_CAPACITY, DEFAULT_SEAT_CAPACITY),
    sharedRequestPercent: percent(
      process.env.SHARED_REQUEST_PERCENT,
      DEFAULT_SHARED_REQUEST_PERCENT
    ),
    cancelWaitingPercent: percent(
      process.env.CANCEL_WAITING_PERCENT,
      DEFAULT_CANCEL_WAITING_PERCENT
    ),
    cancelSharedMatchPercent: percent(
      process.env.CANCEL_SHARED_MATCH_PERCENT,
      DEFAULT_CANCEL_SHARED_MATCH_PERCENT
    ),
    requeueAcceptedPercent: percent(
      process.env.REQUEUE_ACCEPTED_PERCENT,
      DEFAULT_REQUEUE_ACCEPTED_PERCENT
    ),
    progressAcceptedPercent: percent(
      process.env.PROGRESS_ACCEPTED_PERCENT,
      DEFAULT_PROGRESS_ACCEPTED_PERCENT
    ),
    completeAcceptedPercent: percent(
      process.env.COMPLETE_ACCEPTED_PERCENT,
      DEFAULT_COMPLETE_ACCEPTED_PERCENT
    ),
    availablePercent: percent(process.env.DRIVER_AVAILABLE_PERCENT, DEFAULT_AVAILABLE_PERCENT),
    availableRidesLimit: positiveInteger(
      process.env.AVAILABLE_RIDES_LIMIT,
      DEFAULT_AVAILABLE_RIDES_LIMIT
    ),
    minCreateCount: positiveInteger(process.env.MIN_CREATE_COUNT, DEFAULT_MIN_CREATE_COUNT, 0),
    minSharedCreateCount: positiveInteger(
      process.env.MIN_SHARED_CREATE_COUNT,
      DEFAULT_MIN_SHARED_CREATE_COUNT,
      0
    ),
    minPrivateCreateCount: positiveInteger(
      process.env.MIN_PRIVATE_CREATE_COUNT,
      DEFAULT_MIN_PRIVATE_CREATE_COUNT,
      0
    ),
    minAcceptCount: positiveInteger(process.env.MIN_ACCEPT_COUNT, DEFAULT_MIN_ACCEPT_COUNT, 0),
    minRequeueCount: positiveInteger(
      process.env.MIN_REQUEUE_COUNT,
      DEFAULT_MIN_REQUEUE_COUNT,
      0
    ),
    minCompleteCount: positiveInteger(
      process.env.MIN_COMPLETE_COUNT,
      DEFAULT_MIN_COMPLETE_COUNT,
      0
    ),
    minCancelCount: positiveInteger(process.env.MIN_CANCEL_COUNT, DEFAULT_MIN_CANCEL_COUNT, 0),
    minAvailabilityTrueCount: positiveInteger(
      process.env.MIN_AVAILABILITY_TRUE_COUNT,
      DEFAULT_MIN_AVAILABILITY_TRUE_COUNT,
      0
    ),
    minAvailabilityFalseCount: positiveInteger(
      process.env.MIN_AVAILABILITY_FALSE_COUNT,
      DEFAULT_MIN_AVAILABILITY_FALSE_COUNT,
      0
    ),
    maxSharedRouteBusyExhausted: positiveInteger(
      process.env.MAX_SHARED_ROUTE_BUSY_EXHAUSTED,
      DEFAULT_MAX_SHARED_ROUTE_BUSY_EXHAUSTED,
      0
    ),
    allowFinalActiveRides: booleanEnv(
      process.env.ALLOW_FINAL_ACTIVE_RIDES,
      DEFAULT_ALLOW_FINAL_ACTIVE_RIDES
    ),
    studentTokenFile: process.env.STUDENT_ID_TOKENS_FILE?.trim() || null,
    driverTokenFile: process.env.DRIVER_ID_TOKENS_FILE?.trim() || null,
    firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
    cleanupBefore: booleanEnv(process.env.CLEANUP_BEFORE, true),
    cleanupOnSuccess: booleanEnv(process.env.CLEANUP_ON_SUCCESS, false),
    skipDbInvariants: booleanEnv(process.env.SOAK_SKIP_DB_INVARIANTS, false),
    failOnLatencyRegression: booleanEnv(process.env.FAIL_ON_LATENCY_REGRESSION, true),
    route: buildRoute(runId),
  };
}

function assertSafeConfig(config) {
  if (!config.allowShortSoak && config.durationMinutes < DEFAULT_MIN_DURATION_MINUTES) {
    throw new Error(
      `SOAK_DURATION_MINUTES must be at least ${DEFAULT_MIN_DURATION_MINUTES}; set ALLOW_SHORT_SOAK=true for local smoke tests.`
    );
  }

  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }

  if (config.allowNonStaging && config.requireConfirm !== "RUN_RIDE_LIFECYCLE_SOAK") {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_RIDE_LIFECYCLE_SOAK."
    );
  }

  if (!config.skipDbInvariants && !postgresUrl()) {
    throw new Error(
      "DB invariants require SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL. Set SOAK_SKIP_DB_INVARIANTS=true only for API-only smoke runs."
    );
  }

  if (config.studentCount < 2 || config.driverCount < 2) {
    throw new Error("Use at least 2 students and 2 drivers so races and churn are meaningful.");
  }
}

function base64UrlDecodeJson(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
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
  const prefix = process.env[prefixEnv]?.trim() || `soak_${runId}_${role}`;
  const tokens = [];

  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Soak ${label} ${padded}` });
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

class Metrics {
  constructor(config) {
    this.config = config;
    this.operations = new Map();
    this.minuteWindows = new Map();
    this.statusCodes = new Map();
    this.counters = new Map();
    this.failures = [];
    this.healthSamples = [];
    this.invariantSamples = [];
    this.startedAt = Date.now();
  }

  increment(name, delta = 1) {
    this.counters.set(name, (this.counters.get(name) || 0) + delta);
  }

  count(name) {
    return this.counters.get(name) || 0;
  }

  recordFailure(message, details = null) {
    const failure = {
      at: Date.now(),
      elapsedMs: Date.now() - this.startedAt,
      message,
      details,
    };
    this.failures.push(failure);
    console.error(JSON.stringify({ event: "soak_failure", ...failure }));
  }

  recordOperation(name, result) {
    const elapsedMs = Number(result?.elapsedMs);
    const statusCode = result?.statusCode ?? "error";
    if (!this.operations.has(name)) {
      this.operations.set(name, []);
    }
    if (Number.isFinite(elapsedMs)) {
      this.operations.get(name).push(elapsedMs);
    }

    const statusKey = `${name}:${statusCode}`;
    this.statusCodes.set(statusKey, (this.statusCodes.get(statusKey) || 0) + 1);
    if (!result?.ok) {
      this.increment(`${name}.failed`);
    }

    const minute = Math.floor((Date.now() - this.startedAt) / 60_000);
    const windowKey = `${name}:${minute}`;
    if (!this.minuteWindows.has(windowKey)) {
      this.minuteWindows.set(windowKey, []);
    }
    if (Number.isFinite(elapsedMs)) {
      this.minuteWindows.get(windowKey).push(elapsedMs);
    }
  }

  recordHealth(sample) {
    this.healthSamples.push({
      at: Date.now(),
      elapsedMs: Date.now() - this.startedAt,
      outbox: sample?.outbox ?? null,
      workers: sample?.workers
        ? {
            activeCount: sample.workers.activeCount,
            staleCount: sample.workers.staleCount,
            mostRecentHeartbeatAt: sample.workers.mostRecentHeartbeatAt,
          }
        : null,
      checks: sample?.checks ?? null,
    });
  }

  recordInvariants(sample) {
    this.invariantSamples.push({
      at: Date.now(),
      elapsedMs: Date.now() - this.startedAt,
      ...sample,
    });
  }

  percentile(values, target) {
    const safeValues = (values ?? []).filter(Number.isFinite).sort((a, b) => a - b);
    if (safeValues.length === 0) return null;
    const index = Math.min(
      safeValues.length - 1,
      Math.max(0, Math.ceil((target / 100) * safeValues.length) - 1)
    );
    return safeValues[index];
  }

  operationSummary() {
    const summary = {};
    for (const [name, values] of this.operations.entries()) {
      summary[name] = {
        count: values.length,
        p50Ms: this.percentile(values, 50),
        p95Ms: this.percentile(values, 95),
        p99Ms: this.percentile(values, 99),
        maxMs: values.length > 0 ? Math.max(...values) : null,
      };
    }
    return summary;
  }

  statusSummary() {
    return Object.fromEntries([...this.statusCodes.entries()].sort());
  }

  counterSummary() {
    return Object.fromEntries([...this.counters.entries()].sort());
  }

  latencyRegressionFailures() {
    if (!this.config.failOnLatencyRegression) return [];
    const failures = [];
    const names = new Set(
      [...this.minuteWindows.keys()].map((key) => key.split(":")[0])
    );

    for (const name of names) {
      const windows = [...this.minuteWindows.entries()]
        .filter(([key]) => key.startsWith(`${name}:`))
        .map(([key, values]) => ({
          minute: Number(key.split(":")[1]),
          p95: this.percentile(values, 95),
          count: values.length,
        }))
        .filter((item) => item.count >= 3 && item.p95 != null)
        .sort((a, b) => a.minute - b.minute);

      if (windows.length < 4) continue;
      const baseline = windows.slice(0, Math.min(3, windows.length));
      const baselineP95 = Math.max(...baseline.map((item) => item.p95));
      const recent = windows.slice(-3);
      const threshold = Math.max(
        this.config.maxOperationP95Ms,
        Math.ceil(baselineP95 * this.config.latencyGrowthFactor)
      );
      if (recent.every((item) => item.p95 > threshold)) {
        failures.push({
          operation: name,
          baselineP95,
          recent,
          threshold,
        });
      }
    }

    return failures;
  }

  absoluteLatencyFailures() {
    const failures = [];
    const summary = this.operationSummary();
    for (const [operation, item] of Object.entries(summary)) {
      if (item.p95Ms != null && item.p95Ms > this.config.maxOperationP95Ms) {
        failures.push({
          operation,
          p95Ms: item.p95Ms,
          limitMs: this.config.maxOperationP95Ms,
        });
      }
    }
    return failures;
  }

  coverageFailures() {
    const checks = [
      ["created rides", "student.created.total", this.config.minCreateCount],
      ["shared ride creations", "student.created.shared", this.config.minSharedCreateCount],
      ["private ride creations", "student.created.private", this.config.minPrivateCreateCount],
      ["driver accepts", "driver.accepted", this.config.minAcceptCount],
      ["driver requeues", "driver.requeued", this.config.minRequeueCount],
      ["driver completions", "driver.completed", this.config.minCompleteCount],
      ["student cancellations", "student.cancelled", this.config.minCancelCount],
      ["available=true driver posts", "driver.available_true", this.config.minAvailabilityTrueCount],
      ["available=false driver posts", "driver.available_false", this.config.minAvailabilityFalseCount],
    ];
    return checks
      .filter(([, key, minimum]) => minimum > 0 && this.count(key) < minimum)
      .map(([label, key, minimum]) => ({
        label,
        key,
        observed: this.count(key),
        minimum,
      }));
  }

  retryFailures() {
    const exhausted = this.count("create_ride.shared_route_busy_exhausted");
    if (exhausted <= this.config.maxSharedRouteBusyExhausted) return [];
    return [
      {
        label: "exhausted SHARED_ROUTE_BUSY retries",
        key: "create_ride.shared_route_busy_exhausted",
        observed: exhausted,
        maximum: this.config.maxSharedRouteBusyExhausted,
      },
    ];
  }

  printProgress(state) {
    const latestHealth = this.healthSamples[this.healthSamples.length - 1] ?? null;
    const latestInvariants =
      this.invariantSamples[this.invariantSamples.length - 1] ?? null;
    const summary = {
      event: "soak_progress",
      elapsedMinutes: Number(((Date.now() - this.startedAt) / 60_000).toFixed(2)),
      activeStudents: state.students.filter((item) => item.rideId).length,
      activeDrivers: state.drivers.filter((item) => item.rideId).length,
      counters: this.counterSummary(),
      outbox: latestHealth?.outbox ?? null,
      invariants: latestInvariants ?? null,
      failures: this.failures.length,
    };
    console.log(JSON.stringify(summary));
  }

  finalSummary(state) {
    const coverageFailures = this.coverageFailures();
    const retryFailures = this.retryFailures();
    const absoluteLatencyFailures = this.absoluteLatencyFailures();
    const latencyRegressionFailures = this.latencyRegressionFailures();
    const gateFailures = {
      coverage: coverageFailures,
      retries: retryFailures,
      absoluteLatency: absoluteLatencyFailures,
      latencyRegression: latencyRegressionFailures,
    };
    const ok =
      this.failures.length === 0 &&
      coverageFailures.length === 0 &&
      retryFailures.length === 0 &&
      absoluteLatencyFailures.length === 0 &&
      latencyRegressionFailures.length === 0;

    return {
      ok,
      runId: this.config.runId,
      apiBaseUrl: this.config.apiBaseUrl,
      durationMinutes: this.config.durationMinutes,
      elapsedMs: Date.now() - this.startedAt,
      route: {
        pickupId: this.config.route.pickup.id,
        destinationId: this.config.route.destination.id,
      },
      activeStudents: state.students.filter((item) => item.rideId).length,
      activeDrivers: state.drivers.filter((item) => item.rideId).length,
      counters: this.counterSummary(),
      statusCodes: this.statusSummary(),
      operations: this.operationSummary(),
      healthSamples: this.healthSamples.length,
      invariantSamples: this.invariantSamples.length,
      gateFailures,
      failures: this.failures,
    };
  }
}

function recordUnexpectedHttpFailure(metrics, operation, response, allowedStatuses = []) {
  if (response?.ok) return false;
  if (allowedStatuses.includes(response?.statusCode)) return false;
  metrics.recordFailure(`${operation} failed unexpectedly`, {
    statusCode: response?.statusCode ?? null,
    body: response?.body ?? null,
    elapsedMs: response?.elapsedMs ?? null,
  });
  return true;
}

function assertHybridHealthSnapshot(snapshot) {
  const flags = snapshot?.flags ?? {};
  const failures = [];
  if (flags.outboxWriteEnabled !== true) failures.push("HYBRID_OUTBOX_WRITE_ENABLED is not true");
  if (flags.workerProcessingEnabled !== true) failures.push("HYBRID_WORKER_PROCESSING_ENABLED is not true");
  if (flags.workerRideRequestsEnabled !== true) failures.push("HYBRID_WORKER_RIDE_REQUESTS_ENABLED is not true");
  if (flags.workerRideStateEffectsEnabled !== true) failures.push("HYBRID_WORKER_RIDE_STATE_EFFECTS_ENABLED is not true");
  if (flags.driverOffersSnapshotSource !== "hybrid") {
    failures.push("HYBRID_DRIVER_OFFERS_SNAPSHOT_SOURCE is not hybrid");
  }
  if (snapshot?.workers?.activeCount == null || snapshot.workers.activeCount < 1) {
    failures.push("no active worker reported by /health/deep");
  }
  if (snapshot?.workers?.staleCount > 0) {
    failures.push("stale workers reported by /health/deep");
  }
  if (failures.length > 0) {
    throw new Error(`Hybrid soak preflight failed: ${failures.join("; ")}`);
  }
}

async function runPreflight({ config, metrics }) {
  const response = await fetchJson({
    config,
    path: "/health/deep",
  });
  metrics.recordOperation("health_deep", response);
  if (!response.ok) {
    throw new Error(`Preflight /health/deep failed: ${JSON.stringify(response)}`);
  }
  metrics.recordHealth(response.body);
  assertHybridHealthSnapshot(response.body);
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

async function createRideWithBoundedRetry({ config, metrics, student, payload }) {
  const startedAt = Date.now();
  let attempt = 0;
  let sharedRouteBusyCount = 0;

  while (true) {
    const response = await fetchJson({
      config,
      method: "POST",
      path: "/ride-requests",
      token: student.idToken,
      body: payload,
    });
    metrics.recordOperation("create_ride", response);

    if (!isSharedRouteBusy(response)) {
      if (sharedRouteBusyCount > 0) {
        metrics.increment("shared_route_busy_retry.count", sharedRouteBusyCount);
      }
      return {
        ...response,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        totalElapsedMs: Date.now() - startedAt,
      };
    }

    sharedRouteBusyCount += 1;
    if (attempt >= SHARED_ROUTE_BUSY_RETRY_DELAYS_MS.length) {
      metrics.increment("create_ride.retry_stopped.max_attempts");
      metrics.increment("create_ride.shared_route_busy_exhausted");
      return {
        ...response,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        retryStopped: "max_attempts",
        totalElapsedMs: Date.now() - startedAt,
      };
    }

    const delay = retryDelayMs(attempt);
    if (Date.now() - startedAt + delay > 12_000) {
      metrics.increment("create_ride.retry_stopped.max_elapsed");
      metrics.increment("create_ride.shared_route_busy_exhausted");
      return {
        ...response,
        attempts: attempt + 1,
        sharedRouteBusyCount,
        retryStopped: "max_elapsed",
        totalElapsedMs: Date.now() - startedAt,
      };
    }

    attempt += 1;
    await sleep(delay);
  }
}

function buildRidePayload({ config, student, sequence }) {
  const rideType = chance(config.sharedRequestPercent) ? "shared" : "private";
  const padded = String(sequence).padStart(6, "0");
  return {
    id: `soak_${config.runId}_ride_${padded}_${student.index}`,
    pickupId: config.route.pickup.id,
    pickupLat: config.route.pickup.lat,
    pickupLng: config.route.pickup.lng,
    pickupName: config.route.pickup.name,
    destinationId: config.route.destination.id,
    destLat: config.route.destination.lat,
    destLng: config.route.destination.lng,
    destinationName: config.route.destination.name,
    studentName: `Soak Student ${student.index}`,
    studentPhone: `+234805${String(student.index).padStart(7, "0")}`,
    rideType,
    seatCount: 1,
  };
}

function updateStudentFromRideResponse(student, responseBody, rideType) {
  const ride = responseBody?.ride ?? responseBody;
  const rideId = ride?.rideId || ride?.id;
  if (!rideId) return false;
  student.rideId = rideId;
  student.rideType = ride?.rideType || rideType || "private";
  student.status = ride?.status || responseBody?.status || "waiting";
  student.lastRideUpdateAt = Date.now();
  return true;
}

function terminalStatus(status) {
  return status === "completed" || status === "cancelled";
}

async function pollStudentRideStatus({ config, metrics, student }) {
  if (!student.rideId) return;
  const response = await fetchJson({
    config,
    path: `/ride-status/${encodeURIComponent(student.rideId)}`,
    token: student.idToken,
  });
  metrics.recordOperation("student_ride_status", response);

  if (response.ok) {
    const ride = response.body ?? {};
    student.status = ride.status ?? student.status;
    student.rideType = ride.rideType ?? student.rideType;
    student.lastRideUpdateAt = Date.now();
    if (terminalStatus(student.status)) {
      student.rideId = null;
      student.status = null;
      student.rideType = null;
      metrics.increment("student.terminal_observed");
    }
  } else if (response.statusCode === 404) {
    student.rideId = null;
    student.status = null;
    student.rideType = null;
    metrics.increment("student.ride_missing_cleared");
  } else {
    recordUnexpectedHttpFailure(metrics, "student_ride_status", response);
  }
}

async function cancelStudentRide({ config, metrics, student }) {
  if (!student.rideId) return;
  let response;
  if (student.rideType === "shared" && student.status === "waiting_for_match") {
    response = await fetchJson({
      config,
      method: "POST",
      path: `/rides/${encodeURIComponent(student.rideId)}/cancel-shared-seat`,
      token: student.idToken,
    });
    metrics.recordOperation("cancel_shared_seat", response);
  } else if (student.rideType !== "shared" && ["waiting", "accepted"].includes(student.status)) {
    response = await fetchJson({
      config,
      method: "POST",
      path: "/ride-status-update",
      token: student.idToken,
      body: {
        rideId: student.rideId,
        status: "cancelled",
      },
    });
    metrics.recordOperation("cancel_private_ride", response);
  } else {
    return;
  }

  if (response.ok) {
    metrics.increment("student.cancelled");
    student.rideId = null;
    student.status = null;
    student.rideType = null;
  } else if (response.statusCode === 409 || response.statusCode === 403) {
    metrics.increment("student.cancel_conflict");
    await pollStudentRideStatus({ config, metrics, student });
  } else {
    recordUnexpectedHttpFailure(metrics, "cancel_student_ride", response);
  }
}

async function studentAction({ config, metrics, state, student }) {
  if (student.rideId) {
    if (
      student.rideType === "shared" &&
      student.status === "waiting_for_match" &&
      chance(config.cancelSharedMatchPercent)
    ) {
      await cancelStudentRide({ config, metrics, student });
      return;
    }

    if (
      student.rideType !== "shared" &&
      ["waiting", "accepted"].includes(student.status) &&
      chance(config.cancelWaitingPercent)
    ) {
      await cancelStudentRide({ config, metrics, student });
      return;
    }

    await pollStudentRideStatus({ config, metrics, student });
    return;
  }

  const sequence = state.nextRideSequence;
  state.nextRideSequence += 1;
  const payload = buildRidePayload({ config, student, sequence });
  const response = await createRideWithBoundedRetry({
    config,
    metrics,
    student,
    payload,
  });

  if (response.ok) {
    metrics.increment("student.created.total");
    metrics.increment(`student.created.${payload.rideType}`);
    updateStudentFromRideResponse(student, response.body, payload.rideType);
    return;
  }

  if (response.statusCode === 409 && response.body?.code === "ACTIVE_RIDE_EXISTS") {
    metrics.increment("student.active_ride_recovered");
    updateStudentFromRideResponse(student, response.body?.ride, payload.rideType);
    return;
  }

  metrics.increment("student.create_failed");
  recordUnexpectedHttpFailure(metrics, "create_ride", response, [503]);
}

function driverCoordinates(config, driver) {
  const angle = ((driver.index * 37) % 360) * (Math.PI / 180);
  const drift = Math.sin(Date.now() / 30_000 + driver.index) * 0.0005;
  const radius = 0.002 + ((driver.index % 5) * 0.0004);
  return {
    lat: config.route.pickup.lat + Math.cos(angle) * radius + drift,
    lng: config.route.pickup.lng + Math.sin(angle) * radius - drift,
  };
}

async function postDriverLocation({ config, metrics, driver }) {
  const coords = driverCoordinates(config, driver);
  if (!driver.rideId) {
    driver.available = chance(config.availablePercent);
  } else {
    driver.available = true;
  }

  const sampledAtMs = Date.now();
  const response = await fetchJson({
    config,
    method: "POST",
    path: "/driver-location",
    token: driver.idToken,
    body: {
      driverId: driver.uid,
      lat: coords.lat,
      lng: coords.lng,
      sampledAtMs,
      heartbeatAtMs: sampledAtMs,
      accuracyMeters: 8,
      available: driver.available,
      isKeepalive: !driver.available,
    },
  });
  metrics.recordOperation("driver_location", response);
  if (response.ok) {
    metrics.increment(driver.available ? "driver.available_true" : "driver.available_false");
  } else {
    recordUnexpectedHttpFailure(metrics, "driver_location", response);
  }
}

async function recoverDriverRide({ config, metrics, driver }) {
  const response = await fetchJson({
    config,
    path: "/rides/current-driver",
    token: driver.idToken,
  });
  metrics.recordOperation("driver_current_ride", response);
  if (!response.ok) {
    recordUnexpectedHttpFailure(metrics, "driver_current_ride", response);
    return;
  }

  const ride = response.body?.ride ?? null;
  if (!ride || terminalStatus(ride.status)) {
    driver.rideId = null;
    driver.status = null;
    return;
  }
  driver.rideId = ride.id || ride.rideId;
  driver.status = ride.status;
}

async function acceptAvailableRide({ config, metrics, driver }) {
  if (driver.rideId || !driver.available) return;
  const response = await fetchJson({
    config,
    path: `/available-rides?limit=${encodeURIComponent(config.availableRidesLimit)}`,
    token: driver.idToken,
  });
  metrics.recordOperation("available_rides", response);
  if (!response.ok) {
    recordUnexpectedHttpFailure(metrics, "available_rides", response);
    return;
  }

  const offers = Array.isArray(response.body) ? response.body : [];
  const offer = choose(offers);
  if (!offer?.id) return;

  const coords = driverCoordinates(config, driver);
  const acceptResponse = await fetchJson({
    config,
    method: "POST",
    path: "/accept-ride",
    token: driver.idToken,
    body: {
      rideId: offer.id,
      driverId: driver.uid,
      driverName: `Soak Driver ${driver.index}`,
      driverPhone: `+234806${String(driver.index).padStart(7, "0")}`,
      vehicleInfo: `Soak Vehicle ${driver.index}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
  });
  metrics.recordOperation("accept_ride", acceptResponse);

  if (acceptResponse.ok) {
    driver.rideId = acceptResponse.body?.rideId || offer.id;
    driver.status = "accepted";
    metrics.increment("driver.accepted");
    return;
  }

  if (acceptResponse.statusCode === 409) {
    metrics.increment("driver.accept_race_lost");
  } else {
    recordUnexpectedHttpFailure(metrics, "accept_ride", acceptResponse);
  }
}

async function updateDriverRideStatus({ config, metrics, driver, status }) {
  if (!driver.rideId) return null;
  const response = await fetchJson({
    config,
    method: "POST",
    path: "/ride-status-update",
    token: driver.idToken,
    body: {
      rideId: driver.rideId,
      driverId: driver.uid,
      status,
    },
  });
  metrics.recordOperation(`driver_status_${status}`, response);
  return response;
}

async function driverChurn({ config, metrics, driver }) {
  if (!driver.rideId) {
    await recoverDriverRide({ config, metrics, driver });
    return;
  }

  if (driver.status === "accepted") {
    if (chance(config.requeueAcceptedPercent)) {
      const response = await updateDriverRideStatus({
        config,
        metrics,
        driver,
        status: "waiting",
      });
      if (response?.ok) {
        metrics.increment("driver.requeued");
        driver.rideId = null;
        driver.status = null;
      } else if (response?.statusCode === 409 || response?.statusCode === 403) {
        await recoverDriverRide({ config, metrics, driver });
      } else {
        recordUnexpectedHttpFailure(metrics, "driver_status_waiting", response);
      }
      return;
    }

    if (chance(config.progressAcceptedPercent)) {
      const response = await updateDriverRideStatus({
        config,
        metrics,
        driver,
        status: "picked_up",
      });
      if (response?.ok) {
        metrics.increment("driver.picked_up");
        driver.status = "picked_up";
      } else if (response?.statusCode === 409 || response?.statusCode === 403) {
        await recoverDriverRide({ config, metrics, driver });
      } else {
        recordUnexpectedHttpFailure(metrics, "driver_status_picked_up", response);
      }
      return;
    }

    if (chance(config.completeAcceptedPercent)) {
      const response = await updateDriverRideStatus({
        config,
        metrics,
        driver,
        status: "completed",
      });
      if (response?.ok) {
        metrics.increment("driver.completed");
        driver.rideId = null;
        driver.status = null;
      } else if (response?.statusCode === 409 || response?.statusCode === 403) {
        await recoverDriverRide({ config, metrics, driver });
      } else {
        recordUnexpectedHttpFailure(metrics, "driver_status_completed", response);
      }
      return;
    }
  }

  if (driver.status === "picked_up") {
    const nextStatus = chance(40) ? "in_progress" : "completed";
    const response = await updateDriverRideStatus({
      config,
      metrics,
      driver,
      status: nextStatus,
    });
    if (response?.ok) {
      if (nextStatus === "in_progress") {
        driver.status = "in_progress";
        metrics.increment("driver.in_progress");
      } else {
        driver.rideId = null;
        driver.status = null;
        metrics.increment("driver.completed");
      }
    } else if (response?.statusCode === 409 || response?.statusCode === 403) {
      await recoverDriverRide({ config, metrics, driver });
    } else {
      recordUnexpectedHttpFailure(metrics, `driver_status_${nextStatus}`, response);
    }
    return;
  }

  if (driver.status === "in_progress") {
    const response = await updateDriverRideStatus({
      config,
      metrics,
      driver,
      status: "completed",
    });
    if (response?.ok) {
      driver.rideId = null;
      driver.status = null;
      metrics.increment("driver.completed");
    } else if (response?.statusCode === 409 || response?.statusCode === 403) {
      await recoverDriverRide({ config, metrics, driver });
    } else {
      recordUnexpectedHttpFailure(metrics, "driver_status_completed", response);
    }
  }
}

async function openDb() {
  const url = postgresUrl();
  if (!url) return null;
  const { Client } = require("pg");
  const db = new Client({ connectionString: url });
  await db.connect();
  return db;
}

async function cleanupRunData(db, config, state = null) {
  if (!db) return;
  const ridePrefix = `soak_${config.runId}_ride_%`;
  const studentPrefix = `soak_${config.runId}_student_%`;
  const driverPrefix = `soak_${config.runId}_driver_%`;
  const studentIds = (state?.students ?? []).map((item) => item.uid).filter(Boolean);
  const driverIds = (state?.drivers ?? []).map((item) => item.uid).filter(Boolean);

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
       )
           or aggregate_id like $4
           or aggregate_id = any($5::text[])
           or aggregate_id in (
             select offers.id::text
               from internal.driver_offers offers
               join public.rides rides on rides.id = offers.ride_id
              where rides.id like $1
                 or rides.pickup_id = $2
                 or rides.destination_id = $3
           )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id, driverPrefix, driverIds]
    );
    await db.query(
      `
      delete from internal.driver_offers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
       )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id]
    );
    await db.query(
      `
      delete from internal.ride_search_state
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
       )
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id]
    );
    await db.query(
      `
      delete from public.ride_passengers
       where ride_id in (
         select id from public.rides
          where id like $1
             or pickup_id = $2
             or destination_id = $3
       )
          or student_id like $4
          or student_id = any($5::text[])
      `,
      [ridePrefix, config.route.pickup.id, config.route.destination.id, studentPrefix, studentIds]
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

async function queryInvariants(db, config, state = null) {
  const nowMs = Date.now();
  const ridePrefix = `soak_${config.runId}_ride_%`;
  const studentPrefix = `soak_${config.runId}_student_%`;
  const driverPrefix = `soak_${config.runId}_driver_%`;
  const studentIds = (state?.students ?? []).map((item) => item.uid).filter(Boolean);
  const driverIds = (state?.drivers ?? []).map((item) => item.uid).filter(Boolean);
  const scopeParams = [ridePrefix, config.route.pickup.id, config.route.destination.id];

  const scopedRideWhere = `
    (
      r.id like $1
      or r.pickup_id = $2
      or r.destination_id = $3
    )
  `;

  const orphanPassengerRows = await db.query(
    `
      select count(*)::integer as count
        from public.ride_passengers p
        left join public.rides r on r.id = p.ride_id
       where r.id is null
         and (
           p.ride_id like $1
           or p.student_id like $2
           or p.student_id = any($3::text[])
         )
      `,
    [ridePrefix, studentPrefix, studentIds]
  );
  const orphanActivePassengers = await db.query(
    `
      select count(*)::integer as count
        from public.ride_passengers p
        left join public.rides r on r.id = p.ride_id
       where p.status = 'active'
         and (
           p.ride_id like $1
           or p.student_id like $4
           or p.student_id = any($5::text[])
           or r.pickup_id = $2
           or r.destination_id = $3
         )
         and (r.id is null or r.status in ('completed', 'cancelled'))
      `,
    [...scopeParams, studentPrefix, studentIds]
  );
  const sharedTotalsMismatch = await db.query(
    `
      select count(*)::integer as count
       from public.rides r
      where ${scopedRideWhere}
        and r.ride_type = 'shared'
        and r.status not in ('completed', 'cancelled')
        and (
          r.seat_count <> coalesce((
            select sum(p.seat_count)
               from public.ride_passengers p
              where p.ride_id = r.id
                and p.status = 'active'
           ), 0)
           or r.passenger_count <> coalesce((
             select count(*)
               from public.ride_passengers p
              where p.ride_id = r.id
                and p.status = 'active'
           ), 0)
         )
      `,
    scopeParams
  );
  const stuckWaitingRides = await db.query(
    `
      select count(*)::integer as count
        from public.rides r
        left join internal.ride_search_state s on s.ride_id = r.id
       where ${scopedRideWhere}
         and r.status = 'waiting'
         and r.updated_at < $4
         and (
           s.status is null
           or (
             s.status = 'searching'
             and coalesce(s.updated_at, r.updated_at) < $4
           )
         )
      `,
    [...scopeParams, nowMs - config.stuckWaitingMs]
  );
  const inconsistentWaitingSearchStates = await db.query(
    `
      select count(*)::integer as count
        from public.rides r
        left join internal.ride_search_state s on s.ride_id = r.id
       where ${scopedRideWhere}
         and r.status = 'waiting'
         and coalesce(s.status, '__missing__') <> 'searching'
      `,
    scopeParams
  );
  const finalActiveRides = await db.query(
    `
      select count(*)::integer as count
        from public.rides r
       where ${scopedRideWhere}
         and r.status in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress')
      `,
    scopeParams
  );
  const duplicateActiveStudents = await db.query(
    `
      select count(*)::integer as count
        from (
          select r.student_id
            from public.rides r
           where (${scopedRideWhere})
             and r.student_id is not null
             and r.status in ('waiting_for_match', 'waiting', 'accepted', 'picked_up', 'in_progress')
           group by r.student_id
          having count(*) > 1
        ) duplicates
      `,
    scopeParams
  );
  const duplicateActiveDrivers = await db.query(
    `
      select count(*)::integer as count
        from (
          select r.driver_id
            from public.rides r
           where (${scopedRideWhere})
             and r.driver_id is not null
             and r.status in ('accepted', 'picked_up', 'in_progress')
           group by r.driver_id
          having count(*) > 1
        ) duplicates
      `,
    scopeParams
  );
  const outboxBacklog = await db.query(
    `
      select
        coalesce(sum(case when status = 'pending' then 1 else 0 end), 0)::integer as pending_count,
        coalesce(sum(case when status = 'failed' then 1 else 0 end), 0)::integer as failed_count,
        coalesce(sum(case when status = 'processing' then 1 else 0 end), 0)::integer as processing_count,
        coalesce(sum(case when status in ('pending', 'failed') and available_at <= $4 then 1 else 0 end), 0)::integer as ready_count,
        min(case when status in ('pending', 'failed') and available_at <= $4 then created_at else null end)::bigint as oldest_ready_created_at
       from internal.outbox_events
       where (
         aggregate_id in (
           select id from public.rides r where ${scopedRideWhere}
         )
         or aggregate_id like $5
         or aggregate_id = any($6::text[])
         or aggregate_id in (
           select offers.id::text
             from internal.driver_offers offers
             join public.rides r on r.id = offers.ride_id
            where ${scopedRideWhere}
         )
       )
      `,
    [...scopeParams, nowMs, driverPrefix, driverIds]
  );
  const maxAttempt = await db.query(
    `
      select coalesce(max(attempt_count), 0)::integer as max_attempt_count
        from internal.outbox_events
       where (
         aggregate_id in (
           select id from public.rides r where ${scopedRideWhere}
         )
         or aggregate_id like $4
         or aggregate_id = any($5::text[])
         or aggregate_id in (
           select offers.id::text
             from internal.driver_offers offers
             join public.rides r on r.id = offers.ride_id
            where ${scopedRideWhere}
         )
       )
      `,
    [...scopeParams, driverPrefix, driverIds]
  );
  const rideStatusCounts = await db.query(
    `
      select status, count(*)::integer as count
        from public.rides r
       where ${scopedRideWhere}
       group by status
       order by status
      `,
    scopeParams
  );

  const outboxRow = outboxBacklog.rows[0] ?? {};
  return {
    orphanPassengerRows: orphanPassengerRows.rows[0]?.count ?? 0,
    orphanActivePassengers: orphanActivePassengers.rows[0]?.count ?? 0,
    sharedTotalsMismatch: sharedTotalsMismatch.rows[0]?.count ?? 0,
    stuckWaitingRides: stuckWaitingRides.rows[0]?.count ?? 0,
    inconsistentWaitingSearchStates: inconsistentWaitingSearchStates.rows[0]?.count ?? 0,
    finalActiveRides: finalActiveRides.rows[0]?.count ?? 0,
    duplicateActiveStudents: duplicateActiveStudents.rows[0]?.count ?? 0,
    duplicateActiveDrivers: duplicateActiveDrivers.rows[0]?.count ?? 0,
    outbox: {
      pendingCount: outboxRow.pending_count ?? 0,
      failedCount: outboxRow.failed_count ?? 0,
      processingCount: outboxRow.processing_count ?? 0,
      readyCount: outboxRow.ready_count ?? 0,
      oldestReadyAgeMs:
        outboxRow.oldest_ready_created_at == null
          ? 0
          : Math.max(0, nowMs - Number(outboxRow.oldest_ready_created_at)),
      maxAttemptCount: maxAttempt.rows[0]?.max_attempt_count ?? 0,
    },
    rideStatusCounts: Object.fromEntries(
      rideStatusCounts.rows.map((row) => [row.status, row.count])
    ),
  };
}

function invariantFailures(sample, config, { final = false } = {}) {
  const failures = [];
  if (sample.orphanPassengerRows > 0) {
    failures.push(`orphan passenger rows: ${sample.orphanPassengerRows}`);
  }
  if (sample.orphanActivePassengers > 0) {
    failures.push(`orphan/terminal active passenger rows: ${sample.orphanActivePassengers}`);
  }
  if (sample.sharedTotalsMismatch > 0) {
    failures.push(`shared ride passenger total mismatches: ${sample.sharedTotalsMismatch}`);
  }
  if (sample.duplicateActiveStudents > 0) {
    failures.push(`students with multiple active rides: ${sample.duplicateActiveStudents}`);
  }
  if (sample.duplicateActiveDrivers > 0) {
    failures.push(`drivers with multiple active rides: ${sample.duplicateActiveDrivers}`);
  }
  if (sample.stuckWaitingRides > 0) {
    failures.push(`stuck waiting rides older than threshold: ${sample.stuckWaitingRides}`);
  }
  if (sample.inconsistentWaitingSearchStates > 0) {
    failures.push(`waiting rides with non-searching search state: ${sample.inconsistentWaitingSearchStates}`);
  }
  if (sample.outbox.maxAttemptCount > config.maxOutboxAttemptCount) {
    failures.push(`outbox max attempt count ${sample.outbox.maxAttemptCount} exceeded budget`);
  }
  if (sample.outbox.oldestReadyAgeMs > config.maxReadyOutboxAgeMs) {
    failures.push(`oldest ready outbox age ${sample.outbox.oldestReadyAgeMs}ms exceeded budget`);
  }
  if (
    final &&
    (sample.outbox.readyCount > 0 ||
      sample.outbox.failedCount > 0 ||
      sample.outbox.processingCount > 0)
  ) {
    failures.push(
      `final outbox did not drain: ready=${sample.outbox.readyCount}, failed=${sample.outbox.failedCount}, processing=${sample.outbox.processingCount}`
    );
  }
  if (final && !config.allowFinalActiveRides && sample.finalActiveRides > 0) {
    failures.push(`final active rides remained: ${sample.finalActiveRides}`);
  }
  return failures;
}

async function healthLoop({ config, metrics, stop }) {
  while (!stop.requested) {
    const response = await fetchJson({
      config,
      path: "/health/deep",
    });
    metrics.recordOperation("health_deep", response);
    if (response.ok) {
      metrics.recordHealth(response.body);
      if (response.body?.workers?.staleCount > 0) {
        metrics.recordFailure("health reported stale workers", {
          workers: response.body.workers,
        });
        stop.requested = true;
      }
      if (response.body?.outbox?.oldestReadyAgeMs > config.maxReadyOutboxAgeMs) {
        metrics.recordFailure("global outbox oldest ready age exceeded budget", {
          outbox: response.body.outbox,
        });
        stop.requested = true;
      }
    } else {
      metrics.recordFailure("health/deep failed", response);
      stop.requested = true;
    }
    await sleepWithStop(config.healthIntervalMs, stop);
  }
}

async function invariantLoop({ db, config, metrics, state, stop }) {
  if (!db || config.skipDbInvariants) return;
  while (!stop.requested) {
    try {
      const sample = await queryInvariants(db, config, state);
      metrics.recordInvariants(sample);
      const failures = invariantFailures(sample, config);
      if (failures.length > 0) {
        metrics.recordFailure("database invariant failure", { failures, sample });
        stop.requested = true;
        return;
      }
    } catch (error) {
      metrics.recordFailure("database invariant query failed", { error: String(error) });
      stop.requested = true;
      return;
    }
    await sleepWithStop(config.invariantIntervalMs, stop);
  }
}

async function progressLoop({ config, metrics, state, stop }) {
  while (!stop.requested) {
    await sleepWithStop(60_000, stop);
    if (!stop.requested) {
      metrics.printProgress(state);
      const regressions = metrics.latencyRegressionFailures();
      if (regressions.length > 0) {
        metrics.recordFailure("latency regression detected", regressions);
        stop.requested = true;
      }
    }
  }
  config;
}

async function runPerIdentityLoop({ items, intervalMs, stop, fn }) {
  await Promise.all(
    items.map(async (item) => {
      await sleepWithStop(jitterMs(intervalMs), stop);
      while (!stop.requested) {
        try {
          await fn(item);
        } catch (error) {
          item.lastError = String(error);
          stop.requested = true;
          throw error;
        }
        await sleepWithStop(jitterMs(intervalMs), stop);
      }
    })
  );
}

async function finalOutboxDrain({ db, config, metrics, state }) {
  if (!db || config.skipDbInvariants) return;
  const deadline = Date.now() + config.finalDrainTimeoutMs;
  let lastSample = null;
  while (Date.now() < deadline) {
    lastSample = await queryInvariants(db, config, state);
    metrics.recordInvariants({ ...lastSample, phase: "final_drain" });
    const failures = invariantFailures(lastSample, config, { final: true });
    if (failures.length === 0) return;
    await sleep(config.finalDrainIntervalMs);
  }

  const failures = invariantFailures(lastSample, config, { final: true });
  if (failures.length > 0) {
    metrics.recordFailure("final drain/invariant failure", { failures, sample: lastSample });
  }
}

function buildState({ config, studentTokens, driverTokens }) {
  return {
    nextRideSequence: 1,
    students: studentTokens.map((token, index) => ({
      ...token,
      index: index + 1,
      rideId: null,
      rideType: null,
      status: null,
      lastRideUpdateAt: null,
    })),
    drivers: driverTokens.map((token, index) => ({
      ...token,
      index: index + 1,
      rideId: null,
      status: null,
      available: true,
    })),
    config,
  };
}

async function runSoak({ config, db, state, metrics }) {
  const stop = { requested: false };
  const deadline = Date.now() + config.durationMinutes * 60_000;
  const loops = [
    healthLoop({ config, metrics, stop }),
    invariantLoop({ db, config, metrics, state, stop }),
    progressLoop({ config, metrics, state, stop }),
    runPerIdentityLoop({
      items: state.students,
      intervalMs: config.studentActionIntervalMs,
      stop,
      fn: (student) => studentAction({ config, metrics, state, student }),
    }),
    runPerIdentityLoop({
      items: state.students,
      intervalMs: config.statusPollIntervalMs,
      stop,
      fn: (student) => pollStudentRideStatus({ config, metrics, student }),
    }),
    runPerIdentityLoop({
      items: state.drivers,
      intervalMs: config.driverLocationIntervalMs,
      stop,
      fn: (driver) => postDriverLocation({ config, metrics, driver }),
    }),
    runPerIdentityLoop({
      items: state.drivers,
      intervalMs: config.driverOfferIntervalMs,
      stop,
      fn: (driver) => acceptAvailableRide({ config, metrics, driver }),
    }),
    runPerIdentityLoop({
      items: state.drivers,
      intervalMs: config.driverChurnIntervalMs,
      stop,
      fn: (driver) => driverChurn({ config, metrics, driver }),
    }),
  ];

  while (!stop.requested && Date.now() < deadline) {
    await sleepWithStop(1_000, stop);
  }
  stop.requested = true;
  const results = await Promise.allSettled(loops);
  for (const result of results) {
    if (result.status === "rejected") {
      metrics.recordFailure("workload loop failed", { error: String(result.reason) });
    }
  }
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);

  const metrics = new Metrics(config);
  const db = config.skipDbInvariants ? null : await openDb();

  try {
    console.log(
      JSON.stringify({
        event: "soak_started",
        runId: config.runId,
        apiBaseUrl: config.apiBaseUrl,
        durationMinutes: config.durationMinutes,
        studentCount: config.studentCount,
        driverCount: config.driverCount,
        route: {
          pickupId: config.route.pickup.id,
          destinationId: config.route.destination.id,
        },
        dbInvariants: !config.skipDbInvariants,
      })
    );

    await runPreflight({ config, metrics });

    const [studentTokens, driverTokens] = await Promise.all([
      loadIdentityTokens({
        role: "student",
        count: config.studentCount,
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

    const state = buildState({ config, studentTokens, driverTokens });
    if (db && config.cleanupBefore) {
      await cleanupRunData(db, config, state);
    }

    await runSoak({ config, db, state, metrics });
    await finalOutboxDrain({ db, config, metrics, state });

    const regressions = metrics.latencyRegressionFailures();
    if (regressions.length > 0) {
      metrics.recordFailure("latency regression detected", regressions);
    }

    const summary = metrics.finalSummary(state);
    console.log(JSON.stringify({ event: "soak_finished", ...summary }, null, 2));

    if (summary.ok && db && config.cleanupOnSuccess) {
      await cleanupRunData(db, config, state);
    }

    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    if (db) {
      await db.end().catch(() => {});
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
