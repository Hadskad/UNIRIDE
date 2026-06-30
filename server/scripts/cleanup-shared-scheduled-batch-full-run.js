const fs = require("fs");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_HELPER_STUDENT_COUNT = 10;

function abort(message) {
  throw new Error(message);
}

function logStep(message) {
  console.log(`[batch-full-cleanup] ${message}`);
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

function booleanEnv(value, fallback = false) {
  if (value == null || `${value}`.trim() === "") return fallback;
  return ["1", "true", "yes", "y"].includes(`${value}`.trim().toLowerCase());
}

function parseTokenItem(item, role, index) {
  if (typeof item === "string") {
    return { uid: `${role}_${String(index + 1).padStart(3, "0")}`, idToken: item };
  }
  if (!item || typeof item !== "object") {
    abort(`Invalid token item for ${role} at index ${index}.`);
  }
  const uid = asNonEmptyString(item.uid) || asNonEmptyString(item.userId) || asNonEmptyString(item.studentId);
  const idToken = asNonEmptyString(item.idToken) || asNonEmptyString(item.token);
  if (!uid || !idToken) {
    abort(`Token item for ${role} at index ${index} must include uid and idToken.`);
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

async function fetchCurrentOrLatestScheduled(config, identity) {
  const response = await fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "GET",
    path: "/rides/current-or-latest-scheduled",
    token: identity.idToken,
  });
  if (!response.ok) {
    abort(`Failed to fetch latest scheduled ride for ${identity.uid}: ${JSON.stringify(response.body)}`);
  }
  return extractRide(response);
}

async function cancelSharedSeat(config, identity, rideId) {
  return fetchJson({
    baseUrl: config.apiBaseUrl,
    requestTimeoutMs: config.requestTimeoutMs,
    method: "POST",
    path: `/rides/${encodeURIComponent(rideId)}/cancel-shared-seat`,
    token: identity.idToken,
    body: {},
  });
}

function buildConfig() {
  const runId = asNonEmptyString(process.env.RUN_ID) || asNonEmptyString(process.argv[2]);
  if (!runId) {
    abort("Provide RUN_ID or pass the batch_full runId as the first argument.");
  }
  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL),
    requestTimeoutMs: positiveInteger(process.env.REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 1000),
    helperStudentCount: positiveInteger(process.env.HELPER_STUDENT_COUNT, DEFAULT_HELPER_STUDENT_COUNT, 1),
    helperStudentTokenFile: asNonEmptyString(process.env.HELPER_STUDENT_ID_TOKENS_FILE),
    firebaseWebApiKey: asNonEmptyString(process.env.FIREBASE_WEB_API_KEY),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: asNonEmptyString(process.env.SOAK_CONFIRM) || "",
  };
}

function assertSafeConfig(config) {
  if (!pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    if (!(config.allowNonStaging && config.requireConfirm === "RUN_SHARED_SCHEDULED_MOBILE_AUDIT")) {
      abort(
        "Refusing to run against a non-local/non-staging target. Set SOAK_ALLOW_NON_STAGING=true and SOAK_CONFIRM=RUN_SHARED_SCHEDULED_MOBILE_AUDIT if this is intentional."
      );
    }
  }
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);
  const rideIdPrefix = `mobile_audit_batch_full_${config.runId}_`;
  logStep(`api=${config.apiBaseUrl} runId=${config.runId} helperCount=${config.helperStudentCount}`);

  const helpers = await loadIdentityPool({
    role: "helper_student",
    count: config.helperStudentCount,
    tokenFile: config.helperStudentTokenFile,
    uidPrefix: `mobile_audit_${config.runId}_student`,
    appRole: "student",
    firebaseWebApiKey: config.firebaseWebApiKey,
  });

  let cancelled = 0;
  let skipped = 0;
  let failed = 0;
  for (const helper of helpers) {
    const ride = await fetchCurrentOrLatestScheduled(config, helper);
    if (!ride) {
      logStep(`skip ${helper.uid}: no scheduled ride`);
      skipped += 1;
      continue;
    }
    if (typeof ride.id !== "string" || !ride.id.startsWith(rideIdPrefix)) {
      logStep(`skip ${helper.uid}: latest ride ${ride.id ?? "null"} is not from run ${config.runId}`);
      skipped += 1;
      continue;
    }
    if ((ride.status ?? "").toLowerCase() === "cancelled") {
      logStep(`skip ${helper.uid}: ride ${ride.id} is already cancelled`);
      skipped += 1;
      continue;
    }

    const response = await cancelSharedSeat(config, helper, ride.id);
    if (!response.ok) {
      logStep(`cancel failed ${helper.uid} ride=${ride.id}: ${JSON.stringify(response.body)}`);
      failed += 1;
      continue;
    }
    logStep(`cancelled ${helper.uid} ride=${ride.id}`);
    cancelled += 1;
  }

  logStep(`done cancelled=${cancelled} skipped=${skipped} failed=${failed}`);
}

main().catch((error) => {
  console.error(`[batch-full-cleanup] FAILED: ${error?.stack || error}`);
  process.exitCode = 1;
});
