const {
  haversineMeters,
  readDispatchPolicyFromEnv,
  readMatchingConfigFromEnv,
  radiusForRideAgeMs,
  radiusStepForRideAgeMs,
} = require("../matchingService");

const STALE_DRIVER_MS_DEFAULT = 90 * 1000;
const NOTIFICATION_SWEEP_INTERVAL_MS_DEFAULT = 10000;
const NOTIFICATION_SWEEP_RIDE_LIMIT_DEFAULT = 100;
const NOTIFICATION_SWEEP_DRIVER_LIMIT_DEFAULT = 100;
const NOTIFICATION_SEND_CONCURRENCY_DEFAULT = 20;

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asPositiveNumber(value, fallback) {
  const parsed = asNumber(value);
  return parsed != null && parsed > 0 ? parsed : fallback;
}

function buildNotificationSweepConfig(env = process.env) {
  return {
    staleDriverMs: asPositiveNumber(env?.DRIVER_STALE_MS, STALE_DRIVER_MS_DEFAULT),
    sweepIntervalMs: asPositiveNumber(
      env?.NOTIFICATION_SWEEP_INTERVAL_MS,
      NOTIFICATION_SWEEP_INTERVAL_MS_DEFAULT
    ),
    rideLimit: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(env?.NOTIFICATION_SWEEP_RIDE_LIMIT, NOTIFICATION_SWEEP_RIDE_LIMIT_DEFAULT)
      )
    ),
    maxDriversPerRide: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(
          env?.NOTIFICATION_SWEEP_DRIVER_LIMIT,
          NOTIFICATION_SWEEP_DRIVER_LIMIT_DEFAULT
        )
      )
    ),
    sendConcurrency: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(
          env?.NOTIFICATION_SEND_CONCURRENCY,
          NOTIFICATION_SEND_CONCURRENCY_DEFAULT
        )
      )
    ),
  };
}

function buildDispatchPolicyConfig(env = process.env) {
  const dispatchPolicy = readDispatchPolicyFromEnv(env);
  return {
    staleDriverMs: asPositiveNumber(env?.DRIVER_STALE_MS, STALE_DRIVER_MS_DEFAULT),
    maxDriverOffersPerRide: dispatchPolicy.maxDriverOffersPerRide,
    fallbackDelayMs: dispatchPolicy.fallbackDelayMs,
    enableIterativeRadiusDispatch: dispatchPolicy.enableIterativeRadiusDispatch,
  };
}

function degreesLatForMeters(meters) {
  return meters / 111320;
}

function degreesLngForMeters(meters, atLatDegrees) {
  const latRad = (atLatDegrees * Math.PI) / 180;
  const denominator = 111320 * Math.cos(latRad);
  if (!Number.isFinite(denominator) || denominator <= 0) return meters / 111320;
  return meters / denominator;
}

async function listAvailableDriversWithinRadius({
  driverLocations,
  pickupLat,
  pickupLng,
  radiusMeters,
  nowMs,
  staleDriverMs,
  limit,
}) {
  if (!driverLocations) return [];

  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const staleMs =
    Number.isFinite(staleDriverMs) && staleDriverMs > 0
      ? staleDriverMs
      : STALE_DRIVER_MS_DEFAULT;
  const safeRadius = asPositiveNumber(radiusMeters, 1000);
  const safeLimit = Math.max(1, Math.trunc(asPositiveNumber(limit, 5000)));
  const sinceMs = now - staleMs;

  if (typeof driverLocations.listAvailableWithinRadius === "function") {
    const candidates = await driverLocations.listAvailableWithinRadius({
      pickupLat,
      pickupLng,
      radiusMeters: safeRadius,
      sinceMs,
      limit: safeLimit,
    });

    return normalizeDriverDistanceMatches(candidates, safeRadius);
  }

  const dLat = degreesLatForMeters(safeRadius);
  const dLng = degreesLngForMeters(safeRadius, pickupLat);

  const candidates = await driverLocations.listAvailableSinceInBounds({
    sinceMs,
    minLat: pickupLat - dLat,
    maxLat: pickupLat + dLat,
    minLng: pickupLng - dLng,
    maxLng: pickupLng + dLng,
    limit: safeLimit,
  });

  const matches = [];
  for (const candidate of candidates) {
    const lat = asNumber(candidate.lat);
    const lng = asNumber(candidate.lng);
    const driverId = (candidate.driverId ?? "").toString().trim();
    if (!driverId || lat == null || lng == null) continue;

    const distanceMeters = haversineMeters(pickupLat, pickupLng, lat, lng);
    if (distanceMeters <= safeRadius) {
      matches.push({
        driverId,
        distanceMeters,
      });
    }
  }

  return normalizeDriverDistanceMatches(matches, safeRadius);
}

function normalizeDriverDistanceMatches(candidates, radiusMeters) {
  const safeRadius = asPositiveNumber(radiusMeters, 1000);
  const matches = [];
  for (const candidate of candidates ?? []) {
    const driverId = (candidate?.driverId ?? "").toString().trim();
    const distanceMeters = asNumber(candidate?.distanceMeters);
    if (!driverId || distanceMeters == null || distanceMeters < 0) continue;
    if (distanceMeters > safeRadius) continue;
    matches.push({
      driverId,
      distanceMeters,
    });
  }

  matches.sort((left, right) => left.distanceMeters - right.distanceMeters);
  return matches;
}

async function listAvailableDriversForDispatch({
  driverLocations,
  pickupLat,
  pickupLng,
  maxDrivers,
}) {
  if (!driverLocations) return [];

  const policy = buildDispatchPolicyConfig();
  const safeLimit = Math.max(
    1,
    Math.trunc(asPositiveNumber(maxDrivers, policy.maxDriverOffersPerRide))
  );

  let candidates = [];
  if (typeof driverLocations.listAvailableForDispatch === "function") {
    candidates = await driverLocations.listAvailableForDispatch({});
  } else if (typeof driverLocations.listAll === "function") {
    candidates = await driverLocations.listAll();
  }

  const cappedMatches = [];
  const seenDriverIds = new Set();
  for (const candidate of candidates ?? []) {
    const driverId = (candidate?.driverId ?? "").toString().trim();
    if (!driverId || seenDriverIds.has(driverId)) continue;
    seenDriverIds.add(driverId);

    const lat = asNumber(candidate?.lat);
    const lng = asNumber(candidate?.lng);
    cappedMatches.push({
      driverId,
      distanceMeters:
        lat == null || lng == null ? null : haversineMeters(pickupLat, pickupLng, lat, lng),
    });

    if (cappedMatches.length >= safeLimit) break;
  }

  return cappedMatches;
}

function summarizeRideNotificationStep({ ride, nowMs }) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const matching = readMatchingConfigFromEnv();
  const createdAt = asNumber(ride?.createdAt) ?? now;
  const ageMs = Math.max(0, now - createdAt);

  return {
    ageMs,
    step: radiusStepForRideAgeMs({
      rideAgeMs: ageMs,
      ...matching,
    }),
    radiusMeters: radiusForRideAgeMs({
      rideAgeMs: ageMs,
      ...matching,
    }),
  };
}

module.exports = {
  asNumber,
  asPositiveNumber,
  buildDispatchPolicyConfig,
  buildNotificationSweepConfig,
  listAvailableDriversForDispatch,
  listAvailableDriversWithinRadius,
  normalizeDriverDistanceMatches,
  summarizeRideNotificationStep,
};
