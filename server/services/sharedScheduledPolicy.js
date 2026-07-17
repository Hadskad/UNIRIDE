const DEFAULT_POLICY = Object.freeze({
  version: 3,
  sharedRideSeatCapacity: 5,
  enabled: true,
  sharedOnly: true,
  timezone: "Africa/Lagos",
  utcOffsetMinutes: 60,
  startMinutes: 6 * 60,
  endMinutes: 18 * 60,
  intervalMinutes: 20,
  bookingDaysAhead: 1,
  dispatchLeadMinutes: 60,
  pickupReminderLeadMinutes: 30,
  finalReminderLeadMinutes: 10,
  matchingFailureLeadMinutes: 30,
  driverAssignmentFailureLeadMinutes: 30,
  keepWaitingEndLeadMinutes: 20,
  bookingCutoffBufferMinutes: 5,
  latestArrivalWindowMinutes: 40,
  maxDriversPerDeparture: 10,
  alternativeLimit: 3,
});

const CONFIG_KEYS = Object.freeze({
  sharedRideSeatCapacity: "shared_ride_seat_capacity",
  enabled: "shared_scheduled_enabled",
  timezone: "shared_scheduled_timezone",
  utcOffsetMinutes: "shared_scheduled_utc_offset_minutes",
  startMinutes: "shared_scheduled_start_minutes",
  endMinutes: "shared_scheduled_end_minutes",
  intervalMinutes: "shared_scheduled_interval_minutes",
  bookingDaysAhead: "shared_scheduled_booking_days_ahead",
  dispatchLeadMinutes: "shared_scheduled_dispatch_lead_minutes",
  pickupReminderLeadMinutes: "shared_scheduled_pickup_reminder_lead_minutes",
  finalReminderLeadMinutes: "shared_scheduled_final_reminder_lead_minutes",
  matchingFailureLeadMinutes: "shared_scheduled_matching_failure_lead_minutes",
  driverAssignmentFailureLeadMinutes:
    "shared_scheduled_driver_assignment_failure_lead_minutes",
  keepWaitingEndLeadMinutes: "shared_scheduled_keep_waiting_end_lead_minutes",
  bookingCutoffBufferMinutes: "shared_scheduled_booking_cutoff_buffer_minutes",
  latestArrivalWindowMinutes: "shared_scheduled_latest_arrival_window_minutes",
  maxDriversPerDeparture: "shared_scheduled_max_drivers_per_departure",
  alternativeLimit: "shared_scheduled_alternative_limit",
});

const DEFAULT_CACHE_TTL_MS = 30_000;

function asFiniteNumber(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function rowValue(row) {
  if (!row) return null;
  if (row.valueInt != null) return row.valueInt;
  if (row.value_int != null) return row.value_int;
  if (row.valueText != null) return row.valueText;
  if (row.value_text != null) return row.value_text;
  return null;
}

function rowKey(row) {
  return asString(row?.key);
}

function intInRange(value, fallback, { min, max }) {
  const parsed = asFiniteNumber(value);
  if (parsed == null) return fallback;
  const normalized = Math.trunc(parsed);
  if (normalized < min || normalized > max) return fallback;
  return normalized;
}

function boolValue(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const normalized = String(value ?? "").trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function readEnvValue(env, key) {
  return Object.prototype.hasOwnProperty.call(env, key) ? env[key] : null;
}

function readLegacyEnv(env, name, fallback) {
  return readEnvValue(env, name) ?? fallback;
}

function normalizeSharedScheduledPolicy(raw = {}, env = process.env) {
  const get = (name) => raw[name];
  const sharedRideSeatCapacity = intInRange(
    get("sharedRideSeatCapacity") ??
      readLegacyEnv(env, "SHARED_RIDE_SEAT_CAPACITY", null),
    DEFAULT_POLICY.sharedRideSeatCapacity,
    { min: 1, max: 20 }
  );
  const maxDriversPerDeparture = intInRange(
    get("maxDriversPerDeparture") ??
      readEnvValue(env, "SHARED_SCHEDULED_MAX_DRIVERS_PER_DEPARTURE") ??
      readEnvValue(env, "SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH"),
    DEFAULT_POLICY.maxDriversPerDeparture,
    { min: 1, max: 500 }
  );
  const startMinutes = intInRange(
    get("startMinutes"),
    DEFAULT_POLICY.startMinutes,
    { min: 0, max: 23 * 60 + 59 }
  );
  let endMinutes = intInRange(get("endMinutes"), DEFAULT_POLICY.endMinutes, {
    min: 0,
    max: 23 * 60 + 59,
  });
  if (endMinutes < startMinutes) {
    endMinutes = DEFAULT_POLICY.endMinutes;
  }
  const dispatchLeadMinutes = intInRange(
    get("dispatchLeadMinutes") ??
      readLegacyEnv(env, "SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES", null),
    DEFAULT_POLICY.dispatchLeadMinutes,
    { min: 2, max: 24 * 60 }
  );
  const finalReminderLeadMinutes = intInRange(
    get("finalReminderLeadMinutes"),
    Math.min(DEFAULT_POLICY.finalReminderLeadMinutes, dispatchLeadMinutes - 1),
    { min: 1, max: dispatchLeadMinutes - 1 }
  );
  const pickupReminderLeadMinutes = intInRange(
    get("pickupReminderLeadMinutes"),
    Math.max(
      finalReminderLeadMinutes + 1,
      Math.min(DEFAULT_POLICY.pickupReminderLeadMinutes, dispatchLeadMinutes)
    ),
    { min: finalReminderLeadMinutes + 1, max: dispatchLeadMinutes }
  );
  const matchingFailureLeadMinutes = intInRange(
    get("matchingFailureLeadMinutes"),
    Math.min(DEFAULT_POLICY.matchingFailureLeadMinutes, dispatchLeadMinutes),
    { min: 1, max: dispatchLeadMinutes }
  );
  const driverAssignmentFailureLeadMinutes = intInRange(
    get("driverAssignmentFailureLeadMinutes"),
    Math.min(DEFAULT_POLICY.driverAssignmentFailureLeadMinutes, dispatchLeadMinutes),
    { min: 1, max: dispatchLeadMinutes }
  );
  const keepWaitingEndLeadMinutes = intInRange(
    get("keepWaitingEndLeadMinutes"),
    Math.min(
      DEFAULT_POLICY.keepWaitingEndLeadMinutes,
      driverAssignmentFailureLeadMinutes
    ),
    { min: 1, max: driverAssignmentFailureLeadMinutes }
  );

  return Object.freeze({
    version: DEFAULT_POLICY.version,
    sharedRideSeatCapacity,
    enabled: boolValue(get("enabled"), DEFAULT_POLICY.enabled),
    sharedOnly: true,
    timezone: asString(get("timezone")) ?? DEFAULT_POLICY.timezone,
    utcOffsetMinutes: intInRange(
      get("utcOffsetMinutes"),
      DEFAULT_POLICY.utcOffsetMinutes,
      { min: -14 * 60, max: 14 * 60 }
    ),
    startMinutes,
    endMinutes,
    intervalMinutes: intInRange(
      get("intervalMinutes"),
      DEFAULT_POLICY.intervalMinutes,
      { min: 1, max: 240 }
    ),
    bookingDaysAhead: intInRange(
      get("bookingDaysAhead"),
      DEFAULT_POLICY.bookingDaysAhead,
      { min: 0, max: 30 }
    ),
    dispatchLeadMinutes,
    pickupReminderLeadMinutes,
    finalReminderLeadMinutes,
    matchingFailureLeadMinutes,
    driverAssignmentFailureLeadMinutes,
    keepWaitingEndLeadMinutes,
    bookingCutoffBufferMinutes: intInRange(
      get("bookingCutoffBufferMinutes") ??
        readLegacyEnv(env, "SHARED_SCHEDULED_BOOKING_CUTOFF_BUFFER_MINUTES", null),
      DEFAULT_POLICY.bookingCutoffBufferMinutes,
      { min: 0, max: 24 * 60 }
    ),
    latestArrivalWindowMinutes: intInRange(
      get("latestArrivalWindowMinutes"),
      DEFAULT_POLICY.latestArrivalWindowMinutes,
      { min: 1, max: 24 * 60 }
    ),
    maxDriversPerDeparture,
    alternativeLimit: intInRange(
      get("alternativeLimit"),
      DEFAULT_POLICY.alternativeLimit,
      { min: 1, max: 24 }
    ),
  });
}

function policyToRideConfigResponse(policy, updatedAt = Date.now()) {
  const batchCapacity =
    policy.sharedRideSeatCapacity * policy.maxDriversPerDeparture;
  return {
    version: policy.version,
    sharedRide: {
      seatCapacity: policy.sharedRideSeatCapacity,
    },
    sharedScheduledRide: {
      enabled: policy.enabled,
      sharedOnly: policy.sharedOnly,
      timezone: policy.timezone,
      utcOffsetMinutes: policy.utcOffsetMinutes,
      startMinutes: policy.startMinutes,
      endMinutes: policy.endMinutes,
      intervalMinutes: policy.intervalMinutes,
      bookingDaysAhead: policy.bookingDaysAhead,
      dispatchLeadMinutes: policy.dispatchLeadMinutes,
      pickupReminderLeadMinutes: policy.pickupReminderLeadMinutes,
      finalReminderLeadMinutes: policy.finalReminderLeadMinutes,
      matchingFailureLeadMinutes: policy.matchingFailureLeadMinutes,
      driverAssignmentFailureLeadMinutes:
        policy.driverAssignmentFailureLeadMinutes,
      keepWaitingEndLeadMinutes: policy.keepWaitingEndLeadMinutes,
      bookingCutoffBufferMinutes: policy.bookingCutoffBufferMinutes,
      latestArrivalWindowMinutes: policy.latestArrivalWindowMinutes,
      maxDriversPerDeparture: policy.maxDriversPerDeparture,
      maxDriversPerBatch: policy.maxDriversPerDeparture,
      batchCapacity,
      alternativeLimit: policy.alternativeLimit,
    },
    updatedAt,
  };
}

function createSharedScheduledPolicyReader({
  configStore,
  env = process.env,
  now = Date.now,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
} = {}) {
  let cached = null;
  let cachedUntil = 0;
  let refreshPromise = null;

  return async function readPolicy({ force = false } = {}) {
    const currentNow = now();
    if (!force && cached && currentNow < cachedUntil) return cached;
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async () => {
      try {
        const raw = {};
        const entries = Object.entries(CONFIG_KEYS);
        if (typeof configStore?.getConfigs === "function") {
          const rows = await configStore.getConfigs(entries.map(([, key]) => key));
          const rowsByKey = new Map(
            (Array.isArray(rows) ? rows : [])
              .map((row) => [rowKey(row), row])
              .filter(([key]) => key != null)
          );
          for (const [field, key] of entries) {
            const value = rowValue(rowsByKey.get(key));
            if (value != null) raw[field] = value;
          }
        } else if (typeof configStore?.getConfig === "function") {
          await Promise.all(
            entries.map(async ([field, key]) => {
              const row = await configStore.getConfig(key);
              const value = rowValue(row);
              if (value != null) raw[field] = value;
            })
          );
        }

        cached = normalizeSharedScheduledPolicy(raw, env);
        cachedUntil = currentNow + Math.max(0, Math.trunc(cacheTtlMs));
        return cached;
      } catch (_) {
        if (!cached) cached = normalizeSharedScheduledPolicy({}, env);
        cachedUntil =
          currentNow + Math.min(5_000, Math.max(0, Math.trunc(cacheTtlMs)));
        return cached;
      } finally {
        refreshPromise = null;
      }
    })();

    return refreshPromise;
  };
}

module.exports = {
  CONFIG_KEYS,
  DEFAULT_POLICY,
  createSharedScheduledPolicyReader,
  normalizeSharedScheduledPolicy,
  policyToRideConfigResponse,
};
