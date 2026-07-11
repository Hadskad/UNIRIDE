const fs = require("fs");

const {
  DEFAULT_TIMEOUT_MS,
  buildRidePayload,
  defaultRunId,
  loadStudentTokens,
  normalizeBaseUrl,
  positiveInteger,
  routeConfigFromEnv,
} = require("./shared-ride-api-test-utils");

const DEFAULT_API_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_CREATE_COUNT = 100;
const DEFAULT_CREATE_CONCURRENCY = 25;
const DEFAULT_ACCEPT_RACES_PER_RIDE = 4;
const DEFAULT_ACCEPT_GLOBAL_CONCURRENCY = 32;
const DEFAULT_WAVE_PAUSE_MS = 0;

function booleanEnv(value, fallback = false) {
  if (value == null || `${value}`.trim() === "") return fallback;
  return ["1", "true", "yes", "y"].includes(`${value}`.trim().toLowerCase());
}

function sleep(ms) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pathIsProbablyLocalOrStaging(baseUrl) {
  const normalized = (baseUrl || DEFAULT_API_BASE_URL).toLowerCase();
  return (
    normalized.includes("127.0.0.1") ||
    normalized.includes("localhost") ||
    normalized.includes("staging")
  );
}

function parseTokenItem(item, role, index) {
  const idToken = typeof item === "string" ? item : item?.idToken || item?.token;
  const uid =
    (typeof item === "object" && item != null && `${item.uid || ""}`.trim()) || null;
  if (!idToken || !uid) {
    throw new Error(
      `Token ${index + 1} for ${role} must include both uid and idToken.`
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
    .map((line, index) => {
      const [uid, idToken] = line.split(/\s+/, 2);
      return parseTokenItem({ uid, idToken }, role, index);
    });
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

async function mintDriverTokens({ count, runId, firebaseWebApiKey }) {
  if (!firebaseWebApiKey) {
    throw new Error(
      "Set DRIVER_ID_TOKENS_FILE, or set FIREBASE_WEB_API_KEY with GOOGLE_APPLICATION_CREDENTIALS."
    );
  }

  const auth = loadFirebaseAdmin();
  const prefix =
    process.env.TEST_DRIVER_UID_PREFIX?.trim() || `contract_soak_${runId}_driver`;
  const tokens = [];
  for (let index = 0; index < count; index += 1) {
    const padded = String(index + 1).padStart(3, "0");
    const uid = `${prefix}_${padded}`;
    try {
      await auth.getUser(uid);
    } catch (error) {
      if (error?.code !== "auth/user-not-found") throw error;
      await auth.createUser({ uid, displayName: `Contract Soak Driver ${padded}` });
    }
    await auth.setCustomUserClaims(uid, {
      role: "authenticated",
      app_role: "rider",
    });
    const customToken = await auth.createCustomToken(uid, {
      role: "authenticated",
      app_role: "rider",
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

async function loadDriverTokens({ count, runId }) {
  const tokenFile =
    process.env.DRIVER_ID_TOKENS_FILE?.trim() ||
    process.env.HELPER_DRIVER_ID_TOKENS_FILE?.trim() ||
    null;
  const tokens = tokenFile
    ? parseTokenFile(tokenFile, "driver")
    : await mintDriverTokens({
        count,
        runId,
        firebaseWebApiKey: process.env.FIREBASE_WEB_API_KEY?.trim() || null,
      });
  if (tokens.length < count) {
    throw new Error(`Need ${count} driver tokens, got ${tokens.length}.`);
  }
  return tokens.slice(0, count);
}

function buildConfig() {
  const runId = process.env.RUN_ID?.trim() || defaultRunId();
  const createCount = positiveInteger(
    process.env.CONTRACT_SOAK_CREATE_COUNT,
    DEFAULT_CREATE_COUNT
  );
  const acceptRacesPerRide = positiveInteger(
    process.env.CONTRACT_SOAK_ACCEPT_RACES_PER_RIDE,
    DEFAULT_ACCEPT_RACES_PER_RIDE
  );

  return {
    runId,
    apiBaseUrl: normalizeBaseUrl(process.env.API_BASE_URL || DEFAULT_API_BASE_URL),
    requestTimeoutMs: positiveInteger(
      process.env.REQUEST_TIMEOUT_MS,
      DEFAULT_TIMEOUT_MS,
      1_000
    ),
    createCount,
    createConcurrency: positiveInteger(
      process.env.CONTRACT_SOAK_CREATE_CONCURRENCY,
      DEFAULT_CREATE_CONCURRENCY
    ),
    acceptRacesPerRide,
    acceptGlobalConcurrency: positiveInteger(
      process.env.CONTRACT_SOAK_ACCEPT_GLOBAL_CONCURRENCY,
      DEFAULT_ACCEPT_GLOBAL_CONCURRENCY
    ),
    sampleHealthEachWave: booleanEnv(
      process.env.CONTRACT_SOAK_SAMPLE_HEALTH_EACH_WAVE,
      false
    ),
    wavePauseMs: positiveInteger(
      process.env.CONTRACT_SOAK_WAVE_PAUSE_MS,
      DEFAULT_WAVE_PAUSE_MS,
      0
    ),
    allowNonStaging: booleanEnv(process.env.SOAK_ALLOW_NON_STAGING, false),
    requireConfirm: process.env.SOAK_CONFIRM?.trim() || "",
    route: routeConfigFromEnv(),
  };
}

function assertSafeConfig(config) {
  if (!config.allowNonStaging && !pathIsProbablyLocalOrStaging(config.apiBaseUrl)) {
    throw new Error(
      "Refusing to run against a non-local/non-staging API. Set SOAK_ALLOW_NON_STAGING=true only for an explicitly approved environment."
    );
  }

  if (config.allowNonStaging && config.requireConfirm !== "RUN_CREATE_ACCEPT_CONTRACT_SOAK") {
    throw new Error(
      "SOAK_ALLOW_NON_STAGING requires SOAK_CONFIRM=RUN_CREATE_ACCEPT_CONTRACT_SOAK."
    );
  }
}

async function fetchJson({ config, path, method = "GET", token = null, body = null }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
  timer.unref?.();
  const startedAt = Date.now();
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
    let decoded = null;
    try {
      decoded = text ? JSON.parse(text) : null;
    } catch (_) {
      decoded = text ? { rawBody: text } : null;
    }
    return {
      statusCode: response.status,
      ok: response.ok,
      body: decoded,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      statusCode: 0,
      ok: false,
      body: { code: "REQUEST_FAILED", error: error.message },
      latencyMs: Date.now() - startedAt,
      requestError: error.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function postRideRequest({ config, token, payload }) {
  return fetchJson({
    config,
    path: "/ride-requests",
    method: "POST",
    token,
    body: payload,
  });
}

async function postAcceptRide({ config, token, payload }) {
  return fetchJson({
    config,
    path: "/accept-ride",
    method: "POST",
    token,
    body: payload,
  });
}

async function fetchDeepHealth(config) {
  const response = await fetchJson({ config, path: "/health/deep" });
  return {
    statusCode: response.statusCode,
    body: response.body,
    apiWrites: response.body?.checks?.apiWrites ?? null,
    createRouteMetrics:
      response.body?.apiHealth?.writes?.routes?.["POST /ride-requests"] ?? null,
    acceptRouteMetrics:
      response.body?.apiHealth?.writes?.routes?.["POST /accept-ride"] ?? null,
    rpcWrites: response.body?.supabaseHealth?.writes ?? null,
  };
}

function countBy(items, keyFn) {
  return items.reduce((counts, item) => {
    const key = keyFn(item);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
}

function summarizeByStatusAndCode(results) {
  return {
    byStatusCode: countBy(results, (result) => String(result.statusCode)),
    byBodyCode: countBy(results, (result) => result.body?.code ?? "success"),
  };
}

function takeTopLatencies(results, limit = 10) {
  return [...results]
    .sort((left, right) => right.latencyMs - left.latencyMs)
    .slice(0, limit)
    .map((item) => ({
      latencyMs: item.latencyMs,
      statusCode: item.statusCode,
      code: item.body?.code ?? null,
      rideId: item.rideId ?? item.requestRideId ?? null,
      studentId: item.studentId ?? null,
      driverId: item.driverId ?? null,
    }));
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const limit = Math.max(1, Math.trunc(concurrency || 1));
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  });
  await Promise.all(runners);
  return results;
}

function assertAllowedOutcomes(results, { allowedStatusCodes, allowedBodyCodes }) {
  const allowedStatuses = new Set(allowedStatusCodes);
  const allowedCodes = new Set(allowedBodyCodes);
  return results.filter(
    (item) =>
      !allowedStatuses.has(item.statusCode) || !allowedCodes.has(item.body?.code ?? null)
  );
}

function nextDriverSlice(driverTokens, startIndex, count) {
  const slice = [];
  for (let index = 0; index < count; index += 1) {
    slice.push(driverTokens[(startIndex + index) % driverTokens.length]);
  }
  return slice;
}

async function main() {
  const config = buildConfig();
  assertSafeConfig(config);

  const requiredDriverCount = Math.max(
    config.acceptRacesPerRide,
    config.acceptRacesPerRide * 2
  );
  const [studentTokens, driverTokens] = await Promise.all([
    loadStudentTokens({
      count: config.createCount,
      runId: config.runId,
      prefixLabel: "contract_soak_student",
    }),
    loadDriverTokens({
      count: requiredDriverCount,
      runId: config.runId,
    }),
  ]);

  const preflightHealth = await fetchDeepHealth(config);
  if (preflightHealth.statusCode !== 200) {
    throw new Error(`Preflight /health/deep failed: HTTP ${preflightHealth.statusCode}`);
  }

  const healthSamples = [{ phase: "preflight", sample: preflightHealth }];
  const createRequests = Array.from({ length: config.createCount }, (_, index) => {
    const token = studentTokens[index];
    const payload = buildRidePayload({
      runId: config.runId,
      route: config.route,
      index,
      seatCount: 1,
      idPrefix: "contract_soak_ride",
      namePrefix: "Contract Soak Student",
    });
    return {
      index,
      studentId: token.uid,
      token: token.idToken,
      payload,
    };
  });

  const createResults = [];
  for (let start = 0; start < createRequests.length; start += config.createConcurrency) {
    const wave = createRequests.slice(start, start + config.createConcurrency);
    const waveResults = await Promise.all(
      wave.map(async (request) => {
        const response = await postRideRequest({
          config,
          token: request.token,
          payload: request.payload,
        });
        return {
          ...response,
          wave: Math.floor(start / config.createConcurrency) + 1,
          requestRideId: request.payload.id,
          rideId: response.body?.id ?? response.body?.rideId ?? request.payload.id,
          studentId: request.studentId,
        };
      })
    );
    createResults.push(...waveResults);
    if (config.sampleHealthEachWave) {
      healthSamples.push({
        phase: `create_wave_${Math.floor(start / config.createConcurrency) + 1}`,
        sample: await fetchDeepHealth(config),
      });
    }
    await sleep(config.wavePauseMs);
  }

  const createdRides = createResults.filter((item) => item.statusCode === 201);
  const acceptWork = createdRides.map((item, index) => ({
    rideId: item.rideId,
    studentId: item.studentId,
    drivers: nextDriverSlice(driverTokens, index, config.acceptRacesPerRide),
  }));

  const acceptRaceGroups = await runWithConcurrency(
    acceptWork,
    config.acceptGlobalConcurrency,
    async (item, index) => {
      const results = await Promise.all(
        item.drivers.map(async (driver) => {
          const response = await postAcceptRide({
            config,
            token: driver.idToken,
            payload: {
              rideId: item.rideId,
              driverId: driver.uid,
              driverName: `Contract Driver ${driver.uid}`,
              driverPhone: "+2348000000001",
              vehicleInfo: `SOAK-${index + 1}`,
            },
          });
          return {
            ...response,
            rideId: item.rideId,
            studentId: item.studentId,
            driverId: driver.uid,
          };
        })
      );
      if (config.sampleHealthEachWave) {
        healthSamples.push({
          phase: `accept_group_${index + 1}`,
          sample: await fetchDeepHealth(config),
        });
      }
      return results;
    }
  );

  const acceptResults = acceptRaceGroups.flat();
  const finalHealth = await fetchDeepHealth(config);
  healthSamples.push({ phase: "final", sample: finalHealth });

  const createUnexpected = assertAllowedOutcomes(createResults, {
    allowedStatusCodes: [201, 409, 503],
    allowedBodyCodes: [null, "SHARED_ROUTE_BUSY", "SCHEDULED_BATCH_FULL"],
  }).filter((item) => item.body?.code !== "REQUEST_FAILED");
  const acceptUnexpected = assertAllowedOutcomes(acceptResults, {
    allowedStatusCodes: [200, 409],
    allowedBodyCodes: [null, "RIDE_UNAVAILABLE"],
  }).filter((item) => item.body?.code !== "REQUEST_FAILED");

  const perRideAcceptSummary = acceptWork.map((item) => {
    const attempts = acceptResults.filter((result) => result.rideId === item.rideId);
    return {
      rideId: item.rideId,
      successCount: attempts.filter((attempt) => attempt.statusCode === 200).length,
      unavailableCount: attempts.filter(
        (attempt) => attempt.body?.code === "RIDE_UNAVAILABLE"
      ).length,
      unexpectedCount: attempts.filter(
        (attempt) =>
          attempt.statusCode !== 200 && attempt.body?.code !== "RIDE_UNAVAILABLE"
      ).length,
    };
  });

  const summary = {
    ok:
      createResults.every((item) => item.statusCode !== 500) &&
      acceptResults.every((item) => item.statusCode !== 500) &&
      createUnexpected.length === 0 &&
      acceptUnexpected.length === 0 &&
      perRideAcceptSummary.every(
        (item) =>
          item.successCount === 1 &&
          item.unavailableCount === config.acceptRacesPerRide - 1 &&
          item.unexpectedCount === 0
      ) &&
      (finalHealth.createRouteMetrics?.serverErrorCount ?? 0) === 0 &&
      (finalHealth.acceptRouteMetrics?.serverErrorCount ?? 0) === 0,
    runId: config.runId,
    apiBaseUrl: config.apiBaseUrl,
    config: {
      createCount: config.createCount,
      createConcurrency: config.createConcurrency,
      acceptRacesPerRide: config.acceptRacesPerRide,
      acceptGlobalConcurrency: config.acceptGlobalConcurrency,
      wavePauseMs: config.wavePauseMs,
      sampleHealthEachWave: config.sampleHealthEachWave,
      route: config.route,
    },
    create: {
      totals: summarizeByStatusAndCode(createResults),
      createdCount: createdRides.length,
      unexpected: createUnexpected,
      topLatencies: takeTopLatencies(createResults),
      saw500: createResults.some((item) => item.statusCode === 500),
    },
    accept: {
      totals: summarizeByStatusAndCode(acceptResults),
      racedRideCount: acceptWork.length,
      unexpected: acceptUnexpected,
      topLatencies: takeTopLatencies(acceptResults),
      saw500: acceptResults.some((item) => item.statusCode === 500),
      perRideSummary: perRideAcceptSummary,
    },
    health: {
      final: finalHealth,
      samples: healthSamples,
    },
  };

  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error.message,
        stack: error.stack,
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
