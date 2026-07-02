const EARTH_RADIUS_METERS = 6371000;
const MATCH_STEP_METERS_DEFAULT = 10000000000000;
const MATCH_MAX_METERS_DEFAULT = 20000;
const MATCH_STEP_INTERVAL_MS_DEFAULT = 10000;
const DISPATCH_MAX_DRIVER_OFFERS_PER_RIDE_DEFAULT = 50;
const DISPATCH_FALLBACK_DELAY_MS_DEFAULT = 15000;
const ENABLE_ITERATIVE_RADIUS_DISPATCH_DEFAULT = true;

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

function asPositiveNumber(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return fallback;
}

function normalizeMatchingConfig({
  stepMeters = MATCH_STEP_METERS_DEFAULT,
  maxMeters = MATCH_MAX_METERS_DEFAULT,
  stepIntervalMs = MATCH_STEP_INTERVAL_MS_DEFAULT,
} = {}) {
  const safeStep = asPositiveNumber(stepMeters, MATCH_STEP_METERS_DEFAULT);
  const configuredMax = asPositiveNumber(maxMeters, MATCH_MAX_METERS_DEFAULT);
  const safeMax = Math.max(safeStep, configuredMax);
  const safeInterval = asPositiveNumber(stepIntervalMs, MATCH_STEP_INTERVAL_MS_DEFAULT);
  return {
    stepMeters: safeStep,
    maxMeters: safeMax,
    stepIntervalMs: safeInterval,
  };
}

function readMatchingConfigFromEnv(env = process.env) {
  return normalizeMatchingConfig({
    stepMeters: env?.MATCH_STEP_METERS,
    maxMeters: env?.MATCH_MAX_METERS,
    stepIntervalMs: env?.MATCH_STEP_INTERVAL_MS,
  });
}

function asBoolean(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  if (typeof value === "number") return value !== 0;
  return fallback;
}

function readDispatchPolicyFromEnv(env = process.env) {
  return {
    maxDriverOffersPerRide: Math.max(
      1,
      Math.trunc(
        asPositiveNumber(
          env?.MAX_DRIVER_OFFERS_PER_RIDE,
          DISPATCH_MAX_DRIVER_OFFERS_PER_RIDE_DEFAULT
        )
      )
    ),
    fallbackDelayMs: Math.max(
      1000,
      Math.trunc(
        asPositiveNumber(
          env?.DRIVER_OFFER_FALLBACK_DELAY_MS,
          DISPATCH_FALLBACK_DELAY_MS_DEFAULT
        )
      )
    ),
    enableIterativeRadiusDispatch: asBoolean(
      env?.ENABLE_ITERATIVE_RADIUS_DISPATCH,
      ENABLE_ITERATIVE_RADIUS_DISPATCH_DEFAULT
    ),
  };
}

function findNearbyRides({
  driverLat,
  driverLng,
  rides,
  radiusMeters = MATCH_STEP_METERS_DEFAULT,
}) {
  const matches = [];
  for (const ride of rides) {
    if (!ride || ride.status !== "waiting") continue;
    const distance = haversineMeters(
      driverLat,
      driverLng,
      ride.pickupLat,
      ride.pickupLng
    );
    if (distance <= radiusMeters) {
      matches.push({ ride, distanceMeters: distance });
    }
  }

  matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return matches.map((m) => m.ride);
}

function radiusForRideAgeMs({
  rideAgeMs,
  stepMeters = MATCH_STEP_METERS_DEFAULT,
  maxMeters = MATCH_MAX_METERS_DEFAULT,
  stepIntervalMs = MATCH_STEP_INTERVAL_MS_DEFAULT,
}) {
  const {
    stepMeters: safeStep,
    maxMeters: safeMax,
    stepIntervalMs: safeInterval,
  } = normalizeMatchingConfig({ stepMeters, maxMeters, stepIntervalMs });

  const age = Number.isFinite(rideAgeMs) && rideAgeMs > 0 ? rideAgeMs : 0;
  const steps = 1 + Math.floor(age / safeInterval);
  const radius = safeStep * steps;
  return Math.min(safeMax, radius);
}

function radiusStepForRideAgeMs({
  rideAgeMs,
  stepMeters = MATCH_STEP_METERS_DEFAULT,
  maxMeters = MATCH_MAX_METERS_DEFAULT,
  stepIntervalMs = MATCH_STEP_INTERVAL_MS_DEFAULT,
}) {
  const {
    stepMeters: safeStep,
    maxMeters: safeMax,
    stepIntervalMs: safeInterval,
  } = normalizeMatchingConfig({ stepMeters, maxMeters, stepIntervalMs });
  const age = Number.isFinite(rideAgeMs) && rideAgeMs > 0 ? rideAgeMs : 0;
  const uncappedStep = 1 + Math.floor(age / safeInterval);
  const maxStep = Math.max(1, Math.ceil(safeMax / safeStep));
  return Math.min(maxStep, uncappedStep);
}

function findNearbyRidesExpanding({
  driverLat,
  driverLng,
  rides,
  nowMs,
  stepMeters = MATCH_STEP_METERS_DEFAULT,
  maxMeters = MATCH_MAX_METERS_DEFAULT,
  stepIntervalMs = MATCH_STEP_INTERVAL_MS_DEFAULT,
}) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  const matches = [];
  for (const ride of rides) {
    if (!ride || ride.status !== "waiting") continue;

    const ageMs = now - (Number.isFinite(ride.createdAt) ? ride.createdAt : now);
    const radiusMeters = radiusForRideAgeMs({
      rideAgeMs: ageMs,
      stepMeters,
      maxMeters,
      stepIntervalMs,
    });

    const distance = haversineMeters(
      driverLat,
      driverLng,
      ride.pickupLat,
      ride.pickupLng
    );
    if (distance <= radiusMeters) {
      matches.push({ ride, distanceMeters: distance });
    }
  }

  matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return matches.map((m) => m.ride);
}

module.exports = {
  haversineMeters,
  findNearbyRides,
  normalizeMatchingConfig,
  readDispatchPolicyFromEnv,
  readMatchingConfigFromEnv,
  radiusForRideAgeMs,
  radiusStepForRideAgeMs,
  findNearbyRidesExpanding,
};
