const fs = require("fs");
const { randomUUID } = require("crypto");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  getScheduledRideNotificationSpec,
} = require("../services/scheduledRideNotificationContract");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_WAIT_TIMEOUT_MS = 180_000;
const DEFAULT_WAIT_INTERVAL_MS = 3_000;
const DEFAULT_HELPER_STUDENT_COUNT = 6;
const DEFAULT_DRIVER_COUNT = 2;
const DEFAULT_POST_ACCEPTANCE_COMPLETE_DELAY_MS = 3_000;

const SCENARIO_DEFINITIONS = {
  walkthrough_happy_path:
    "Interactive phone walkthrough for the complete happy path: verifies early UI states plus notification delivery, copy, tap recovery, and final completion in user order.",
  walkthrough_notifications_happy_path:
    "Backward-compatible alias for the full interactive happy-path walkthrough.",
  healthy_flow:
    "Interactive full happy-path walkthrough with real user-facing checkpoints and notification delivery verification.",
  matching_failed:
    "Interactive walkthrough for the unmatched shared-ride failure path, including the matching-failed notification and recovery UI.",
  driver_assignment_failed:
    "Interactive walkthrough for the no-driver-found failure path, including the failure notification and recovery UI.",
  grace_missed:
    "Interactive walkthrough for the grace-window and missed-ride path, including every real notification and terminal UI state.",
  observer_cancel_before_dispatch:
    "Interactive walkthrough for the student's own cancellation flow before dispatch opens.",
  observer_cancel_after_dispatch:
    "Interactive walkthrough for the student's own cancellation flow after dispatch opens but before a driver accepts.",
  batch_full:
    "Pre-occupies one scheduled departure time, then pauses so the phone can verify the batch-full booking dialog for that same route and time.",
  inspect_current:
    "Attach to the observer's latest scheduled ride, print the backend snapshot, and pause for a phone-vs-backend comparison.",
};

const SUPPORTED_SCENARIOS = new Set(Object.keys(SCENARIO_DEFINITIONS));

const TERMINAL_STATUSES = new Set(["completed", "cancelled", "missed"]);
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
  return (
    normalized.includes("127.0.0.1") ||
    normalized.includes("localhost") ||
    normalized.includes("staging")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStep(message) {
  console.log(`[mobile-audit] ${message}`);
}

function logBlock(title, lines) {
  console.log(`\n[mobile-audit] ${title}`);
  for (const line of lines) {
    console.log(`[mobile-audit]   ${line}`);
  }
}

function abort(message) {
  throw new Error(message);
}

function printUsage() {
  console.log(`Shared scheduled mobile audit runner

Usage:
  node server/scripts/shared-scheduled-mobile-audit.js [scenario]

Scenarios:
${Object.entries(SCENARIO_DEFINITIONS)
  .map(([name, description]) => `  - ${name}: ${description}`)
  .join("\n")}

Required environment:
  API_BASE_URL                     API base URL, defaults to ${DEFAULT_API_BASE_URL}
  MOBILE_AUDIT_ADMIN_SECRET        Non-production admin secret for scheduled phase controls
  MOBILE_OBSERVER_UID              Student UID used on the phone, or
  OBSERVER_ID_TOKENS_FILE          Token file containing the observer ID token

Identity loading:
  HELPER_STUDENT_ID_TOKENS_FILE    Optional helper student token file
  DRIVER_ID_TOKENS_FILE            Optional driver token file
  FIREBASE_WEB_API_KEY             Required only when minting tokens instead of using token files
  GOOGLE_APPLICATION_CREDENTIALS   Required only when minting tokens instead of using token files

Safety:
  The script refuses non-local/non-staging targets unless:
    SOAK_ALLOW_NON_STAGING=true
    SOAK_CONFIRM=RUN_SHARED_SCHEDULED_MOBILE_AUDIT

Helpful flags:
  AUTO_OBSERVER_ACTIONS=true       Script cancels the observer ride itself instead of waiting for phone input
  MOBILE_AUDIT_WAIT_TIMEOUT_MS     Poll timeout per state wait
  MOBILE_AUDIT_WAIT_INTERVAL_MS    Poll interval
  MOBILE_AUDIT_POST_ACCEPTANCE_COMPLETE_DELAY_MS
                                    Reserved for legacy fast-complete helpers; current interactive scenarios do not use it
  MOBILE_AUDIT_STRICT_UI_CONFIRM   Defaults to true for all supported scenarios
`);
}

function buildConfig() {
  const helpRequested =
    process.argv.includes("--help") || process.argv.includes("-h");
  if (helpRequested) {
    printUsage();
    process.exit(0);
  }
  const scenarioArg = process.argv[2]?.trim() || null;
  const scenario =
    asNonEmptyString(process.env.MOBILE_AUDIT_SCENARIO) ||
    scenarioArg ||
    "healthy_flow";
  return {
    runId: process.env.RUN_ID?.trim() || defaultRunId(),
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    waitTimeoutMs: positiveInteger(
      process.env.MOBILE_AUDIT_WAIT_TIMEOUT_MS,
      DEFAULT_WAIT_TIMEOUT_MS,
      10_000
    ),
    waitIntervalMs: positiveInteger(
      process.env.MOBILE_AUDIT_WAIT_INTERVAL_MS,
      DEFAULT_WAIT_INTERVAL_MS,
      500
    ),
    postAcceptanceCompleteDelayMs: positiveInteger(
      process.env.MOBILE_AUDIT_POST_ACCEPTANCE_COMPLETE_DELAY_MS,
      DEFAULT_POST_ACCEPTANCE_COMPLETE_DELAY_MS,
      500
    ),
    helperStudentCount: positiveInteger(
      process.env.HELPER_STUDENT_COUNT,
      DEFAULT_HELPER_STUDENT_COUNT,
      1
    ),
    driverCount: positiveInteger(
      process.env.DRIVER_COUNT,
      DEFAULT_DRIVER_COUNT,
      1
    ),
    observerUid: asNonEmptyString(process.env.MOBILE_OBSERVER_UID),
    observerTokenFile: asNonEmptyString(process.env.OBSERVER_ID_TOKENS_FILE),
    helperStudentTokenFile: asNonEmptyString(process.env.HELPER_STUDENT_ID_TOKENS_FILE),
    driverTokenFile: asNonEmptyString(process.env.DRIVER_ID_TOKENS_FILE),
    firebaseWebApiKey: asNonEmptyString(process.env.FIREBASE_WEB_API_KEY),
    adminSecret:
      asNonEmptyString(process.env.MOBILE_AUDIT_ADMIN_SECRET) ||
      asNonEmptyString(process.env.UNIRIDE_ADMIN_API_SECRET),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: asNonEmptyString(process.env.SOAK_CONFIRM) || "",
    autoObserverActions: booleanEnv(process.env.AUTO_OBSERVER_ACTIONS, false),
    strictUiConfirm: booleanEnv(
      process.env.MOBILE_AUDIT_STRICT_UI_CONFIRM,
      true
    ),
    scenario,
  };
}

function assertSafeConfig(config) {
  if (!SUPPORTED_SCENARIOS.has(config.scenario)) {
    abort(
      `Unsupported scenario "${config.scenario}". Supported: ${Array.from(
        SUPPORTED_SCENARIOS
      ).join(", ")}`
    );
  }
  if (!config.adminSecret) {
    abort("Set MOBILE_AUDIT_ADMIN_SECRET or UNIRIDE_ADMIN_API_SECRET.");
  }
  if (!config.observerTokenFile && !config.observerUid) {
    abort("Set MOBILE_OBSERVER_UID or OBSERVER_ID_TOKENS_FILE.");
  }
  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    abort(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }
  if (
    config.allowNonStaging &&
    config.requireConfirm !== "RUN_SHARED_SCHEDULED_MOBILE_AUDIT"
  ) {
    abort(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_SHARED_SCHEDULED_MOBILE_AUDIT."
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
    abort(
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
      abort(`Token file for ${role} must be an array or object with tokens/${role}s.`);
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
    abort(
      `Failed to exchange custom token for ${uid}: HTTP ${response.status} ${JSON.stringify(body)}`
    );
  }
  return body.idToken;
}

async function mintFirebaseTokenForUid({ uid, appRole, firebaseWebApiKey }) {
  if (!firebaseWebApiKey) {
    abort(
      "Minting Firebase ID tokens requires FIREBASE_WEB_API_KEY and GOOGLE_APPLICATION_CREDENTIALS."
    );
  }

  const auth = loadFirebaseAdmin();
  try {
    await auth.getUser(uid);
  } catch (error) {
    if (error?.code !== "auth/user-not-found") throw error;
    await auth.createUser({ uid, displayName: uid });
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
  return { uid, idToken };
}

async function loadObserverIdentity(config) {
  if (config.observerTokenFile) {
    const tokens = parseTokenFile(config.observerTokenFile, "observer");
    if (tokens.length === 0) abort("Observer token file is empty.");
    if (!config.observerUid) return tokens[0];
    const match = tokens.find((item) => item.uid === config.observerUid);
    return match ?? tokens[0];
  }

  return mintFirebaseTokenForUid({
    uid: config.observerUid,
    appRole: "student",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });
}

async function loadIdentityPool({
  role,
  count,
  tokenFile,
  uidPrefix,
  appRole,
  firebaseWebApiKey,
}) {
  if (tokenFile) {
    const tokens = parseTokenFile(tokenFile, role);
    if (tokens.length < count) {
      abort(`Need ${count} ${role} tokens, got ${tokens.length}.`);
    }
    return tokens.slice(0, count);
  }

  const tokens = [];
  for (let index = 0; index < count; index += 1) {
    const uid = `${uidPrefix}_${String(index + 1).padStart(3, "0")}`;
    tokens.push(
      await mintFirebaseTokenForUid({
        uid,
        appRole,
        firebaseWebApiKey,
      })
    );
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
    return {
      ok: response.ok,
      statusCode: response.status,
      body: parsed,
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: "error",
      body: { error: String(error) },
    };
  } finally {
    clearTimeout(timer);
  }
}

function extractRide(snapshotResponse) {
  const body = snapshotResponse?.body;
  if (!body || typeof body !== "object") return null;
  return body.ride && typeof body.ride === "object" ? body.ride : body;
}

function isSharedScheduledRide(ride) {
  return (
    ride &&
    ride.rideType === "shared" &&
    ride.scheduleType === "scheduled"
  );
}

async function waitFor(config, label, predicate) {
  const deadline = Date.now() + config.waitTimeoutMs;
  let lastDescription = "condition not met";
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result?.ok) {
      return result.value;
    }
    lastDescription = result?.reason || lastDescription;
    await sleep(config.waitIntervalMs);
  }
  abort(`Timed out waiting for ${label}: ${lastDescription}`);
}

async function fetchObserverCurrentOrLatestScheduled(config, observer) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: "/rides/current-or-latest-scheduled",
    token: observer.idToken,
  });
  return extractRide(response);
}

async function fetchObserverRideStatus(config, observer, rideId) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/ride-status/${encodeURIComponent(rideId)}`,
    token: observer.idToken,
  });
  if (!response.ok) {
    abort(`Failed to fetch ride status for ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return extractRide(response);
}

async function fetchScheduledNotificationAudit({
  config,
  rideId,
  studentId,
  eventType,
}) {
  const query = new URLSearchParams({
    rideId,
    studentId,
    eventType,
  });
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/admin/test/notifications/scheduled?${query.toString()}`,
    adminSecret: config.adminSecret,
  });
  if (!response.ok) {
    abort(
      `Failed to inspect scheduled notification ${eventType} for ${rideId}: ${JSON.stringify(response.body)}`
    );
  }
  return response.body;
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

function findDriverForRide(drivers, ride) {
  const rideDriverId = asNonEmptyString(ride?.driverId);
  if (!rideDriverId) return null;
  return drivers.find((driver) => driver.uid === rideDriverId) ?? null;
}

function isAcceptedOrLater(ride) {
  const status = (ride?.status ?? "").toString().trim().toLowerCase();
  return status === "accepted" || status === "picked_up" || status === "in_progress";
}

async function waitForObserverRide(config, observer, { allowTerminal = false } = {}) {
  logStep(
    allowTerminal
      ? "Attaching to the observer's latest shared scheduled ride, including terminal rides."
      : "Book a shared scheduled ride on the phone. The script will attach once the live ride appears."
  );
  return waitFor(config, "observer shared scheduled ride", async () => {
    const ride = await fetchObserverCurrentOrLatestScheduled(config, observer);
    if (!ride) {
      return { ok: false, reason: "observer has no scheduled ride yet" };
    }
    if (!isSharedScheduledRide(ride)) {
      return { ok: false, reason: "observer ride is not a shared scheduled ride" };
    }
    if (!allowTerminal && TERMINAL_STATUSES.has((ride.status ?? "").toLowerCase())) {
      return { ok: false, reason: "latest scheduled ride is already terminal" };
    }
    return { ok: true, value: ride };
  });
}

function assertRideMatches(ride, { status = null, detail = null, label }) {
  const actualStatus = (ride?.status ?? "").toString().trim();
  const actualDetail = (ride?.studentStatusDetail ?? "").toString().trim();
  if (status != null && actualStatus !== status) {
    abort(
      `${label} expected status=${status}, got ${formatSnapshotSummary(ride)}`
    );
  }
  if (detail != null && actualDetail !== detail) {
    abort(
      `${label} expected studentStatusDetail=${detail}, got ${formatSnapshotSummary(ride)}`
    );
  }
}

function buildHelperSharedRidePayload({ runId, helper, observerRide, index }) {
  return {
    id: `mobile_audit_${runId}_${index}_${randomUUID().slice(0, 8)}`,
    pickupId: observerRide.pickupId,
    pickupLat: observerRide.pickupLat,
    pickupLng: observerRide.pickupLng,
    pickupName: observerRide.pickupName,
    destinationId: observerRide.destinationId,
    destLat: observerRide.destLat,
    destLng: observerRide.destLng,
    destinationName: observerRide.destinationName,
    studentName: `Mobile Audit ${helper.uid}`,
    studentPhone: `+234809${String(index).padStart(7, "0")}`,
    scheduledTimeLabel: observerRide.scheduledTimeLabel,
    scheduleType: "scheduled",
    scheduledDate: observerRide.scheduledDate,
    scheduledDepartureAt: observerRide.scheduledDepartureAt,
    latestArrivalAt: observerRide.latestArrivalAt,
    dispatchAt: observerRide.dispatchAt,
    scheduleGroupKey: observerRide.scheduleGroupKey,
    rideType: "shared",
    seatCount: 1,
  };
}

async function fetchRideConfig(config) {
  const response = await fetchJson({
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

function buildBatchFullPolicy(configBody) {
  const sharedScheduledRide =
    configBody?.sharedScheduledRide && typeof configBody.sharedScheduledRide === "object"
      ? configBody.sharedScheduledRide
      : {};
  return {
    seatCapacity: positiveInteger(
      configBody?.sharedRideSeatCapacity ?? configBody?.sharedRide?.seatCapacity,
      5
    ),
    utcOffsetMinutes: Number.isFinite(Number(sharedScheduledRide.utcOffsetMinutes))
      ? Number(sharedScheduledRide.utcOffsetMinutes)
      : 60,
    startMinutes: positiveInteger(sharedScheduledRide.startMinutes, 6 * 60, 0),
    endMinutes: positiveInteger(sharedScheduledRide.endMinutes, 18 * 60, 0),
    intervalMinutes: positiveInteger(sharedScheduledRide.intervalMinutes, 20),
    bookingDaysAhead: positiveInteger(sharedScheduledRide.bookingDaysAhead, 1, 0),
    dispatchLeadMinutes: positiveInteger(sharedScheduledRide.dispatchLeadMinutes, 60),
    bookingCutoffBufferMinutes: positiveInteger(
      sharedScheduledRide.bookingCutoffBufferMinutes,
      5,
      0
    ),
    latestArrivalWindowMinutes: positiveInteger(
      sharedScheduledRide.latestArrivalWindowMinutes,
      40
    ),
    maxDriversPerDeparture: positiveInteger(
      sharedScheduledRide.maxDriversPerDeparture ?? sharedScheduledRide.maxDriversPerBatch,
      10
    ),
  };
}

function buildBatchFullScheduledSlot(policy) {
  const intervalMinutes = Math.max(1, policy.intervalMinutes);
  const offsetMs = policy.utcOffsetMinutes * 60_000;
  const now = Date.now();
  const earliest = new Date(
    now +
      (policy.dispatchLeadMinutes + policy.bookingCutoffBufferMinutes + 10) * 60_000 +
      offsetMs
  );
  const minutesNow = earliest.getUTCHours() * 60 + earliest.getUTCMinutes();
  const dayAnchorUtc = Date.UTC(
    earliest.getUTCFullYear(),
    earliest.getUTCMonth(),
    earliest.getUTCDate()
  );

  for (let dayOffset = 0; dayOffset <= policy.bookingDaysAhead; dayOffset += 1) {
    const startMinutes =
      dayOffset === 0 ? Math.max(policy.startMinutes, minutesNow) : policy.startMinutes;
    const slotMinutes = Math.ceil(startMinutes / intervalMinutes) * intervalMinutes;
    if (slotMinutes > policy.endMinutes) {
      continue;
    }
    const departureLocalMs = dayAnchorUtc + dayOffset * 86_400_000 + slotMinutes * 60_000;
    const departureUtcMs = departureLocalMs - offsetMs;
    const scheduledDate = new Date(departureLocalMs).toISOString().slice(0, 10);
    const hour24 = Math.floor(slotMinutes / 60);
    const minute = slotMinutes % 60;
    return {
      scheduledDate,
      scheduledTimeLabel: formatScheduleTimeLabel(hour24, minute),
      scheduledDepartureAt: departureUtcMs,
      dispatchAt: departureUtcMs - policy.dispatchLeadMinutes * 60_000,
      latestArrivalAt: departureUtcMs + policy.latestArrivalWindowMinutes * 60_000,
    };
  }

  abort("Could not find a valid future shared scheduled departure slot from live ride config.");
}

function buildBatchFullSyntheticRoute(index) {
  const baseLat = 11.82 + index * 0.001;
  const baseLng = 13.12 + index * 0.001;
  return {
    pickupId: `mobile_audit_batch_full_pickup_${index}`,
    pickupLat: baseLat,
    pickupLng: baseLng,
    pickupName: `Batch Full Pickup ${index}`,
    destinationId: `mobile_audit_batch_full_destination_${index}`,
    destLat: baseLat + 0.01,
    destLng: baseLng + 0.01,
    destinationName: `Batch Full Destination ${index}`,
  };
}

function buildBatchFullRidePayload({
  runId,
  helper,
  route,
  schedule,
  seatCount,
  index,
}) {
  return {
    id: `mobile_audit_batch_full_${runId}_${index}_${randomUUID().slice(0, 8)}`,
    pickupId: route.pickupId,
    pickupLat: route.pickupLat,
    pickupLng: route.pickupLng,
    pickupName: route.pickupName,
    destinationId: route.destinationId,
    destLat: route.destLat,
    destLng: route.destLng,
    destinationName: route.destinationName,
    studentName: `Mobile Audit ${helper.uid}`,
    studentPhone: `+234818${String(index).padStart(7, "0")}`,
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

function parseBatchFullAlternatives(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.alternatives)) {
    return [];
  }
  return body.alternatives.filter(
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

async function createBatchFullOccupancy(ctx) {
  const configBody = await fetchRideConfig(ctx.config);
  const policy = buildBatchFullPolicy(configBody);
  const requiredHelpers = policy.maxDriversPerDeparture;
  const attemptedSchedules = new Set();

  if (ctx.helpers.length < requiredHelpers) {
    abort(
      `batch_full needs ${requiredHelpers} helper student identity/identities because maxDriversPerDeparture=${policy.maxDriversPerDeparture}, but only ${ctx.helpers.length} were loaded.`
    );
  }

  let schedule = buildBatchFullScheduledSlot(policy);
  while (true) {
    const scheduleKey = `${schedule.scheduledDate} ${schedule.scheduledTimeLabel}`;
    if (attemptedSchedules.has(scheduleKey)) {
      abort(`batch_full got stuck retrying the same departure slot (${scheduleKey}).`);
    }
    attemptedSchedules.add(scheduleKey);

    logStep(
      `Creating ${requiredHelpers} full helper batch(es) for ${schedule.scheduledDate} ${schedule.scheduledTimeLabel}.`
    );

    let switchedSchedule = false;
    for (let index = 0; index < requiredHelpers; index += 1) {
      const helper = ctx.helpers[index];
      const route =
        index === 0 ? BATCH_FULL_TARGET_ROUTE : buildBatchFullSyntheticRoute(index);
      const payload = buildBatchFullRidePayload({
        runId: ctx.config.runId,
        helper,
        route,
        schedule,
        seatCount: policy.seatCapacity,
        index,
      });
      const response = await createHelperSharedRide(ctx.config, helper, payload);
      if (response.ok) {
        continue;
      }

      const alternatives = parseBatchFullAlternatives(response.body);
      const nextAlternative = alternatives.find((item) => {
        const key = `${item.scheduledDate} ${item.scheduledTimeLabel}`;
        return !attemptedSchedules.has(key);
      });
      if (index === 0 && response.body?.code === "SCHEDULED_BATCH_FULL" && nextAlternative) {
        logStep(
          `Initial batch_full slot ${scheduleKey} was rejected by the backend; retrying with ${nextAlternative.scheduledDate} ${nextAlternative.scheduledTimeLabel}.`
        );
        schedule = {
          scheduledDate: nextAlternative.scheduledDate,
          scheduledTimeLabel: nextAlternative.scheduledTimeLabel,
          scheduledDepartureAt: Number(nextAlternative.scheduledDepartureAt),
          latestArrivalAt: Number(nextAlternative.latestArrivalAt),
          dispatchAt: Number(nextAlternative.dispatchAt),
        };
        switchedSchedule = true;
        break;
      }

      if (response.body?.code === "SCHEDULED_BATCH_FULL") {
        logStep(
          `Departure ${scheduleKey} became full after creating ${index} helper batch(es); using this slot for the phone batch_full check.`
        );
        return {
          policy,
          schedule,
          route: BATCH_FULL_TARGET_ROUTE,
        };
      }

      abort(`Failed to create batch_full occupancy ride: ${JSON.stringify(response.body)}`);
    }

    if (switchedSchedule) {
      continue;
    }

    return {
      policy,
      schedule,
      route: BATCH_FULL_TARGET_ROUTE,
    };
  }
}

async function createHelperSharedRide(config, helper, payload) {
  return fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/ride-requests",
    token: helper.idToken,
    body: payload,
  });
}

async function fillObserverPool(config, helpers, observer, rideId) {
  let ride = await fetchObserverRideStatus(config, observer, rideId);
  const seatCapacity = Number(ride?.seatCapacity ?? 0);
  const currentSeats = Number(ride?.seatCount ?? 0);
  const remainingSeats = Math.max(0, seatCapacity - currentSeats);

  if (remainingSeats === 0) {
    logStep(`Observer ride is already full. ${formatSnapshotSummary(ride)}`);
    return ride;
  }

  if (helpers.length < remainingSeats) {
    abort(
      `Observer ride needs ${remainingSeats} helper seat(s), but only ${helpers.length} helper identity/identities were loaded.`
    );
  }

  logStep(`Filling observer pool with ${remainingSeats} helper seat(s).`);
  for (let index = 0; index < remainingSeats; index += 1) {
    const helper = helpers[index];
    const payload = buildHelperSharedRidePayload({
      runId: config.runId,
      helper,
      observerRide: ride,
      index,
    });
    const response = await createHelperSharedRide(config, helper, payload);
    if (!response.ok) {
      abort(`Failed to create helper shared ride: ${JSON.stringify(response.body)}`);
    }
  }

  ride = await waitFor(config, "observer pool fill", async () => {
    const latest = await fetchObserverRideStatus(config, observer, rideId);
    if ((latest.status ?? "") !== "scheduled_confirmed") {
      return {
        ok: false,
        reason: `observer ride not confirmed yet (${formatSnapshotSummary(latest)})`,
      };
    }
    return { ok: true, value: latest };
  });

  logStep(`Observer pool filled. ${formatSnapshotSummary(ride)}`);
  return ride;
}

function driverCoordinates(index) {
  const baseLat = 11.811501437064111;
  const baseLng = 13.204300494794253;
  return {
    lat: baseLat + (index * 0.0002),
    lng: baseLng + (index * 0.0002),
  };
}

async function postDriverLocation(config, driver, index) {
  const coords = driverCoordinates(index);
  const sampledAtMs = Date.now();
  const response = await fetchJson({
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
  if (!response.ok) {
    abort(`Failed to post driver location for ${driver.uid}: ${JSON.stringify(response.body)}`);
  }
}

async function acceptRideAsDriver(config, driver, rideId, index) {
  const coords = driverCoordinates(index);
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/accept-ride",
    token: driver.idToken,
    body: {
      rideId,
      driverId: driver.uid,
      driverName: `Audit Driver ${index + 1}`,
      driverPhone: `+234807${String(index + 1).padStart(7, "0")}`,
      vehicleInfo: `Audit Vehicle ${index + 1}`,
      driverLat: coords.lat,
      driverLng: coords.lng,
      driverSampledAtMs: Date.now(),
    },
  });
  if (!response.ok) {
    abort(`Failed to accept ride ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return response.body;
}

async function updateRideStatusAsDriver(config, driver, rideId, status) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/ride-status-update",
    token: driver.idToken,
    body: {
      rideId,
      driverId: driver.uid,
      status,
    },
  });
  if (!response.ok) {
    abort(`Failed to set ride ${rideId} status=${status}: ${JSON.stringify(response.body)}`);
  }
}

async function cancelObserverRide(config, observer, rideId) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: `/rides/${encodeURIComponent(rideId)}/cancel-shared-seat`,
    token: observer.idToken,
  });
  if (!response.ok) {
    abort(`Failed to cancel observer ride ${rideId}: ${JSON.stringify(response.body)}`);
  }
}

async function applyScheduledPhase(config, rideId, phase) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: `/admin/test/rides/${encodeURIComponent(rideId)}/scheduled-phase`,
    adminSecret: config.adminSecret,
    body: { phase },
  });
  if (!response.ok) {
    abort(`Failed to apply phase ${phase} to ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return response.body?.ride ?? null;
}

async function waitForRideSnapshot(config, observer, rideId, predicate, label) {
  return waitFor(config, label, async () => {
    const ride = await fetchObserverRideStatus(config, observer, rideId);
    if (!predicate(ride)) {
      return { ok: false, reason: formatSnapshotSummary(ride) };
    }
    return { ok: true, value: ride };
  });
}

async function completeRideAfterAcceptance(ctx, rideId) {
  let ride = await fetchObserverRideStatus(ctx.config, ctx.observer, rideId);
  const driver = findDriverForRide(ctx.drivers, ride);
  if (!driver) {
    abort(
      `Ride ${rideId} is assigned to driver ${ride.driverId ?? "unknown"}, but that driver is not available in the loaded driver identities.`
    );
  }

  if (ride.status === "accepted") {
    logStep(
      `Ride accepted. Waiting ${ctx.config.postAcceptanceCompleteDelayMs}ms before completing the trip states.`
    );
    await sleep(ctx.config.postAcceptanceCompleteDelayMs);
    await updateRideStatusAsDriver(ctx.config, driver, rideId, "picked_up");
    ride = await waitForRideSnapshot(
      ctx.config,
      ctx.observer,
      rideId,
      (item) => item.status === "picked_up",
      "picked up state"
    );
    logStep(`Ride picked up. ${formatSnapshotSummary(ride)}`);
  }

  if (ride.status === "picked_up") {
    await sleep(1_000);
    await updateRideStatusAsDriver(ctx.config, driver, rideId, "in_progress");
    ride = await waitForRideSnapshot(
      ctx.config,
      ctx.observer,
      rideId,
      (item) => item.status === "in_progress",
      "in progress state"
    );
    logStep(`Ride in progress. ${formatSnapshotSummary(ride)}`);
  }

  if (ride.status === "in_progress") {
    await sleep(1_000);
    await updateRideStatusAsDriver(ctx.config, driver, rideId, "completed");
    ride = await waitForRideSnapshot(
      ctx.config,
      ctx.observer,
      rideId,
      (item) => item.status === "completed",
      "completed state"
    );
    logStep(`Healthy flow completed. ${formatSnapshotSummary(ride)}`);
  }

  return ride;
}

async function promptObserverAction(message) {
  logStep(message);
  return new Promise((resolve) => {
    process.stdout.write("[mobile-audit] Press Enter after completing the action on the phone.\n");
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
  });
}

async function promptPhoneBackgroundForNotification(title, body) {
  logBlock("PREPARE PHONE FOR PUSH", [
    "Send the UniRide app to the background now. Keep the phone unlocked.",
    `Expected notification title: ${title}`,
    `Expected notification body: ${body}`,
    "Press Enter after the app is backgrounded and ready to receive the push.",
  ]);
  return new Promise((resolve) => {
    process.stdout.write("[mobile-audit] Press Enter when the phone is ready.\n");
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
  });
}

async function promptNotificationReceivedAndTapped({
  eventType,
  title,
  body,
  audit,
}) {
  logBlock(`NOTIFICATION: ${eventType}`, [
    `Expected push title: ${title}`,
    `Expected push body: ${body}`,
    `Expected Android channel: ${audit.expectedChannelId ?? "unknown"}`,
    `Registered observer tokens: ${audit.registeredTokenCount ?? 0}`,
    `Delivery attempt status: ${audit.attempt?.status ?? "missing"}`,
    "Confirm the notification arrived on the device, then tap it to reopen UniRide.",
  ]);
  return new Promise((resolve) => {
    process.stdout.write(
      "[mobile-audit] Press Enter after the notification was received and tapped.\n"
    );
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
  });
}

async function waitForScheduledNotificationSent({
  config,
  observer,
  rideId,
  eventType,
}) {
  return waitFor(config, `${eventType} notification delivery`, async () => {
    const audit = await fetchScheduledNotificationAudit({
      config,
      rideId,
      studentId: observer.uid,
      eventType,
    });

    const tokenCount = Number(audit?.registeredTokenCount ?? 0);
    if (tokenCount < 1) {
      return {
        ok: false,
        reason: "observer has no registered FCM tokens",
      };
    }

    const status = (audit?.attempt?.status ?? "").toString().trim().toLowerCase();
    if (status === "sent") {
      return { ok: true, value: audit };
    }
    if (status === "failed") {
      abort(
        `Scheduled notification ${eventType} failed permanently: ${audit?.attempt?.lastErrorCode ?? "unknown"} ${audit?.attempt?.lastError ?? ""}`.trim()
      );
    }

    return {
      ok: false,
      reason:
        audit?.attempt == null
          ? "notification attempt has not been created yet"
          : `notification attempt status=${status || "unknown"}`,
    };
  });
}

async function runScheduledNotificationStep(ctx, {
  rideId,
  eventType,
  advance,
  waitForSnapshotPredicate,
  waitLabel,
  checkpointTitle,
  expectedUi,
}) {
  const spec = getScheduledRideNotificationSpec(eventType);
  if (!spec) {
    abort(`Missing scheduled notification spec for ${eventType}.`);
  }

  await promptPhoneBackgroundForNotification(spec.title, spec.body);
  await advance();

  const ride = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    rideId,
    waitForSnapshotPredicate,
    waitLabel
  );
  const audit = await waitForScheduledNotificationSent({
    config: ctx.config,
    observer: ctx.observer,
    rideId,
    eventType,
  });

  await promptNotificationReceivedAndTapped({
    eventType,
    title: spec.title,
    body: spec.body,
    audit,
  });
  await confirmUiCheckpoint(ctx, {
    title: checkpointTitle,
    backend: ride,
    expectedUi,
  });
  return ride;
}

async function runUiCheckpointStep(ctx, {
  rideId,
  advance,
  waitForSnapshotPredicate,
  waitLabel,
  checkpointTitle,
  expectedUi,
  expectationLabel = "Expected phone UI:",
}) {
  await advance();
  const ride = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    rideId,
    waitForSnapshotPredicate,
    waitLabel
  );
  await confirmUiCheckpoint(ctx, {
    title: checkpointTitle,
    backend: ride,
    expectedUi,
    expectationLabel,
  });
  return ride;
}

async function confirmUiCheckpoint(
  ctx,
  { title, backend = null, expectedUi = [], expectationLabel = "Expected phone UI:" }
) {
  const lines = [];
  if (backend) {
    lines.push(`Backend: ${formatSnapshotSummary(backend)}`);
  }
  if (expectedUi.length > 0) {
    lines.push(expectationLabel);
    lines.push(...expectedUi.map((line) => `- ${line}`));
  }
  logBlock(`CHECKPOINT: ${title}`, lines);

  if (!ctx.config.strictUiConfirm) {
    return;
  }

  await new Promise((resolve) => {
    process.stdout.write(
      "[mobile-audit] Press Enter once the phone matches this checkpoint.\n"
    );
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.pause();
      resolve();
    });
  });
}

const WALKTHROUGH_UI = {
  seatReserved: [
    "App bar says Building your shared ride.",
    "Lifecycle card says Building your shared ride.",
    "Message says we're matching students going the same route and the student's seat is reserved.",
    "Ride progress card highlights Matching riders.",
    "Shared ride seats card shows the live reserved-seat count.",
    "Ride summary card is visible with pickup, destination, departure, ride type, and seats.",
    "No driver details card is visible.",
    "No backend labels such as waiting_for_match or scheduled_dispatching are visible.",
  ],
  driverAssignmentPending: [
    "App bar says Schedule Confirmed.",
    "Lifecycle status is Driver assignment pending.",
    "Message says the driver will be assigned before pickup and you will be notified once a driver accepts.",
    "Ride progress card highlights Driver assignment.",
    "Ride summary remains visible.",
    "No driver details card is visible.",
  ],
  assigningDriver: [
    "App bar says Assigning your driver.",
    "Lifecycle status is Assigning your driver.",
    "Message says we're assigning a driver and the student should keep getting ready.",
    "Ride progress card highlights Driver assignment.",
    "No driver details card is visible yet.",
    "No backend search/dispatch labels are visible.",
  ],
  driverAssigned: [
    "App bar says Driver Assigned.",
    "Lifecycle headline says Driver Assigned.",
    "Ride progress card highlights Driver assigned.",
    "Driver details card is visible.",
    "Fare and payment card is visible.",
    "Call Driver button is visible when a phone number is present.",
    "Message tells the student to be at pickup on or before the scheduled time.",
  ],
  pickup20m: [
    "App bar says Pickup is almost time.",
    "Lifecycle status chip says 30 minutes to pickup.",
    "Lifecycle headline says Pickup is almost time.",
    "Message says Please head to your pickup point now.",
    "Ride progress card highlights Pickup.",
    "Driver details and fare/payment cards remain visible.",
  ],
  pickup10m: [
    "App bar says Pickup in 10 minutes.",
    "Lifecycle status chip says 10 minutes to pickup.",
    "Lifecycle headline says Pickup is almost time.",
    "Message says Please head to your pickup point now.",
    "Ride progress card highlights Pickup.",
    "Driver details and fare/payment cards remain visible.",
  ],
  graceWindow: [
    "App bar says Departure time reached.",
    "Lifecycle status chip says Departure time reached.",
    "Lifecycle headline says Departure time reached.",
    "Message says the driver will wait 5 more minutes and the student should get to pickup immediately.",
    "Grace time left card with a live countdown is visible.",
    "Driver details and fare/payment cards remain visible.",
    "Cancel Ride is not visible.",
  ],
  rideActive: [
    "App bar says Ride active.",
    "Lifecycle status chip says Ride active.",
    "Lifecycle headline says Ride active.",
    "Message says Your ride is now in progress.",
    "Ride progress card highlights Ride active.",
    "Driver details and fare/payment cards remain visible.",
    "Cancel action is not visible.",
  ],
  rideCompleted: [
    "App bar says Ride completed.",
    "Lifecycle status chip says Ride completed.",
    "Lifecycle headline says Ride completed.",
    "Message says Your ride has been completed and tells the student to review fare/payment below.",
    "Ride progress card marks Completed as current.",
    "Fare card title is Fare to be paid when payment is still pending.",
    "Pay action is visible if payment is not complete.",
  ],
  matchingFailed: [
    "App bar says Could not match ride.",
    "Lifecycle status says Matching issue.",
    "Lifecycle headline says We could not match this ride.",
    "Message says we couldn't find enough riders for this shared trip and to review the next steps below.",
    "Recovery card titled What to do next is visible.",
    "No driver details or fare/payment cards are visible.",
    "Cancel Ride is visible if cancellation is still allowed.",
    "Other available times appear if the backend returned alternatives.",
  ],
  driverAssignmentFailed: [
    "App bar says No driver found yet.",
    "Lifecycle status says Driver issue.",
    "Lifecycle headline says No driver found yet.",
    "Message says we couldn't find a driver for this scheduled ride yet and to review the next steps below.",
    "Recovery card titled What to do next is visible.",
    "No driver details or fare/payment cards are visible.",
    "Cancel Ride is visible if cancellation is still allowed.",
    "Other available times appear if the backend returned alternatives.",
  ],
  batchFull: [
    "A dialog title says the requested time is full.",
    "The dialog message says Choose another available time.",
    "Alternative departure times are listed when the backend returned them.",
    "Each alternative row has a Use this time action.",
    "A Keep Current Time action is visible.",
    "The scheduled ride status screen does not open for this rejected booking attempt.",
  ],
  missedRide: [
    "App bar says Ride missed.",
    "Lifecycle status says Ride missed.",
    "Lifecycle headline says Ride missed.",
    "Message says the driver's waiting window ended before pickup was confirmed and to book another ride if needed.",
    "Driver details may remain visible if they were available before the missed transition.",
    "Fare/payment details appear only when payment data exists.",
    "No Cancel Ride action is visible.",
  ],
};

function cancellationOutcomeUi(config) {
  return [
    ...(config.autoObserverActions
      ? [
          "No manual cancel dialog is expected because the script cancelled the ride through the API.",
        ]
      : [
          "A Cancel ride confirmation dialog appeared before you confirmed the cancellation.",
        ]),
    "No push notification is expected for this self-cancel path.",
    "After cancellation completes, the scheduled ride status flow closes instead of staying open on this ride.",
    "The app returns to the previous surface and this ride is no longer active for the observer.",
  ];
}

async function runHealthyFlow(ctx) {
  await runWalkthroughHappyPath(ctx);
}

async function runWalkthroughHappyPath(ctx) {
  let ride = await waitForObserverRide(ctx.config, ctx.observer);
  assertRideMatches(ride, {
    status: "waiting_for_match",
    detail: "seat_reserved",
    label: "seat reserved checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Building Your Shared Ride",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.seatReserved,
  });

  ride = await fillObserverPool(ctx.config, ctx.helpers, ctx.observer, ride.id);
  assertRideMatches(ride, {
    status: "scheduled_confirmed",
    detail: "driver_assignment_pending",
    label: "driver assignment pending checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Driver Assignment Pending",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.driverAssignmentPending,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "dispatch_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "scheduled_dispatching" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "assigning driver state",
    checkpointTitle: "Assigning Your Driver",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "driver_search_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "driver search live state",
    checkpointTitle: "Driver Search Live",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    advance: async () => {
      await postDriverLocation(ctx.config, ctx.drivers[0], 0);
      await acceptRideAsDriver(ctx.config, ctx.drivers[0], ride.id, 0);
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "driver_assigned",
    waitLabel: "driver assigned state",
    checkpointTitle: "Driver Assigned",
    expectedUi: WALKTHROUGH_UI.driverAssigned,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "pickup_approaching_20m");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "pickup_approaching_20m",
    waitLabel: "pickup approaching 20m state",
    checkpointTitle: "Pickup Approaching 20m",
    expectedUi: WALKTHROUGH_UI.pickup20m,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "pickup_approaching_10m");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "pickup_approaching_10m",
    waitLabel: "pickup approaching 10m state",
    checkpointTitle: "Pickup Approaching 10m",
    expectedUi: WALKTHROUGH_UI.pickup10m,
  });

  await updateRideStatusAsDriver(ctx.config, ctx.drivers[0], ride.id, "picked_up");
  ride = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    ride.id,
    (item) =>
      item.status === "picked_up" &&
      item.studentStatusDetail === "ride_active",
    "ride active picked-up state"
  );
  await confirmUiCheckpoint(ctx, {
    title: "Ride Active",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.rideActive,
  });

  await updateRideStatusAsDriver(ctx.config, ctx.drivers[0], ride.id, "in_progress");
  ride = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    ride.id,
    (item) =>
      item.status === "in_progress" &&
      item.studentStatusDetail === "ride_active",
    "ride active in-progress state"
  );
  logStep(`Ride is in progress. ${formatSnapshotSummary(ride)}`);

  await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED,
    advance: async () => {
      await updateRideStatusAsDriver(ctx.config, ctx.drivers[0], ride.id, "completed");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "completed" &&
      item.studentStatusDetail === "ride_completed",
    waitLabel: "ride completed state",
    checkpointTitle: "Ride Completed",
    expectedUi: WALKTHROUGH_UI.rideCompleted,
  });

  logStep("Full happy-path walkthrough finished.");
}

async function runWalkthroughNotificationsHappyPath(ctx) {
  logStep(
    "walkthrough_notifications_happy_path now aliases the full interactive happy-path walkthrough."
  );
  await runWalkthroughHappyPath(ctx);
}

async function runMatchingFailed(ctx) {
  let ride = await waitForObserverRide(ctx.config, ctx.observer);
  assertRideMatches(ride, {
    status: "waiting_for_match",
    detail: "seat_reserved",
    label: "seat reserved checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Building Your Shared Ride",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.seatReserved,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "matching_failed");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting_for_match" &&
      item.studentStatusDetail === "matching_failed",
    waitLabel: "matching failed state",
    checkpointTitle: "Matching Failed",
    expectedUi: WALKTHROUGH_UI.matchingFailed,
  });

  logStep(`Matching-failed walkthrough finished. ${formatSnapshotSummary(ride)}`);
}

async function runDriverAssignmentFailed(ctx) {
  let ride = await waitForObserverRide(ctx.config, ctx.observer);
  assertRideMatches(ride, {
    status: "waiting_for_match",
    detail: "seat_reserved",
    label: "seat reserved checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Building Your Shared Ride",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.seatReserved,
  });

  ride = await fillObserverPool(ctx.config, ctx.helpers, ctx.observer, ride.id);
  assertRideMatches(ride, {
    status: "scheduled_confirmed",
    detail: "driver_assignment_pending",
    label: "driver assignment pending checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Driver Assignment Pending",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.driverAssignmentPending,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "dispatch_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "scheduled_dispatching" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "dispatch opened state",
    checkpointTitle: "Assigning Your Driver",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "driver_search_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "driver search opened state",
    checkpointTitle: "Driver Search Live",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "driver_assignment_failed");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting" &&
      item.studentStatusDetail === "driver_assignment_failed",
    waitLabel: "driver assignment failed state",
    checkpointTitle: "Driver Assignment Failed",
    expectedUi: WALKTHROUGH_UI.driverAssignmentFailed,
  });

  logStep(`Driver-assignment-failed walkthrough finished. ${formatSnapshotSummary(ride)}`);
}

async function runGraceMissed(ctx) {
  let ride = await waitForObserverRide(ctx.config, ctx.observer);
  assertRideMatches(ride, {
    status: "waiting_for_match",
    detail: "seat_reserved",
    label: "seat reserved checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Building Your Shared Ride",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.seatReserved,
  });

  ride = await fillObserverPool(ctx.config, ctx.helpers, ctx.observer, ride.id);
  assertRideMatches(ride, {
    status: "scheduled_confirmed",
    detail: "driver_assignment_pending",
    label: "driver assignment pending checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Driver Assignment Pending",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.driverAssignmentPending,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "dispatch_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "scheduled_dispatching" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "dispatch opened state",
    checkpointTitle: "Assigning Your Driver",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "driver_search_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "driver search opened state",
    checkpointTitle: "Driver Search Live",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    advance: async () => {
      await postDriverLocation(ctx.config, ctx.drivers[0], 0);
      await acceptRideAsDriver(ctx.config, ctx.drivers[0], ride.id, 0);
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "driver_assigned",
    waitLabel: "driver assigned state",
    checkpointTitle: "Driver Assigned",
    expectedUi: WALKTHROUGH_UI.driverAssigned,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "pickup_approaching_20m");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "pickup_approaching_20m",
    waitLabel: "pickup approaching 20m state",
    checkpointTitle: "Pickup Approaching 20m",
    expectedUi: WALKTHROUGH_UI.pickup20m,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "pickup_approaching_10m");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "pickup_approaching_10m",
    waitLabel: "pickup approaching 10m state",
    checkpointTitle: "Pickup Approaching 10m",
    expectedUi: WALKTHROUGH_UI.pickup10m,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.GRACE_WINDOW_STARTED,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "grace_window_started");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "accepted" &&
      item.studentStatusDetail === "grace_window",
    waitLabel: "grace window state",
    checkpointTitle: "Departure Time Reached",
    expectedUi: WALKTHROUGH_UI.graceWindow,
  });

  ride = await runScheduledNotificationStep(ctx, {
    rideId: ride.id,
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MISSED,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "missed_ride");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "missed" &&
      item.studentStatusDetail === "missed_ride",
    waitLabel: "missed ride state",
    checkpointTitle: "Ride Missed",
    expectedUi: WALKTHROUGH_UI.missedRide,
  });

  logStep(`Grace-and-missed walkthrough finished. ${formatSnapshotSummary(ride)}`);
}

async function runBatchFull(ctx) {
  const occupancy = await createBatchFullOccupancy(ctx);
  logBlock("BATCH FULL READY", [
    `target route=${occupancy.route.pickupName} -> ${occupancy.route.destinationName}`,
    `departure=${occupancy.schedule.scheduledDate} ${occupancy.schedule.scheduledTimeLabel}`,
    `seatCapacity=${occupancy.policy.seatCapacity}`,
    `departureFleetLimit=${occupancy.policy.maxDriversPerDeparture}`,
    "On the phone, try to schedule the same route and departure time now.",
  ]);
  await confirmUiCheckpoint(ctx, {
    title: "Batch Full Booking Attempt",
    backend: {
      id: "not_created",
      status: "scheduled_batch_full_expected",
      studentStatusDetail: "booking_rejected_before_ride_creation",
      scheduledDate: occupancy.schedule.scheduledDate,
      scheduledTimeLabel: occupancy.schedule.scheduledTimeLabel,
      pickupName: occupancy.route.pickupName,
      destinationName: occupancy.route.destinationName,
      seatCount: occupancy.policy.seatCapacity,
      seatCapacity: occupancy.policy.seatCapacity,
      driverName: null,
    },
    expectationLabel: "Expected phone UI after you tap Schedule Ride:",
    expectedUi: WALKTHROUGH_UI.batchFull,
  });
  logStep("batch_full scenario finished after pre-occupying the target departure.");
}

async function runObserverCancelBeforeDispatch(ctx) {
  const ride = await waitForObserverRide(ctx.config, ctx.observer);
  logStep(`Attached observer ride. ${formatSnapshotSummary(ride)}`);
  if (
    ride.status === "waiting_for_match" &&
    ride.studentStatusDetail === "seat_reserved"
  ) {
    await confirmUiCheckpoint(ctx, {
      title: "Building Your Shared Ride",
      backend: ride,
      expectedUi: WALKTHROUGH_UI.seatReserved,
    });
  } else if (
    ride.status === "scheduled_confirmed" &&
    ride.studentStatusDetail === "driver_assignment_pending"
  ) {
    await confirmUiCheckpoint(ctx, {
      title: "Driver Assignment Pending",
      backend: ride,
      expectedUi: WALKTHROUGH_UI.driverAssignmentPending,
    });
  } else {
    abort(
      `observer_cancel_before_dispatch expects waiting_for_match/seat_reserved or scheduled_confirmed/driver_assignment_pending, got ${formatSnapshotSummary(ride)}`
    );
  }
  if (ctx.config.autoObserverActions) {
    await cancelObserverRide(ctx.config, ctx.observer, ride.id);
  } else {
    await promptObserverAction(
      "Cancel the ride on the phone now. Stay on the scheduled status screen and confirm the prompt."
    );
  }
  const cancelled = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    ride.id,
    (item) => item.status === "cancelled",
    "observer cancellation before dispatch"
  );
  await confirmUiCheckpoint(ctx, {
    title: "Observer Cancellation Before Dispatch",
    backend: cancelled,
    expectationLabel: "Expected phone behavior:",
    expectedUi: cancellationOutcomeUi(ctx.config),
  });
  logStep(`Observer cancellation before dispatch finished. ${formatSnapshotSummary(cancelled)}`);
}

async function runObserverCancelAfterDispatch(ctx) {
  let ride = await waitForObserverRide(ctx.config, ctx.observer);
  logStep(`Attached observer ride. ${formatSnapshotSummary(ride)}`);
  assertRideMatches(ride, {
    status: "waiting_for_match",
    detail: "seat_reserved",
    label: "seat reserved checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Building Your Shared Ride",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.seatReserved,
  });

  ride = await fillObserverPool(ctx.config, ctx.helpers, ctx.observer, ride.id);
  assertRideMatches(ride, {
    status: "scheduled_confirmed",
    detail: "driver_assignment_pending",
    label: "driver assignment pending checkpoint",
  });
  await confirmUiCheckpoint(ctx, {
    title: "Driver Assignment Pending",
    backend: ride,
    expectedUi: WALKTHROUGH_UI.driverAssignmentPending,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "dispatch_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "scheduled_dispatching" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "dispatch opened state",
    checkpointTitle: "Assigning Your Driver",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  ride = await runUiCheckpointStep(ctx, {
    rideId: ride.id,
    advance: async () => {
      await applyScheduledPhase(ctx.config, ride.id, "driver_search_opened");
    },
    waitForSnapshotPredicate: (item) =>
      item.status === "waiting" &&
      item.studentStatusDetail === "assigning_driver",
    waitLabel: "driver search opened state",
    checkpointTitle: "Driver Search Live",
    expectedUi: WALKTHROUGH_UI.assigningDriver,
  });

  if (ctx.config.autoObserverActions) {
    await cancelObserverRide(ctx.config, ctx.observer, ride.id);
  } else {
    await promptObserverAction(
      "Cancel the ride on the phone now after dispatch has opened."
    );
  }
  const cancelled = await waitForRideSnapshot(
    ctx.config,
    ctx.observer,
    ride.id,
    (item) => item.status === "cancelled",
    "observer cancellation after dispatch"
  );
  await confirmUiCheckpoint(ctx, {
    title: "Observer Cancellation After Dispatch",
    backend: cancelled,
    expectationLabel: "Expected phone behavior:",
    expectedUi: cancellationOutcomeUi(ctx.config),
  });
  logStep(`Observer cancellation after dispatch finished. ${formatSnapshotSummary(cancelled)}`);
}

async function runInspectCurrent(ctx) {
  const ride = await waitForObserverRide(ctx.config, ctx.observer, {
    allowTerminal: true,
  });
  logBlock("CURRENT OBSERVER SCHEDULED RIDE", [
    formatSnapshotSummary(ride),
    `stateVersion=${ride.stateVersion ?? ride.rideStateVersion ?? "null"}`,
    `updatedAt=${ride.updatedAt ?? "null"}`,
    `matchingStatus=${ride.matchingStatus ?? "null"}`,
    `driverName=${ride.driverName ?? "null"}`,
    `driverPhone=${ride.driverPhone ?? "null"}`,
    `vehicleInfo=${ride.vehicleInfo ?? "null"}`,
  ]);

  if (TERMINAL_STATUSES.has((ride.status ?? "").toLowerCase())) {
    logStep(
      "Backend says this scheduled ride is terminal. If the phone still shows an active state, rebuild/restart the app and use pull-to-refresh on the scheduled status screen."
    );
  }

  await confirmUiCheckpoint(ctx, {
    title: "Backend vs Phone Comparison",
    backend: ride,
    expectationLabel: "Expected phone behavior:",
    expectedUi: TERMINAL_STATUSES.has((ride.status ?? "").toLowerCase())
      ? [
          "After a refresh or reopen, the phone should no longer show this ride as an active scheduled trip.",
          "If the phone still shows an active flow, treat that as a recovery mismatch and investigate.",
        ]
      : [
          "The phone should show the same scheduled ride state, driver details, and lifecycle phase reflected in the backend snapshot above.",
        ],
  });
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);

  logStep(`Scenario=${config.scenario} api=${config.apiBaseUrl} runId=${config.runId}`);
  const helpers = await loadIdentityPool({
    role: "helper_student",
    count: config.helperStudentCount,
    tokenFile: config.helperStudentTokenFile,
    uidPrefix: `mobile_audit_${config.runId}_student`,
    appRole: "student",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });
  const observer =
    config.scenario === "batch_full" ? null : await loadObserverIdentity(config);
  const drivers =
    config.scenario === "batch_full"
      ? []
      : await loadIdentityPool({
          role: "driver",
          count: config.driverCount,
          tokenFile: config.driverTokenFile,
          uidPrefix: `mobile_audit_${config.runId}_driver`,
          appRole: "rider",
          firebaseWebApiKey: config.firebaseWebApiKey,
        });

  const ctx = { config, observer, helpers, drivers };

  switch (config.scenario) {
    case "walkthrough_happy_path":
      await runWalkthroughHappyPath(ctx);
      break;
    case "walkthrough_notifications_happy_path":
      await runWalkthroughNotificationsHappyPath(ctx);
      break;
    case "healthy_flow":
      await runHealthyFlow(ctx);
      break;
    case "matching_failed":
      await runMatchingFailed(ctx);
      break;
    case "driver_assignment_failed":
      await runDriverAssignmentFailed(ctx);
      break;
    case "grace_missed":
      await runGraceMissed(ctx);
      break;
    case "batch_full":
      await runBatchFull(ctx);
      break;
    case "observer_cancel_before_dispatch":
      await runObserverCancelBeforeDispatch(ctx);
      break;
    case "observer_cancel_after_dispatch":
      await runObserverCancelAfterDispatch(ctx);
      break;
    case "inspect_current":
      await runInspectCurrent(ctx);
      break;
    default:
      abort(`Unhandled scenario ${config.scenario}`);
  }

  logStep("Scenario finished successfully.");
}

main().catch((error) => {
  console.error(`[mobile-audit] FAILED: ${error?.stack || error}`);
  process.exitCode = 1;
});
