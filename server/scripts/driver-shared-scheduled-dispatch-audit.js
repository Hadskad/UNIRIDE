const fs = require("fs");
const { randomUUID } = require("crypto");
const readline = require("readline");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_WAIT_TIMEOUT_MS = 180_000;
const DEFAULT_WAIT_INTERVAL_MS = 3_000;
const DEFAULT_TARGET_PASSENGERS = 6;

const DEFAULT_ROUTE = {
  pickupId: "female_hostel",
  pickupLat: 9.102862687080012,
  pickupLng: 7.399540933748798,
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
  console.log(`[driver-dispatch-audit] ${message}`);
}

function logBlock(title, lines) {
  console.log(`\n[driver-dispatch-audit] ${title}`);
  for (const line of lines) {
    console.log(`[driver-dispatch-audit]   ${line}`);
  }
}

function abort(message) {
  throw new Error(message);
}

function printUsage() {
  console.log(`Driver shared scheduled dispatch audit

Usage:
  node server/scripts/driver-shared-scheduled-dispatch-audit.js

What this script does:
  - Uses the real shared scheduled student booking endpoint: POST /ride-requests
  - Uses the real ride config endpoint: GET /ride-config
  - Uses the real ride status endpoint: GET /ride-status/:rideId
  - Fills one shared scheduled ride to ${DEFAULT_TARGET_PASSENGERS} passengers
  - Opens real scheduled dispatch/search using a non-production admin hook backed by the real search handler
  - Verifies the target driver offer is created and its FCM attempt reaches sent
  - Pauses so you can verify the real driver phone receives notification and can accept manually
  - Waits for backend acceptance so you can confirm the phone action succeeded

Required environment:
  API_BASE_URL
  MOBILE_AUDIT_ADMIN_SECRET or UNIRIDE_ADMIN_API_SECRET
  DRIVER_AUDIT_PRIMARY_STUDENT_UID or DRIVER_AUDIT_PRIMARY_STUDENT_ID_TOKENS_FILE
  DRIVER_AUDIT_REAL_DRIVER_UID

Identity loading:
  HELPER_STUDENT_ID_TOKENS_FILE
  FIREBASE_WEB_API_KEY
  GOOGLE_APPLICATION_CREDENTIALS

Optional:
  DRIVER_AUDIT_TARGET_PASSENGERS       Defaults to ${DEFAULT_TARGET_PASSENGERS}
  DRIVER_AUDIT_WAIT_TIMEOUT_MS
  DRIVER_AUDIT_WAIT_INTERVAL_MS
  DRIVER_AUDIT_STRICT_UI_CONFIRM       Defaults to true

Safety:
  The script refuses non-local/non-staging targets unless:
    SOAK_ALLOW_NON_STAGING=true
    SOAK_CONFIRM=RUN_DRIVER_SHARED_SCHEDULED_DISPATCH_AUDIT
`);
}

function buildConfig() {
  const helpRequested =
    process.argv.includes("--help") || process.argv.includes("-h");
  if (helpRequested) {
    printUsage();
    process.exit(0);
  }

  return {
    runId: process.env.RUN_ID?.trim() || defaultRunId(),
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      1_000
    ),
    waitTimeoutMs: positiveInteger(
      process.env.DRIVER_AUDIT_WAIT_TIMEOUT_MS,
      DEFAULT_WAIT_TIMEOUT_MS,
      10_000
    ),
    waitIntervalMs: positiveInteger(
      process.env.DRIVER_AUDIT_WAIT_INTERVAL_MS,
      DEFAULT_WAIT_INTERVAL_MS,
      500
    ),
    targetPassengers: positiveInteger(
      process.env.DRIVER_AUDIT_TARGET_PASSENGERS,
      DEFAULT_TARGET_PASSENGERS,
      2
    ),
    primaryStudentUid:
      asNonEmptyString(process.env.DRIVER_AUDIT_PRIMARY_STUDENT_UID) ||
      asNonEmptyString(process.env.MOBILE_OBSERVER_UID),
    primaryStudentTokenFile:
      asNonEmptyString(process.env.DRIVER_AUDIT_PRIMARY_STUDENT_ID_TOKENS_FILE) ||
      asNonEmptyString(process.env.OBSERVER_ID_TOKENS_FILE),
    helperStudentTokenFile: asNonEmptyString(
      process.env.HELPER_STUDENT_ID_TOKENS_FILE
    ),
    firebaseWebApiKey: asNonEmptyString(process.env.FIREBASE_WEB_API_KEY),
    adminSecret:
      asNonEmptyString(process.env.MOBILE_AUDIT_ADMIN_SECRET) ||
      asNonEmptyString(process.env.UNIRIDE_ADMIN_API_SECRET),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: asNonEmptyString(process.env.SOAK_CONFIRM) || "",
    strictUiConfirm: booleanEnv(
      process.env.DRIVER_AUDIT_STRICT_UI_CONFIRM,
      true
    ),
    realDriverUid: asNonEmptyString(process.env.DRIVER_AUDIT_REAL_DRIVER_UID),
  };
}

function assertSafeConfig(config) {
  if (!config.adminSecret) {
    abort("Set MOBILE_AUDIT_ADMIN_SECRET or UNIRIDE_ADMIN_API_SECRET.");
  }
  if (!config.primaryStudentUid && !config.primaryStudentTokenFile) {
    abort(
      "Set DRIVER_AUDIT_PRIMARY_STUDENT_UID or DRIVER_AUDIT_PRIMARY_STUDENT_ID_TOKENS_FILE."
    );
  }
  if (!config.realDriverUid) {
    abort("Set DRIVER_AUDIT_REAL_DRIVER_UID to the UID signed in on the driver phone.");
  }
  if (
    !config.allowNonStaging &&
    !pathIsProbablyLocalOrStaging(config.apiBaseUrl)
  ) {
    abort(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }
  if (
    config.allowNonStaging &&
    config.requireConfirm !== "RUN_DRIVER_SHARED_SCHEDULED_DISPATCH_AUDIT"
  ) {
    abort(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_DRIVER_SHARED_SCHEDULED_DISPATCH_AUDIT."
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

async function loadPrimaryStudentIdentity(config) {
  if (config.primaryStudentTokenFile) {
    const tokens = parseTokenFile(config.primaryStudentTokenFile, "primary_student");
    if (tokens.length === 0) abort("Primary student token file is empty.");
    if (!config.primaryStudentUid) return tokens[0];
    const match = tokens.find((item) => item.uid === config.primaryStudentUid);
    return match ?? tokens[0];
  }

  return mintFirebaseTokenForUid({
    uid: config.primaryStudentUid,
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

function formatScheduleTimeLabel(hour24, minute) {
  const normalizedHour = ((hour24 % 24) + 24) % 24;
  const period = normalizedHour >= 12 ? "PM" : "AM";
  const hour12 = normalizedHour % 12 || 12;
  return `${hour12}:${String(minute).padStart(2, "0")} ${period}`;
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

function buildSharedScheduledPolicy(configBody) {
  const sharedScheduledRide =
    configBody?.sharedScheduledRide && typeof configBody.sharedScheduledRide === "object"
      ? configBody.sharedScheduledRide
      : {};

  const enabled = sharedScheduledRide.enabled !== false;
  return {
    enabled,
    seatCapacity: positiveInteger(
      configBody?.sharedRideSeatCapacity ?? configBody?.sharedRide?.seatCapacity,
      DEFAULT_TARGET_PASSENGERS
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
  };
}

function buildScheduledSlot(policy) {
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

function buildPrimaryRidePayload({ runId, student, schedule }) {
  return {
    id: `driver_dispatch_audit_${runId}_primary_${randomUUID().slice(0, 8)}`,
    pickupId: DEFAULT_ROUTE.pickupId,
    pickupLat: DEFAULT_ROUTE.pickupLat,
    pickupLng: DEFAULT_ROUTE.pickupLng,
    pickupName: DEFAULT_ROUTE.pickupName,
    destinationId: DEFAULT_ROUTE.destinationId,
    destLat: DEFAULT_ROUTE.destLat,
    destLng: DEFAULT_ROUTE.destLng,
    destinationName: DEFAULT_ROUTE.destinationName,
    studentName: `Driver Dispatch Audit ${student.uid}`,
    studentPhone: "+2348010000001",
    scheduledTimeLabel: schedule.scheduledTimeLabel,
    scheduleType: "scheduled",
    scheduledDate: schedule.scheduledDate,
    scheduledDepartureAt: schedule.scheduledDepartureAt,
    latestArrivalAt: schedule.latestArrivalAt,
    dispatchAt: schedule.dispatchAt,
    rideType: "shared",
    seatCount: 1,
  };
}

function buildHelperSharedRidePayload({ runId, helper, primaryRide, index }) {
  return {
    id: `driver_dispatch_audit_${runId}_helper_${index}_${randomUUID().slice(0, 8)}`,
    pickupId: primaryRide.pickupId,
    pickupLat: primaryRide.pickupLat,
    pickupLng: primaryRide.pickupLng,
    pickupName: primaryRide.pickupName,
    destinationId: primaryRide.destinationId,
    destLat: primaryRide.destLat,
    destLng: primaryRide.destLng,
    destinationName: primaryRide.destinationName,
    studentName: `Driver Dispatch Helper ${helper.uid}`,
    studentPhone: `+234809${String(index).padStart(7, "0")}`,
    scheduledTimeLabel: primaryRide.scheduledTimeLabel,
    scheduleType: "scheduled",
    scheduledDate: primaryRide.scheduledDate,
    scheduledDepartureAt: primaryRide.scheduledDepartureAt,
    latestArrivalAt: primaryRide.latestArrivalAt,
    dispatchAt: primaryRide.dispatchAt,
    scheduleGroupKey: primaryRide.scheduleGroupKey,
    rideType: "shared",
    seatCount: 1,
  };
}

async function createSharedRide(config, student, payload) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: "/ride-requests",
    token: student.idToken,
    body: payload,
  });
  if (!response.ok) {
    abort(`Failed to create shared scheduled ride: ${JSON.stringify(response.body)}`);
  }
  return extractRide(response.body ? { body: response.body } : response);
}

async function fetchRideStatus(config, identity, rideId) {
  const response = await fetchJson({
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

async function tryFetchRideStatus(config, identity, rideId) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/ride-status/${encodeURIComponent(rideId)}`,
    token: identity.idToken,
  });
  if (!response.ok) {
    return {
      ok: false,
      reason:
        response.statusCode === "error"
          ? `transient network error while fetching ride status: ${JSON.stringify(
              response.body
            )}`
          : `ride status request failed: HTTP ${response.statusCode} ${JSON.stringify(
              response.body
            )}`,
    };
  }

  const ride = extractRide(response);
  if (!ride) {
    return {
      ok: false,
      reason: "ride status response did not include a ride snapshot",
    };
  }

  return { ok: true, ride };
}

async function waitForRideSnapshot(config, identity, rideId, predicate, label) {
  return waitFor(config, label, async () => {
    const statusResult = await tryFetchRideStatus(config, identity, rideId);
    if (!statusResult.ok) {
      return { ok: false, reason: statusResult.reason };
    }
    const ride = statusResult.ride;
    if (!predicate(ride)) {
      return { ok: false, reason: formatSnapshotSummary(ride) };
    }
    return { ok: true, value: ride };
  });
}

async function fillRideToPassengerCount(config, primaryStudent, helpers, rideId, targetPassengers) {
  let ride = await fetchRideStatus(config, primaryStudent, rideId);
  const seatCapacity = Number(ride?.seatCapacity ?? 0);
  const currentSeats = Number(ride?.seatCount ?? 0);

  if (seatCapacity < targetPassengers) {
    abort(
      `The live shared seat capacity for this ride is ${seatCapacity}, so the script cannot fill it to ${targetPassengers} passengers.`
    );
  }

  const remainingSeats = Math.max(0, targetPassengers - currentSeats);
  if (remainingSeats === 0) {
    logStep(`Ride already has ${targetPassengers} passenger(s). ${formatSnapshotSummary(ride)}`);
    return ride;
  }

  if (helpers.length < remainingSeats) {
    abort(
      `Need ${remainingSeats} helper student identity/identities to reach ${targetPassengers} passengers, but only ${helpers.length} were loaded.`
    );
  }

  logStep(`Filling the shared scheduled ride with ${remainingSeats} helper passenger(s).`);
  for (let index = 0; index < remainingSeats; index += 1) {
    const helper = helpers[index];
    const payload = buildHelperSharedRidePayload({
      runId: config.runId,
      helper,
      primaryRide: ride,
      index,
    });
    const response = await fetchJson({
      baseUrl: config.apiBaseUrl,
      requestTimeoutMs: config.requestTimeoutMs,
      method: "POST",
      path: "/ride-requests",
      token: helper.idToken,
      body: payload,
    });
    if (!response.ok) {
      abort(`Failed to create helper shared ride: ${JSON.stringify(response.body)}`);
    }
  }

  ride = await waitForRideSnapshot(
    config,
    primaryStudent,
    rideId,
    (item) => {
      const status = (item?.status ?? "").toString().trim().toLowerCase();
      const detail = (item?.studentStatusDetail ?? "").toString().trim().toLowerCase();
      return (
        (status === "scheduled_confirmed" && detail === "driver_assignment_pending") ||
        (status === "scheduled_dispatching" && detail === "assigning_driver") ||
        (status === "waiting" && detail === "assigning_driver") ||
        status === "accepted" ||
        status === "picked_up" ||
        status === "in_progress" ||
        status === "completed"
      );
    },
    `shared scheduled ride progressing after helper passengers are added`
  );

  logStep(`Shared scheduled ride filled and progressed. ${formatSnapshotSummary(ride)}`);
  return ride;
}

async function openRealScheduledDispatch(config, rideId) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: `/admin/test/rides/${encodeURIComponent(rideId)}/real-dispatch`,
    adminSecret: config.adminSecret,
    body: {
      targetDriverId: config.realDriverUid,
      offerWaitTimeoutMs: Math.min(config.waitTimeoutMs, 15_000),
    },
  });
  if (!response.ok) {
    abort(`Failed to open real scheduled dispatch for ${rideId}: ${JSON.stringify(response.body)}`);
  }
  return response.body ?? null;
}

async function fetchDriverOfferNotificationAudit(config, rideId) {
  const query = new URLSearchParams({
    rideId,
    driverId: config.realDriverUid,
  });
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    path: `/admin/test/notifications/driver-offer?${query.toString()}`,
    adminSecret: config.adminSecret,
  });
  if (!response.ok) {
    abort(
      `Failed to inspect driver notification delivery: ${JSON.stringify(response.body)}`
    );
  }
  return response.body ?? null;
}

async function waitForDriverNotificationSent(config, rideId) {
  return waitFor(config, "driver offer FCM delivery", async () => {
    const audit = await fetchDriverOfferNotificationAudit(config, rideId);
    if (audit?.offerCreated !== true || !audit?.offer?.id) {
      return { ok: false, reason: "target driver offer has not been created" };
    }

    const tokenCount = Number(audit.registeredTokenCount ?? 0);
    if (tokenCount < 1) {
      return {
        ok: false,
        reason: `driver ${config.realDriverUid} has no backend-registered FCM token`,
      };
    }

    const status = (audit?.attempt?.status ?? "").toString().trim().toLowerCase();
    if (status === "sent") {
      return { ok: true, value: audit };
    }
    if (status === "failed") {
      abort(
        `Driver FCM delivery failed permanently: ${audit.attempt?.lastErrorCode ?? "unknown"} ${audit.attempt?.lastError ?? ""}`.trim()
      );
    }

    return {
      ok: false,
      reason:
        audit?.attempt == null
          ? "driver notification attempt has not been created"
          : `driver notification attempt status=${status || "unknown"}`,
    };
  });
}

async function promptUser(config, message) {
  logBlock("CHECKPOINT", [message]);
  if (!config.strictUiConfirm) {
    return;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  await new Promise((resolve) => {
    rl.question("[driver-dispatch-audit] Press Enter when ready to continue.\n", () => {
      rl.close();
      resolve();
    });
  });
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);

  logStep(`api=${config.apiBaseUrl} runId=${config.runId}`);

  const primaryStudent = await loadPrimaryStudentIdentity(config);
  const helpers = await loadIdentityPool({
    role: "helper_student",
    count: config.targetPassengers - 1,
    tokenFile: config.helperStudentTokenFile,
    uidPrefix: `driver_dispatch_audit_${config.runId}_student`,
    appRole: "student",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });

  const rideConfig = await fetchRideConfig(config);
  const policy = buildSharedScheduledPolicy(rideConfig);
  if (!policy.enabled) {
    abort("Shared scheduled rides are disabled in the live ride config.");
  }

  const schedule = buildScheduledSlot(policy);
  const primaryPayload = buildPrimaryRidePayload({
    runId: config.runId,
    student: primaryStudent,
    schedule,
  });

  logBlock("RUN PLAN", [
    "Using real student booking endpoint: POST /ride-requests",
    "Using real ride config endpoint: GET /ride-config",
    "Using real ride status endpoint: GET /ride-status/:rideId",
    "Using non-production real-dispatch hook to open actual scheduled driver search and create real driver offers",
    `Target passengers=${config.targetPassengers}`,
    `Route=${DEFAULT_ROUTE.pickupName} -> ${DEFAULT_ROUTE.destinationName}`,
    `Departure=${schedule.scheduledDate} ${schedule.scheduledTimeLabel}`,
  ]);

  let ride = await createSharedRide(config, primaryStudent, primaryPayload);
  ride = await waitForRideSnapshot(
    config,
    primaryStudent,
    primaryPayload.id,
    (item) =>
      item?.status === "waiting_for_match" &&
      item?.studentStatusDetail === "seat_reserved",
    "initial shared scheduled seat-reserved ride"
  );

  logStep(`Primary scheduled ride created. ${formatSnapshotSummary(ride)}`);

  ride = await fillRideToPassengerCount(
    config,
    primaryStudent,
    helpers,
    primaryPayload.id,
    config.targetPassengers
  );

  ride = await waitForRideSnapshot(
    config,
    primaryStudent,
    primaryPayload.id,
    (item) =>
      item?.status === "scheduled_confirmed" &&
      item?.studentStatusDetail === "driver_assignment_pending",
    "driver assignment pending state"
  );

  logStep(`Ride is full and waiting for dispatch. ${formatSnapshotSummary(ride)}`);

  await promptUser(
    config,
    "Make sure the real driver phone is logged in, online, location-posting, and that the Requests Nearby sheet can be opened."
  );

  const dispatchOpen = await openRealScheduledDispatch(config, primaryPayload.id);
  ride = await waitForRideSnapshot(
    config,
    primaryStudent,
    primaryPayload.id,
    (item) =>
      item?.status === "waiting" &&
      item?.studentStatusDetail === "assigning_driver",
    "real driver search opened state"
  );

  if (dispatchOpen?.targetDriverId && dispatchOpen?.targetDriverOffered !== true) {
    abort(
      `Real dispatch opened but target driver ${dispatchOpen.targetDriverId} did not receive a pending offer. Pending drivers=${JSON.stringify(dispatchOpen.pendingDriverIds ?? [])}`
    );
  }
  if (!Number.isFinite(Number(dispatchOpen?.pendingOfferCount)) || Number(dispatchOpen.pendingOfferCount) < 1) {
    abort(`Real dispatch opened but no pending driver offers were created: ${JSON.stringify(dispatchOpen)}`);
  }

  const notificationAudit = await waitForDriverNotificationSent(
    config,
    primaryPayload.id
  );

  logBlock("DRIVER CHECK", [
    `rideId=${ride.id}`,
    `status=${ride.status}`,
    `detail=${ride.studentStatusDetail}`,
    `pendingOfferCount=${dispatchOpen.pendingOfferCount}`,
    `pendingDriverIds=${JSON.stringify(dispatchOpen.pendingDriverIds ?? [])}`,
    `targetDriverId=${config.realDriverUid} targetDriverOffered=${dispatchOpen.targetDriverOffered === true}`,
    `notificationOfferId=${notificationAudit.offer.id}`,
    `registeredDriverTokens=${notificationAudit.registeredTokenCount}`,
    `notificationAttemptStatus=${notificationAudit.attempt.status}`,
    `notificationSentAt=${notificationAudit.attempt.sentAt ?? "unknown"}`,
    `notificationChannel=${notificationAudit.expectedChannelId}`,
    "Real driver search is live and a durable pending offer now exists.",
    "Firebase accepted the driver notification for delivery.",
    "Verify the phone displayed the ride alert, then open the Requests Nearby sheet and confirm the offer appears.",
    "Then accept the ride manually from the phone.",
  ]);

  await promptUser(
    config,
    "After the driver phone receives the notification and you tap Accept in the app, continue so the script can verify the backend acceptance."
  );

  ride = await waitForRideSnapshot(
    config,
    primaryStudent,
    primaryPayload.id,
    (item) => {
      const status = (item?.status ?? "").toString().trim().toLowerCase();
      return status === "accepted" || status === "picked_up" || status === "in_progress";
    },
    "manual driver acceptance"
  );

  logBlock("ACCEPTED", [
    formatSnapshotSummary(ride),
    `driverName=${ride.driverName ?? "null"}`,
    `driverPhone=${ride.driverPhone ?? "null"}`,
    `vehicleInfo=${ride.vehicleInfo ?? "null"}`,
  ]);

  logStep("Driver shared scheduled dispatch audit finished successfully.");
}

main().catch((error) => {
  console.error(`[driver-dispatch-audit] FAILED: ${error?.stack || error}`);
  process.exitCode = 1;
});
