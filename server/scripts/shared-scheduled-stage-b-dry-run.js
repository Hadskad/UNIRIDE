const fs = require("fs");
const { randomUUID } = require("crypto");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
} = require("../services/scheduledRideNotificationContract");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_WAIT_TIMEOUT_MS = 180_000;
const DEFAULT_WAIT_INTERVAL_MS = 3_000;
const DEFAULT_HEALTHY_RIDES = 4;
const DEFAULT_BATCH_FULL_ATTEMPTS = 3;
const DEFAULT_MATCHING_FAILED_RIDES = 2;
const DEFAULT_DRIVER_ASSIGNMENT_FAILED_RIDES = 2;
const DEFAULT_RECOVERY_RIDES = 2;
const DEFAULT_BUCKET_CONCURRENCY = 1;
const DEFAULT_WAVE_PAUSE_MS = 0;

const BATCH_FULL_TARGET_ROUTE = {
  pickupId: "female_hostel",
  pickupLat: 11.85,
  pickupLng: 13.16,
  pickupName: "Female Hostel",
  destinationId: "library",
  destLat: 11.86,
  destLng: 13.17,
  destinationName: "Library",
};

function defaultRunId() {
  return new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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
  return normalized.includes("127.0.0.1") || normalized.includes("localhost") || normalized.includes("staging");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(message) {
  console.log(`[stage-b] ${message}`);
}

function logBlock(title, lines) {
  console.log(`\n[stage-b] ${title}`);
  for (const line of lines) {
    console.log(`[stage-b]   ${line}`);
  }
}

function abort(message) {
  throw new Error(message);
}

function printUsage() {
  console.log(`Shared scheduled Stage B/C dry-run\n\nUsage:\n  node server/scripts/shared-scheduled-stage-b-dry-run.js\n\nRequired environment:\n  API_BASE_URL\n  MOBILE_AUDIT_ADMIN_SECRET or UNIRIDE_ADMIN_API_SECRET\n\nIdentity loading:\n  HELPER_STUDENT_ID_TOKENS_FILE or FIREBASE_WEB_API_KEY + GOOGLE_APPLICATION_CREDENTIALS\n  DRIVER_ID_TOKENS_FILE or FIREBASE_WEB_API_KEY + GOOGLE_APPLICATION_CREDENTIALS\n\nOptional sizing:\n  MOBILE_AUDIT_STAGE_B_HEALTHY_RIDES\n  MOBILE_AUDIT_STAGE_B_BATCH_FULL_ATTEMPTS\n  MOBILE_AUDIT_STAGE_B_MATCHING_FAILED_RIDES\n  MOBILE_AUDIT_STAGE_B_DRIVER_ASSIGNMENT_FAILED_RIDES\n  MOBILE_AUDIT_STAGE_B_RECOVERY_RIDES\n\nOptional peak-load controls:\n  MOBILE_AUDIT_STAGE_HEALTHY_CONCURRENCY\n  MOBILE_AUDIT_STAGE_BATCH_FULL_CONCURRENCY\n  MOBILE_AUDIT_STAGE_MATCHING_FAILED_CONCURRENCY\n  MOBILE_AUDIT_STAGE_DRIVER_ASSIGNMENT_FAILED_CONCURRENCY\n  MOBILE_AUDIT_STAGE_RECOVERY_CONCURRENCY\n  MOBILE_AUDIT_STAGE_WAVE_PAUSE_MS\n  MOBILE_AUDIT_STAGE_SAMPLE_HEALTH_EACH_WAVE=true|false\n\nSafety:\n  Refuses non-local/non-staging targets unless:\n    SOAK_ALLOW_NON_STAGING=true\n    SOAK_CONFIRM=RUN_SHARED_SCHEDULED_STAGE_B`);
}

function buildConfig() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printUsage();
    process.exit(0);
  }

  return {
    runId: process.env.RUN_ID?.trim() || defaultRunId(),
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    requestTimeoutMs: positiveInteger(process.env.REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 1000),
    waitTimeoutMs: positiveInteger(process.env.MOBILE_AUDIT_WAIT_TIMEOUT_MS, DEFAULT_WAIT_TIMEOUT_MS, 10000),
    waitIntervalMs: positiveInteger(process.env.MOBILE_AUDIT_WAIT_INTERVAL_MS, DEFAULT_WAIT_INTERVAL_MS, 500),
    helperStudentTokenFile: asNonEmptyString(process.env.HELPER_STUDENT_ID_TOKENS_FILE),
    driverTokenFile: asNonEmptyString(process.env.DRIVER_ID_TOKENS_FILE),
    firebaseWebApiKey: asNonEmptyString(process.env.FIREBASE_WEB_API_KEY),
    adminSecret: asNonEmptyString(process.env.MOBILE_AUDIT_ADMIN_SECRET) || asNonEmptyString(process.env.UNIRIDE_ADMIN_API_SECRET),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: asNonEmptyString(process.env.SOAK_CONFIRM) || "",
    healthyRides: positiveInteger(process.env.MOBILE_AUDIT_STAGE_B_HEALTHY_RIDES, DEFAULT_HEALTHY_RIDES, 1),
    batchFullAttempts: positiveInteger(process.env.MOBILE_AUDIT_STAGE_B_BATCH_FULL_ATTEMPTS, DEFAULT_BATCH_FULL_ATTEMPTS, 1),
    matchingFailedRides: positiveInteger(process.env.MOBILE_AUDIT_STAGE_B_MATCHING_FAILED_RIDES, DEFAULT_MATCHING_FAILED_RIDES, 1),
    driverAssignmentFailedRides: positiveInteger(process.env.MOBILE_AUDIT_STAGE_B_DRIVER_ASSIGNMENT_FAILED_RIDES, DEFAULT_DRIVER_ASSIGNMENT_FAILED_RIDES, 1),
    recoveryRides: positiveInteger(process.env.MOBILE_AUDIT_STAGE_B_RECOVERY_RIDES, DEFAULT_RECOVERY_RIDES, 1),
    healthyConcurrency: positiveInteger(process.env.MOBILE_AUDIT_STAGE_HEALTHY_CONCURRENCY, DEFAULT_BUCKET_CONCURRENCY, 1),
    batchFullConcurrency: positiveInteger(process.env.MOBILE_AUDIT_STAGE_BATCH_FULL_CONCURRENCY, DEFAULT_BUCKET_CONCURRENCY, 1),
    matchingFailedConcurrency: positiveInteger(process.env.MOBILE_AUDIT_STAGE_MATCHING_FAILED_CONCURRENCY, DEFAULT_BUCKET_CONCURRENCY, 1),
    driverAssignmentFailedConcurrency: positiveInteger(process.env.MOBILE_AUDIT_STAGE_DRIVER_ASSIGNMENT_FAILED_CONCURRENCY, DEFAULT_BUCKET_CONCURRENCY, 1),
    recoveryConcurrency: positiveInteger(process.env.MOBILE_AUDIT_STAGE_RECOVERY_CONCURRENCY, DEFAULT_BUCKET_CONCURRENCY, 1),
    wavePauseMs: positiveInteger(process.env.MOBILE_AUDIT_STAGE_WAVE_PAUSE_MS, DEFAULT_WAVE_PAUSE_MS, 0),
    sampleHealthEachWave: booleanEnv(process.env.MOBILE_AUDIT_STAGE_SAMPLE_HEALTH_EACH_WAVE, false),
  };
}

function assertSafeConfig(config) {
  if (!config.adminSecret) abort("Set MOBILE_AUDIT_ADMIN_SECRET or UNIRIDE_ADMIN_API_SECRET.");
  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    abort("Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment.");
  }
  if (config.allowNonStaging && config.requireConfirm !== "RUN_SHARED_SCHEDULED_STAGE_B") {
    abort("SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_SHARED_SCHEDULED_STAGE_B.");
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
  const uid = typeof payload?.user_id === "string" ? payload.user_id.trim() : typeof payload?.sub === "string" ? payload.sub.trim() : "";
  return uid.length > 0 ? uid : null;
}

function parseTokenItem(item, role, index) {
  const idToken = typeof item === "string" ? item : item?.idToken || item?.token;
  const providedUid = typeof item === "object" && item != null ? item.uid : null;
  const uid = (providedUid && `${providedUid}`.trim()) || uidFromIdToken(idToken);
  if (!idToken || !uid) {
    abort(`Token ${index + 1} for ${role} must include a decodable Firebase ID token or an explicit uid.`);
  }
  return { uid, idToken };
}

function parseTokenFile(filePath, role) {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];

  if (raw.startsWith("[") || raw.startsWith("{")) {
    const decoded = JSON.parse(raw);
    const items = Array.isArray(decoded) ? decoded : decoded.tokens || decoded[`${role}s`] || decoded[role];
    if (!Array.isArray(items)) abort(`Token file for ${role} must be an array or object with tokens/${role}s.`);
    return items.map((item, index) => parseTokenItem(item, role, index));
  }

  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((token, index) => parseTokenItem(token, role, index));
}

function loadFirebaseAdmin() {
  const { applicationDefault, cert, getApps, initializeApp } = require("firebase-admin/app");
  const { getAuth } = require("firebase-admin/auth");

  if (getApps().length === 0) {
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
    if (credentialsPath) {
      initializeApp({ credential: cert(JSON.parse(fs.readFileSync(credentialsPath, "utf8"))) });
    } else {
      initializeApp({ credential: applicationDefault() });
    }
  }

  return getAuth();
}

async function exchangeCustomToken({ customToken, firebaseWebApiKey, uid }) {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(firebaseWebApiKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.idToken) {
    abort(`Failed to exchange custom token for ${uid}: HTTP ${response.status} ${JSON.stringify(body)}`);
  }
  return body.idToken;
}

async function mintFirebaseTokenForUid({ uid, appRole, firebaseWebApiKey }) {
  if (!firebaseWebApiKey) {
    abort("Minting Firebase ID tokens requires FIREBASE_WEB_API_KEY and GOOGLE_APPLICATION_CREDENTIALS.");
  }

  const auth = loadFirebaseAdmin();
  try {
    await auth.getUser(uid);
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
    await auth.createUser({ uid, displayName: uid });
  }

  await auth.setCustomUserClaims(uid, { role: "authenticated", app_role: appRole });
  const customToken = await auth.createCustomToken(uid, { role: "authenticated", app_role: appRole });
  const idToken = await exchangeCustomToken({ customToken, firebaseWebApiKey, uid });
  return { uid, idToken };
}

async function loadIdentityPool({ role, count, tokenFile, uidPrefix, appRole, firebaseWebApiKey }) {
  if (tokenFile) {
    const tokens = parseTokenFile(tokenFile, role);
    if (tokens.length < count) abort(`Need ${count} ${role} tokens, got ${tokens.length}.`);
    return tokens.slice(0, count);
  }

  const tokens = [];
  for (let index = 0; index < count; index += 1) {
    const uid = `${uidPrefix}_${String(index + 1).padStart(3, "0")}`;
    tokens.push(await mintFirebaseTokenForUid({ uid, appRole, firebaseWebApiKey }));
  }
  return tokens;
}


async function fetchJson({
  baseUrl,
  requestTimeoutMs,
  method = "GET",
  path,
  token = null,
  adminSecret = null,
  body = null,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  timer.unref?.();

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(adminSecret ? { "x-uniride-admin-secret": adminSecret } : {}),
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
      parsed = text;
    }
    return { ok: response.ok, statusCode: response.status, body: parsed };
  } catch (error) {
    return { ok: false, statusCode: "error", body: { error: String(error) } };
  } finally {
    clearTimeout(timer);
  }
}

function extractRide(response) {
  const body = response?.body;
  if (!body || typeof body !== "object") return null;
  return body.ride && typeof body.ride === "object" ? body.ride : body;
}

function isSharedScheduledRide(ride) {
  return ride && ride.rideType === "shared" && ride.scheduleType === "scheduled";
}

async function waitFor(config, label, predicate) {
  const deadline = Date.now() + config.waitTimeoutMs;
  let lastReason = "condition not met";
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result?.ok) return result.value;
    lastReason = result?.reason || lastReason;
    await sleep(config.waitIntervalMs);
  }
  abort(`Timed out waiting for ${label}: ${lastReason}`);
}

function formatSnapshotSummary(ride) {
  if (!ride) return "ride unavailable";
  return [
    `rideId=${ride.id}`,
    `status=${ride.status ?? "unknown"}`,
    `detail=${ride.studentStatusDetail ?? "null"}`,
    `departure=${ride.scheduledTimeLabel ?? ride.scheduledDepartureAt ?? "n/a"}`,
    `seats=${ride.seatCount ?? "?"}/${ride.seatCapacity ?? "?"}`,
    `driver=${ride.driverId ?? "none"}`,
  ].join(" ");
}

class Metrics {
  constructor() {
    this.operations = new Map();
    this.counters = new Map();
    this.failures = [];
    this.bucketResults = [];
    this.healthSamples = [];
  }

  recordOperation(name, startedAtMs, response) {
    const durationMs = Math.max(0, Date.now() - startedAtMs);
    const items = this.operations.get(name) ?? [];
    items.push({ durationMs, ok: response?.ok === true, statusCode: response?.statusCode ?? "error" });
    this.operations.set(name, items);
  }

  increment(name, amount = 1) {
    this.counters.set(name, (this.counters.get(name) ?? 0) + amount);
  }

  recordFailure(message, detail = null) {
    this.failures.push({ message, detail, recordedAt: new Date().toISOString() });
  }

  addBucketResult(name, status, detail = null) {
    this.bucketResults.push({ name, status, detail, recordedAt: new Date().toISOString() });
  }

  recordHealth(phase, sample) {
    this.healthSamples.push({ phase, sample, recordedAt: new Date().toISOString() });
  }

  percentile(values, p) {
    if (!Array.isArray(values) || values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index];
  }

  operationSummary() {
    const summary = {};
    for (const [name, items] of this.operations.entries()) {
      const durations = items.map((item) => item.durationMs);
      summary[name] = {
        count: items.length,
        failures: items.filter((item) => item.ok !== true).length,
        p50Ms: this.percentile(durations, 50),
        p95Ms: this.percentile(durations, 95),
        p99Ms: this.percentile(durations, 99),
      };
    }
    return summary;
  }

  finalSummary() {
    return {
      ok: this.failures.length === 0,
      buckets: this.bucketResults,
      counters: Object.fromEntries(this.counters.entries()),
      operations: this.operationSummary(),
      healthSamples: this.healthSamples,
      failures: this.failures,
    };
  }
}

async function fetchJsonWithMetrics(metrics, operation, request) {
  const startedAtMs = Date.now();
  const response = await fetchJson(request);
  metrics.recordOperation(operation, startedAtMs, response);
  return response;
}

async function fetchRideConfig(config, metrics) {
  const response = await fetchJsonWithMetrics(metrics, "ride_config", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: "/ride-config",
  });
  if (!response.ok || !response.body || typeof response.body !== "object") {
    abort(`Failed to fetch ride config: ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

function formatScheduleTimeLabel(hour24, minute) {
  const normalizedHour = ((hour24 % 24) + 24) % 24;
  const period = normalizedHour >= 12 ? "PM" : "AM";
  const hour12 = normalizedHour % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${period}`;
}

function buildPolicy(configBody) {
  const sharedScheduledRide = configBody?.sharedScheduledRide && typeof configBody.sharedScheduledRide === "object" ? configBody.sharedScheduledRide : {};
  return {
    seatCapacity: positiveInteger(configBody?.sharedRideSeatCapacity ?? configBody?.sharedRide?.seatCapacity, 5),
    utcOffsetMinutes: Number.isFinite(Number(sharedScheduledRide.utcOffsetMinutes)) ? Number(sharedScheduledRide.utcOffsetMinutes) : 60,
    startMinutes: positiveInteger(sharedScheduledRide.startMinutes, 6 * 60, 0),
    endMinutes: positiveInteger(sharedScheduledRide.endMinutes, 18 * 60, 0),
    intervalMinutes: positiveInteger(sharedScheduledRide.intervalMinutes, 20),
    bookingDaysAhead: positiveInteger(sharedScheduledRide.bookingDaysAhead, 1, 0),
    dispatchLeadMinutes: positiveInteger(sharedScheduledRide.dispatchLeadMinutes, 60),
    bookingCutoffBufferMinutes: positiveInteger(sharedScheduledRide.bookingCutoffBufferMinutes, 5, 0),
    latestArrivalWindowMinutes: positiveInteger(sharedScheduledRide.latestArrivalWindowMinutes, 40),
    maxDriversPerDeparture: positiveInteger(sharedScheduledRide.maxDriversPerDeparture ?? sharedScheduledRide.maxDriversPerBatch, 10),
  };
}

function buildScheduledSlot(policy) {
  const intervalMinutes = Math.max(1, policy.intervalMinutes);
  const offsetMs = policy.utcOffsetMinutes * 60_000;
  const earliest = new Date(Date.now() + (policy.dispatchLeadMinutes + policy.bookingCutoffBufferMinutes + 10) * 60_000 + offsetMs);
  const minutesNow = earliest.getUTCHours() * 60 + earliest.getUTCMinutes();
  const dayAnchorUtc = Date.UTC(earliest.getUTCFullYear(), earliest.getUTCMonth(), earliest.getUTCDate());

  for (let dayOffset = 0; dayOffset <= policy.bookingDaysAhead; dayOffset += 1) {
    const startMinutes = dayOffset === 0 ? Math.max(policy.startMinutes, minutesNow) : policy.startMinutes;
    const slotMinutes = Math.ceil(startMinutes / intervalMinutes) * intervalMinutes;
    if (slotMinutes > policy.endMinutes) continue;
    const departureLocalMs = dayAnchorUtc + dayOffset * 86_400_000 + slotMinutes * 60_000;
    const departureUtcMs = departureLocalMs - offsetMs;
    return {
      scheduledDate: new Date(departureLocalMs).toISOString().slice(0, 10),
      scheduledTimeLabel: formatScheduleTimeLabel(Math.floor(slotMinutes / 60), slotMinutes % 60),
      scheduledDepartureAt: departureUtcMs,
      dispatchAt: departureUtcMs - policy.dispatchLeadMinutes * 60_000,
      latestArrivalAt: departureUtcMs + policy.latestArrivalWindowMinutes * 60_000,
    };
  }

  abort("Could not find a valid future shared scheduled departure slot from live ride config.");
}

function buildSyntheticRoute(index) {
  const baseLat = 11.84 + index * 0.0012;
  const baseLng = 13.14 + index * 0.0012;
  return {
    pickupId: `stage_b_pickup_${index}`,
    pickupLat: baseLat,
    pickupLng: baseLng,
    pickupName: `Stage B Pickup ${index}`,
    destinationId: `stage_b_destination_${index}`,
    destLat: baseLat + 0.01,
    destLng: baseLng + 0.01,
    destinationName: `Stage B Destination ${index}`,
  };
}

function buildBatchFullSyntheticRoute(index) {
  const baseLat = 11.82 + index * 0.001;
  const baseLng = 13.12 + index * 0.001;
  return {
    pickupId: `stage_b_batch_full_pickup_${index}`,
    pickupLat: baseLat,
    pickupLng: baseLng,
    pickupName: `Stage B Batch Full Pickup ${index}`,
    destinationId: `stage_b_batch_full_destination_${index}`,
    destLat: baseLat + 0.01,
    destLng: baseLng + 0.01,
    destinationName: `Stage B Batch Full Destination ${index}`,
  };
}

function buildRidePayload({ runId, student, route, schedule, seatCount, index }) {
  return {
    id: `stage_b_${runId}_${index}_${randomUUID().slice(0, 8)}`,
    pickupId: route.pickupId,
    pickupLat: route.pickupLat,
    pickupLng: route.pickupLng,
    pickupName: route.pickupName,
    destinationId: route.destinationId,
    destLat: route.destLat,
    destLng: route.destLng,
    destinationName: route.destinationName,
    studentName: `Stage B ${student.uid}`,
    studentPhone: `+234811${String(index).padStart(7, "0")}`,
    scheduledTimeLabel: schedule.scheduledTimeLabel,
    scheduleType: "scheduled",
    scheduledDate: schedule.scheduledDate,
    scheduledDepartureAt: schedule.scheduledDepartureAt,
    latestArrivalAt: schedule.latestArrivalAt,
    dispatchAt: schedule.dispatchAt,
    rideType: "shared",
    seatCount,
  };
}
function parseScheduledAlternatives(body) {
  const alternatives = Array.isArray(body?.alternatives)
    ? body.alternatives
    : Array.isArray(body?.suggestedAlternatives)
      ? body.suggestedAlternatives
      : [];
  return alternatives.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      asNonEmptyString(item.scheduledDate) &&
      asNonEmptyString(item.scheduledTimeLabel) &&
      Number.isFinite(Number(item.scheduledDepartureAt)) &&
      Number.isFinite(Number(item.latestArrivalAt)) &&
      Number.isFinite(Number(item.dispatchAt))
  );
}

function scheduleFromAlternative(item) {
  return {
    scheduledDate: item.scheduledDate,
    scheduledTimeLabel: item.scheduledTimeLabel,
    scheduledDepartureAt: Number(item.scheduledDepartureAt),
    latestArrivalAt: Number(item.latestArrivalAt),
    dispatchAt: Number(item.dispatchAt),
  };
}


async function fetchCurrentOrLatestScheduled(config, metrics, identity) {
  const response = await fetchJsonWithMetrics(metrics, "current_or_latest_scheduled", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: "/rides/current-or-latest-scheduled",
    token: identity.idToken,
  });
  if (!response.ok) {
    abort(`Failed to fetch current/latest scheduled ride for ${identity.uid}: ${JSON.stringify(response.body)}`);
  }
  return extractRide(response);
}

async function fetchRideStatus(config, metrics, identity, rideId) {
  const response = await fetchJsonWithMetrics(metrics, "ride_status", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/ride-status/${encodeURIComponent(rideId)}`,
    token: identity.idToken,
  });
  if (!response.ok) {
    abort(`Failed to fetch ride status for ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return extractRide(response);
}

async function waitForRideSnapshot(config, metrics, identity, rideId, predicate, label) {
  return waitFor(config, label, async () => {
    const ride = await fetchRideStatus(config, metrics, identity, rideId);
    if (!predicate(ride)) return { ok: false, reason: formatSnapshotSummary(ride) };
    return { ok: true, value: ride };
  });
}

async function createSharedScheduledRide(config, metrics, student, payload) {
  return fetchJsonWithMetrics(metrics, "ride_create", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/ride-requests",
    token: student.idToken,
    body: payload,
  });
}

async function createLeadRide(config, metrics, student, route, initialSchedule, index) {
  let schedule = initialSchedule;
  const attemptedSchedules = new Set();

  while (true) {
    const scheduleKey = `${schedule.scheduledDate} ${schedule.scheduledTimeLabel}`;
    if (attemptedSchedules.has(scheduleKey)) {
      abort(`Lead ride creation got stuck retrying the same schedule (${scheduleKey}).`);
    }
    attemptedSchedules.add(scheduleKey);

    const payload = buildRidePayload({ runId: config.runId, student, route, schedule, seatCount: 1, index });
    const response = await createSharedScheduledRide(config, metrics, student, payload);
    if (response.ok) {
      const ride = extractRide(response) ?? await waitFor(config, `lead ride visibility for ${student.uid}`, async () => {
        const latest = await fetchCurrentOrLatestScheduled(config, metrics, student);
        if (!latest || !isSharedScheduledRide(latest)) return { ok: false, reason: "ride not visible yet" };
        return { ok: true, value: latest };
      });
      return { ride, schedule };
    }

    if (response.body?.code !== "SCHEDULED_BATCH_FULL") {
      abort(`Failed to create lead ride: ${JSON.stringify(response.body)}`);
    }

    const nextAlternative = parseScheduledAlternatives(response.body).find((item) => {
      const key = `${item.scheduledDate} ${item.scheduledTimeLabel}`;
      return !attemptedSchedules.has(key);
    });
    if (!nextAlternative) {
      abort(`Lead ride creation exhausted scheduled alternatives: ${JSON.stringify(response.body)}`);
    }

    schedule = scheduleFromAlternative(nextAlternative);
    logStep(`Lead ride slot ${scheduleKey} was full; retrying with ${schedule.scheduledDate} ${schedule.scheduledTimeLabel}.`);
  }
}

async function fillRidePool(config, metrics, leadStudent, ride, joiners, route, schedule, startIndex) {
  const seatCapacity = Number(ride?.seatCapacity ?? 0);
  const currentSeats = Number(ride?.seatCount ?? 0);
  const remainingSeats = Math.max(0, seatCapacity - currentSeats);
  if (joiners.length < remainingSeats) abort(`Need ${remainingSeats} joiners, but only ${joiners.length} were provided.`);

  for (let offset = 0; offset < remainingSeats; offset += 1) {
    const joiner = joiners[offset];
    const payload = buildRidePayload({ runId: config.runId, student: joiner, route, schedule, seatCount: 1, index: startIndex + offset });
    const response = await createSharedScheduledRide(config, metrics, joiner, payload);
    if (!response.ok) abort(`Failed to create joiner ride: ${JSON.stringify(response.body)}`);
  }

  return waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "scheduled_confirmed" && item.studentStatusDetail === "driver_assignment_pending", `pool fill for ${ride.id}`);
}

function driverCoordinates(index) {
  const baseLat = 11.811501437064111;
  const baseLng = 13.204300494794253;
  return { lat: baseLat + index * 0.0002, lng: baseLng + index * 0.0002 };
}

async function postDriverLocation(config, metrics, driver, index) {
  const coords = driverCoordinates(index);
  const sampledAtMs = Date.now();
  const response = await fetchJsonWithMetrics(metrics, "driver_location", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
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
      available: true,
      isKeepalive: false,
    },
  });
  if (!response.ok) abort(`Failed to post driver location for ${driver.uid}: ${JSON.stringify(response.body)}`);
}

async function acceptRideAsDriver(config, metrics, driver, rideId, index) {
  const coords = driverCoordinates(index);
  const response = await fetchJsonWithMetrics(metrics, "accept_ride", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/accept-ride",
    token: driver.idToken,
    body: {
      rideId,
      driverId: driver.uid,
      driverName: `Stage B Driver ${index + 1}`,
      driverPhone: `+234807${String(index + 1).padStart(7, "0")}`,
      vehicleInfo: `Stage B Vehicle ${index + 1}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
  });
  if (!response.ok) abort(`Failed to accept ride ${rideId}: ${JSON.stringify(response.body)}`);
  return response.body;
}

async function updateRideStatusAsDriver(config, metrics, driver, rideId, status) {
  const response = await fetchJsonWithMetrics(metrics, `driver_status_${status}`, {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/ride-status-update",
    token: driver.idToken,
    body: { rideId, driverId: driver.uid, status },
  });
  if (!response.ok) abort(`Failed to set ride ${rideId} status=${status}: ${JSON.stringify(response.body)}`);
}

async function applyScheduledPhase(config, metrics, rideId, phase) {
  const response = await fetchJsonWithMetrics(metrics, `scheduled_phase_${phase}`, {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: `/admin/test/rides/${encodeURIComponent(rideId)}/scheduled-phase`,
    adminSecret: config.adminSecret,
    body: { phase },
  });
  if (!response.ok) abort(`Failed to apply phase ${phase} to ${rideId}: ${JSON.stringify(response.body)}`);
  return response.body?.ride ?? null;
}

async function fetchScheduledNotificationAudit(config, metrics, rideId, studentId, eventType) {
  const query = new URLSearchParams({ rideId, studentId, eventType });
  const response = await fetchJsonWithMetrics(metrics, "scheduled_notification_audit", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/admin/test/notifications/scheduled?${query.toString()}`,
    adminSecret: config.adminSecret,
  });
  if (!response.ok) {
    abort(`Failed to inspect scheduled notification ${eventType} for ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

async function verifyScheduledNotification(config, metrics, rideId, studentId, eventType) {
  const audit = await fetchScheduledNotificationAudit(config, metrics, rideId, studentId, eventType);
  const registeredTokenCount = Number(audit?.registeredTokenCount ?? 0);
  const attemptStatus = audit?.attempt?.status ?? null;

  if (registeredTokenCount <= 0) {
    metrics.increment(`notification.${eventType}.no_registered_token`);
    return audit;
  }

  if (attemptStatus !== "sent" && attemptStatus !== "delivered") {
    abort(`Notification ${eventType} for ${rideId} did not reach a sent/delivered state: ${JSON.stringify(audit)}`);
  }

  metrics.increment(`notification.${eventType}.${attemptStatus}`);
  return audit;
}

async function fetchHealthDeep(config, metrics) {
  const response = await fetchJsonWithMetrics(metrics, "health_deep", {
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: "/health/deep",
  });
  if (!response.ok) abort(`Failed to fetch /health/deep: ${JSON.stringify(response.body)}`);
  return response.body;
}

async function maybeRecordWaveHealth(config, metrics, label) {
  if (!config.sampleHealthEachWave) return;
  try {
    const sample = await fetchHealthDeep(config, metrics);
    metrics.recordHealth(label, sample);
  } catch (error) {
    metrics.recordFailure(`health sample failed at ${label}`, String(error));
  }
}

function requirePool(pool, count, label) {
  if (pool.length < count) abort(`Need ${count} ${label}, but only ${pool.length} were loaded.`);
  return pool.splice(0, count);
}

function computeRequiredStudentCount(config, policy) {
  return config.healthyRides * policy.seatCapacity + config.batchFullAttempts + config.matchingFailedRides + config.driverAssignmentFailedRides * policy.seatCapacity + policy.maxDriversPerDeparture;
}

function computeRequiredDriverCount(config) {
  return config.healthyRides + config.recoveryRides;
}

async function runConcurrentBucket({
  config,
  metrics,
  label,
  items,
  concurrency,
  task,
}) {
  const normalizedConcurrency = Math.max(1, concurrency);
  const totalWaves = Math.max(1, Math.ceil(items.length / normalizedConcurrency));
  const successes = [];
  const errors = [];

  for (let start = 0; start < items.length; start += normalizedConcurrency) {
    const waveItems = items.slice(start, start + normalizedConcurrency);
    const waveNumber = Math.floor(start / normalizedConcurrency) + 1;
    logStep(`${label}: wave ${waveNumber}/${totalWaves} starting (${waveItems.length} item(s), concurrency=${normalizedConcurrency})`);

    const settled = await Promise.allSettled(
      waveItems.map((item, localIndex) => task(item, start + localIndex))
    );

    settled.forEach((result, localIndex) => {
      const itemIndex = start + localIndex;
      if (result.status === "fulfilled") {
        successes.push({
          index: itemIndex,
          item: waveItems[localIndex],
          value: result.value,
        });
        return;
      }

      const reason = result.reason?.stack || result.reason?.message || String(result.reason);
      errors.push({
        index: itemIndex,
        item: waveItems[localIndex],
        waveNumber,
        reason,
      });
    });

    await maybeRecordWaveHealth(config, metrics, `${label}_wave_${waveNumber}`);

    if (config.wavePauseMs > 0 && start + normalizedConcurrency < items.length) {
      await sleep(config.wavePauseMs);
    }
  }

  return { successes, errors };
}

async function runHealthyRide({ config, metrics, leadStudent, joiners, driver, route, schedule, rideIndex }) {
  const lead = await createLeadRide(config, metrics, leadStudent, route, schedule, rideIndex * 100);
  let ride = lead.ride;
  const rideSchedule = lead.schedule;
  ride = await fillRidePool(config, metrics, leadStudent, ride, joiners, route, rideSchedule, rideIndex * 100 + 1);
  await applyScheduledPhase(config, metrics, ride.id, "dispatch_opened");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "scheduled_dispatching" && item.studentStatusDetail === "assigning_driver", `dispatch opened for ${ride.id}`);
  await applyScheduledPhase(config, metrics, ride.id, "driver_search_opened");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "waiting" && item.studentStatusDetail === "assigning_driver", `driver search opened for ${ride.id}`);
  await postDriverLocation(config, metrics, driver, rideIndex);
  await acceptRideAsDriver(config, metrics, driver, ride.id, rideIndex);
  ride = await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "accepted" && item.studentStatusDetail === "driver_assigned", `driver assigned for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED);
  metrics.increment("notification.driver_assigned.verified");
  await applyScheduledPhase(config, metrics, ride.id, "pickup_approaching_20m");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "accepted" && item.studentStatusDetail === "pickup_approaching_20m", `pickup approaching 20m for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M);
  metrics.increment("notification.pickup_20m.verified");
  await applyScheduledPhase(config, metrics, ride.id, "pickup_approaching_10m");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "accepted" && item.studentStatusDetail === "pickup_approaching_10m", `pickup approaching 10m for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M);
  metrics.increment("notification.pickup_10m.verified");
  await updateRideStatusAsDriver(config, metrics, driver, ride.id, "picked_up");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "picked_up" && item.studentStatusDetail === "ride_active", `picked up for ${ride.id}`);
  await updateRideStatusAsDriver(config, metrics, driver, ride.id, "in_progress");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "in_progress" && item.studentStatusDetail === "ride_active", `in progress for ${ride.id}`);
  await updateRideStatusAsDriver(config, metrics, driver, ride.id, "completed");
  ride = await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "completed" && item.studentStatusDetail === "ride_completed", `completed for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED);
  metrics.increment("notification.completed.verified");
  return ride;
}

async function runMatchingFailedRide({ config, metrics, leadStudent, route, schedule, rideIndex }) {
  const lead = await createLeadRide(config, metrics, leadStudent, route, schedule, rideIndex * 100);
  let ride = lead.ride;
  const rideSchedule = lead.schedule;
  await applyScheduledPhase(config, metrics, ride.id, "matching_failed");
  ride = await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "waiting_for_match" && item.studentStatusDetail === "matching_failed", `matching failed for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED);
  metrics.increment("notification.matching_failed.verified");
  return ride;
}

async function runDriverAssignmentFailedRide({ config, metrics, leadStudent, joiners, route, schedule, rideIndex }) {
  const lead = await createLeadRide(config, metrics, leadStudent, route, schedule, rideIndex * 100);
  let ride = lead.ride;
  const rideSchedule = lead.schedule;
  ride = await fillRidePool(config, metrics, leadStudent, ride, joiners, route, rideSchedule, rideIndex * 100 + 1);
  await applyScheduledPhase(config, metrics, ride.id, "dispatch_opened");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "scheduled_dispatching" && item.studentStatusDetail === "assigning_driver", `dispatch opened for ${ride.id}`);
  await applyScheduledPhase(config, metrics, ride.id, "driver_search_opened");
  await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => item.status === "waiting" && item.studentStatusDetail === "assigning_driver", `driver search opened for ${ride.id}`);
  await applyScheduledPhase(config, metrics, ride.id, "driver_assignment_failed");
  ride = await waitForRideSnapshot(config, metrics, leadStudent, ride.id, (item) => ["scheduled_dispatching", "waiting"].includes(item.status) && item.studentStatusDetail === "driver_assignment_failed", `driver assignment failed for ${ride.id}`);
  await verifyScheduledNotification(config, metrics, ride.id, leadStudent.uid, SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED);
  metrics.increment("notification.driver_assignment_failed.verified");
  return ride;
}

async function expectBatchFullRejection({ config, metrics, student, route, schedule, rideIndex }) {
  const payload = buildRidePayload({ runId: config.runId, student, route, schedule, seatCount: 1, index: rideIndex });
  const response = await createSharedScheduledRide(config, metrics, student, payload);
  if (response.ok) abort(`Expected batch-full rejection, but ride creation succeeded: ${JSON.stringify(response.body)}`);
  const errorCode = asNonEmptyString(response.body?.code) ?? asNonEmptyString(response.body?.errorCode);
  if (errorCode !== "SCHEDULED_BATCH_FULL") abort(`Expected SCHEDULED_BATCH_FULL, got ${JSON.stringify(response.body)}`);
  if (parseScheduledAlternatives(response.body).length === 0) {
    abort(`Batch-full response did not include alternatives: ${JSON.stringify(response.body)}`);
  }
}

async function createBatchFullOccupancy(config, metrics, helpers, policy, initialSchedule) {
  if (helpers.length < policy.maxDriversPerDeparture) {
    abort(`Need ${policy.maxDriversPerDeparture} helper students for batch-full occupancy, but only ${helpers.length} were loaded.`);
  }

  const attemptedSchedules = new Set();
  let schedule = initialSchedule;

  scheduleLoop:
  while (true) {
    const scheduleKey = `${schedule.scheduledDate} ${schedule.scheduledTimeLabel}`;
    if (attemptedSchedules.has(scheduleKey)) {
      abort(`batch_full got stuck retrying the same departure slot (${scheduleKey}).`);
    }
    attemptedSchedules.add(scheduleKey);

    for (let index = 0; index < policy.maxDriversPerDeparture; index += 1) {
      const helper = helpers[index];
      const route = index === 0 ? BATCH_FULL_TARGET_ROUTE : buildBatchFullSyntheticRoute(index);
      const payload = buildRidePayload({ runId: config.runId, student: helper, route, schedule, seatCount: policy.seatCapacity, index: 9000 + index });
      const response = await createSharedScheduledRide(config, metrics, helper, payload);
      if (response.ok) {
        continue;
      }

      const nextAlternative = parseScheduledAlternatives(response.body).find((item) => {
        const key = `${item.scheduledDate} ${item.scheduledTimeLabel}`;
        return !attemptedSchedules.has(key);
      });

      if (index === 0 && response.body?.code === "SCHEDULED_BATCH_FULL" && nextAlternative) {
        schedule = scheduleFromAlternative(nextAlternative);
        logStep(`Initial batch_full slot ${scheduleKey} was rejected by the backend; retrying with ${schedule.scheduledDate} ${schedule.scheduledTimeLabel}.`);
        continue scheduleLoop;
      }

      if (response.body?.code === "SCHEDULED_BATCH_FULL") {
        logStep(`Departure ${scheduleKey} became full after creating ${index} helper batch(es); using this slot for the batch_full assertions.`);
        return schedule;
      }

      abort(`Failed to create batch-full occupancy ride: ${JSON.stringify(response.body)}`);
    }

    return schedule;
  }
}

async function fetchFinalHealth(config, metrics) {
  const sample = await fetchHealthDeep(config, metrics);
  const outbox = sample?.outbox ?? {};
  if (Number(outbox.failedCount ?? 0) > 0) metrics.recordFailure("health reported failed outbox events", outbox);
  if (Number(outbox.oldestReadyAgeMs ?? 0) > 120000) metrics.recordFailure("health reported stale ready outbox events", outbox);
  return sample;
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);

  const metrics = new Metrics();
  logStep(`api=${config.apiBaseUrl} runId=${config.runId}`);

  const initialHealth = await fetchHealthDeep(config, metrics);
  metrics.recordHealth("initial", initialHealth);

  const rideConfig = await fetchRideConfig(config, metrics);
  const policy = buildPolicy(rideConfig);
  const schedule = buildScheduledSlot(policy);

  const requiredStudents = computeRequiredStudentCount(config, policy);
  const requiredDrivers = computeRequiredDriverCount(config);

  const helpers = await loadIdentityPool({
    role: "helper_student",
    count: requiredStudents,
    tokenFile: config.helperStudentTokenFile,
    uidPrefix: `stage_b_${config.runId}_student`,
    appRole: "student",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });
  const drivers = await loadIdentityPool({
    role: "driver",
    count: requiredDrivers,
    tokenFile: config.driverTokenFile,
    uidPrefix: `stage_b_${config.runId}_driver`,
    appRole: "rider",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });

  logBlock("CONFIG", [
    `healthyRides=${config.healthyRides}`,
    `batchFullAttempts=${config.batchFullAttempts}`,
    `matchingFailedRides=${config.matchingFailedRides}`,
    `driverAssignmentFailedRides=${config.driverAssignmentFailedRides}`,
    `recoveryRides=${config.recoveryRides}`,
    `healthyConcurrency=${config.healthyConcurrency}`,
    `batchFullConcurrency=${config.batchFullConcurrency}`,
    `matchingFailedConcurrency=${config.matchingFailedConcurrency}`,
    `driverAssignmentFailedConcurrency=${config.driverAssignmentFailedConcurrency}`,
    `recoveryConcurrency=${config.recoveryConcurrency}`,
    `wavePauseMs=${config.wavePauseMs}`,
    `sampleHealthEachWave=${config.sampleHealthEachWave}`,
    `seatCapacity=${policy.seatCapacity}`,
    `maxDriversPerDeparture=${policy.maxDriversPerDeparture}`,
    `requiredStudents=${requiredStudents}`,
    `requiredDrivers=${requiredDrivers}`,
    `departure=${schedule.scheduledDate} ${schedule.scheduledTimeLabel}`,
  ]);

  const availableStudents = [...helpers];
  const availableDrivers = [...drivers];
  const recoveryCandidates = [];

  try {
    const healthyRuns = [];
    for (let index = 0; index < config.healthyRides; index += 1) {
      const [leadStudent] = requirePool(availableStudents, 1, "healthy lead students");
      const joiners = requirePool(availableStudents, Math.max(0, policy.seatCapacity - 1), "healthy joiners");
      const [driver] = requirePool(availableDrivers, 1, "healthy drivers");
      healthyRuns.push({
        leadStudent,
        joiners,
        driver,
        route: buildSyntheticRoute(index + 1),
        schedule,
        rideIndex: index + 1,
      });
    }
    const healthyResults = await runConcurrentBucket({
      config,
      metrics,
      label: "healthy_grouped",
      items: healthyRuns,
      concurrency: config.healthyConcurrency,
      task: (item) => runHealthyRide({
        config,
        metrics,
        ...item,
      }),
    });
    for (const result of healthyResults.successes) {
      const ride = result.value;
      metrics.increment("healthy_rides.completed");
      metrics.addBucketResult("healthy_grouped", "passed", formatSnapshotSummary(ride));
    }
    if (healthyResults.errors.length > 0) {
      throw new Error(
        healthyResults.errors
          .map((item) => `wave=${item.waveNumber} index=${item.index} ${item.reason}`)
          .join(" | ")
      );
    }
  } catch (error) {
    metrics.recordFailure("healthy_grouped bucket failed", String(error));
    metrics.addBucketResult("healthy_grouped", "failed", String(error));
  }

  try {
    const occupancyHelpers = requirePool(availableStudents, policy.maxDriversPerDeparture, "batch-full occupancy students");
    const batchFullSchedule = await createBatchFullOccupancy(config, metrics, occupancyHelpers, policy, schedule);
    const batchFullAttempts = [];
    for (let index = 0; index < config.batchFullAttempts; index += 1) {
      const [student] = requirePool(availableStudents, 1, "batch-full attempt students");
      batchFullAttempts.push({
        student,
        route: BATCH_FULL_TARGET_ROUTE,
        schedule: batchFullSchedule,
        rideIndex: 10000 + index,
      });
    }
    const batchFullResults = await runConcurrentBucket({
      config,
      metrics,
      label: "batch_full",
      items: batchFullAttempts,
      concurrency: config.batchFullConcurrency,
      task: (item) => expectBatchFullRejection({
        config,
        metrics,
        ...item,
      }),
    });
    for (const _result of batchFullResults.successes) {
      metrics.increment("batch_full.rejected");
    }
    metrics.addBucketResult("batch_full", "passed", `attempts=${config.batchFullAttempts}`);
    if (batchFullResults.errors.length > 0) {
      throw new Error(
        batchFullResults.errors
          .map((item) => `wave=${item.waveNumber} index=${item.index} ${item.reason}`)
          .join(" | ")
      );
    }
  } catch (error) {
    metrics.recordFailure("batch_full bucket failed", String(error));
    metrics.addBucketResult("batch_full", "failed", String(error));
  }

  try {
    const matchingFailedRuns = [];
    for (let index = 0; index < config.matchingFailedRides; index += 1) {
      const [leadStudent] = requirePool(availableStudents, 1, "matching-failed students");
      matchingFailedRuns.push({
        leadStudent,
        route: buildSyntheticRoute(100 + index),
        schedule,
        rideIndex: 100 + index,
      });
    }
    const matchingFailedResults = await runConcurrentBucket({
      config,
      metrics,
      label: "matching_failed",
      items: matchingFailedRuns,
      concurrency: config.matchingFailedConcurrency,
      task: (item) => runMatchingFailedRide({
        config,
        metrics,
        ...item,
      }),
    });
    for (const result of matchingFailedResults.successes) {
      const ride = result.value;
      metrics.increment("matching_failed.completed");
      metrics.addBucketResult("matching_failed", "passed", formatSnapshotSummary(ride));
    }
    if (matchingFailedResults.errors.length > 0) {
      throw new Error(
        matchingFailedResults.errors
          .map((item) => `wave=${item.waveNumber} index=${item.index} ${item.reason}`)
          .join(" | ")
      );
    }
  } catch (error) {
    metrics.recordFailure("matching_failed bucket failed", String(error));
    metrics.addBucketResult("matching_failed", "failed", String(error));
  }

  try {
    const driverAssignmentFailedRuns = [];
    for (let index = 0; index < config.driverAssignmentFailedRides; index += 1) {
      const [leadStudent] = requirePool(availableStudents, 1, "driver-assignment-failed lead students");
      const joiners = requirePool(availableStudents, Math.max(0, policy.seatCapacity - 1), "driver-assignment-failed joiners");
      driverAssignmentFailedRuns.push({
        leadStudent,
        joiners,
        route: buildSyntheticRoute(200 + index),
        schedule,
        rideIndex: 200 + index,
      });
    }
    const driverAssignmentFailedResults = await runConcurrentBucket({
      config,
      metrics,
      label: "driver_assignment_failed",
      items: driverAssignmentFailedRuns,
      concurrency: config.driverAssignmentFailedConcurrency,
      task: (item) => runDriverAssignmentFailedRide({
        config,
        metrics,
        ...item,
      }),
    });
    for (const result of driverAssignmentFailedResults.successes) {
      const ride = result.value;
      recoveryCandidates.push({ ride, leadStudent: result.item.leadStudent });
      metrics.increment("driver_assignment_failed.completed");
      metrics.addBucketResult("driver_assignment_failed", "passed", formatSnapshotSummary(ride));
    }
    if (driverAssignmentFailedResults.errors.length > 0) {
      throw new Error(
        driverAssignmentFailedResults.errors
          .map((item) => `wave=${item.waveNumber} index=${item.index} ${item.reason}`)
          .join(" | ")
      );
    }
  } catch (error) {
    metrics.recordFailure("driver_assignment_failed bucket failed", String(error));
    metrics.addBucketResult("driver_assignment_failed", "failed", String(error));
  }

  try {
    const recoveryCount = Math.min(config.recoveryRides, recoveryCandidates.length);
    const recoveryRuns = [];
    for (let index = 0; index < recoveryCount; index += 1) {
      const candidate = recoveryCandidates[index];
      const [driver] = requirePool(availableDrivers, 1, "recovery drivers");
      recoveryRuns.push({
        candidate,
        driver,
        rideIndex: 500 + index,
      });
    }
    const recoveryResults = await runConcurrentBucket({
      config,
      metrics,
      label: "failure_recovery",
      items: recoveryRuns,
      concurrency: config.recoveryConcurrency,
      task: async (item) => {
        await postDriverLocation(config, metrics, item.driver, item.rideIndex);
        await acceptRideAsDriver(config, metrics, item.driver, item.candidate.ride.id, item.rideIndex);
        const accepted = await waitForRideSnapshot(
          config,
          metrics,
          item.candidate.leadStudent,
          item.candidate.ride.id,
          (ride) => ride.status === "accepted" && ride.studentStatusDetail === "driver_assigned",
          `recovered acceptance for ${item.candidate.ride.id}`
        );
        await verifyScheduledNotification(
          config,
          metrics,
          item.candidate.ride.id,
          item.candidate.leadStudent.uid,
          SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED
        );
        return accepted;
      },
    });
    for (const result of recoveryResults.successes) {
      const accepted = result.value;
      metrics.increment("driver_assignment_failed.recovered");
      metrics.addBucketResult("failure_recovery", "passed", formatSnapshotSummary(accepted));
    }
    if (recoveryResults.errors.length > 0) {
      throw new Error(
        recoveryResults.errors
          .map((item) => `wave=${item.waveNumber} index=${item.index} ${item.reason}`)
          .join(" | ")
      );
    }
  } catch (error) {
    metrics.recordFailure("failure_recovery bucket failed", String(error));
    metrics.addBucketResult("failure_recovery", "failed", String(error));
  }

  const finalHealth = await fetchFinalHealth(config, metrics);
  metrics.recordHealth("final", finalHealth);

  const summary = metrics.finalSummary();
  console.log(JSON.stringify({ event: "shared_scheduled_stage_b_finished", runId: config.runId, summary }, null, 2));
  if (!summary.ok) abort("Stage B dry run finished with failures.");
}

main().catch((error) => {
  console.error(`[stage-b] FAILED: ${error?.stack || error}`);
  process.exitCode = 1;
});





