const { randomUUID } = require("crypto");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const {
  normalizeMatchingConfig,
  readDispatchPolicyFromEnv,
} = require("../matchingService");
const {
  allocateLockedPassengerFareShares,
} = require("../services/sharedScheduledFareAllocation");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  scheduledRideNotificationDedupeKey,
} = require("../services/scheduledRideNotificationContract");
const {
  normalizeSharedScheduledPolicy,
} = require("../services/sharedScheduledPolicy");

const MAX_ACTIVE_DRIVER_RIDES = 3;

// Shared scheduled policy. Keep aligned with lib/ui/schedule_options.dart and
// the Supabase shared scheduled migration until this is served from config.
const SHARED_SCHEDULED_BATCH_INTERVAL_MS = 20 * 60 * 1000;
const SHARED_SCHEDULED_ALTERNATIVE_LIMIT = 3;
const SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES_DEFAULT = 55;
const SHARED_SCHEDULED_BOOKING_CUTOFF_BUFFER_MINUTES_DEFAULT = 5;
const SHARED_SCHEDULED_LATEST_ARRIVAL_WINDOW_MS = 40 * 60 * 1000;
const LAGOS_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Lagos",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const LAGOS_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Lagos",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function scheduledDateInLagos(timestampMs) {
  const parts = LAGOS_DATE_FORMATTER.formatToParts(new Date(timestampMs));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function scheduledTimeLabelInLagos(timestampMs) {
  return LAGOS_TIME_FORMATTER.format(new Date(timestampMs));
}

function scheduledMinutesInLagos(timestampMs) {
  const parts = LAGOS_TIME_FORMATTER.formatToParts(new Date(timestampMs));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const hour12 = Number(values.hour);
  const minute = Number(values.minute);
  const dayPeriod = String(values.dayPeriod ?? "").toUpperCase();
  if (!Number.isFinite(hour12) || !Number.isFinite(minute)) return null;
  const hour24 =
    dayPeriod === "PM" ? (hour12 === 12 ? 12 : hour12 + 12) : hour12 === 12 ? 0 : hour12;
  return hour24 * 60 + minute;
}

function readSharedScheduledDispatchLeadMinutes(env = process.env) {
  const parsed = Number(env.SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES);
  const normalized = Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  return normalized != null && normalized > 0
    ? normalized
    : SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES_DEFAULT;
}

function buildSharedScheduledAlternatives({
  pickupId,
  destinationId,
  scheduledDate,
  scheduledDepartureAt,
  requestedSeats,
  batchCapacity,
  seatCapacity,
  maxGroupsPerDeparture,
  seatCountForDeparture,
  departureGroupCountForDeparture,
  joinableGroupForBatch,
  dispatchLeadMs = readSharedScheduledDispatchLeadMinutes() * 60 * 1000,
  bookingCutoffBufferMs = SHARED_SCHEDULED_BOOKING_CUTOFF_BUFFER_MINUTES_DEFAULT * 60 * 1000,
  latestArrivalWindowMs = SHARED_SCHEDULED_LATEST_ARRIVAL_WINDOW_MS,
  alternativeLimit = SHARED_SCHEDULED_ALTERNATIVE_LIMIT,
  nowMs = Date.now(),
}) {
  if (!pickupId || !destinationId || !scheduledDate || scheduledDepartureAt == null) {
    return [];
  }

  const offsets = [1, 2, 3, -1, -2, -3];
  const alternatives = [];
  for (const offset of offsets) {
    const candidateDepartureAt =
      Number(scheduledDepartureAt) + offset * SHARED_SCHEDULED_BATCH_INTERVAL_MS;
    const candidateDispatchAt = candidateDepartureAt - dispatchLeadMs;
    if (
      !Number.isFinite(candidateDepartureAt) ||
      candidateDepartureAt <= nowMs ||
      candidateDispatchAt - bookingCutoffBufferMs <= nowMs
    ) {
      continue;
    }
    if (scheduledDateInLagos(candidateDepartureAt) !== scheduledDate) {
      continue;
    }
    const localMinutes = scheduledMinutesInLagos(candidateDepartureAt);
    if (localMinutes == null || localMinutes < 6 * 60 || localMinutes > 18 * 60) {
      continue;
    }

    const joinableGroup = joinableGroupForBatch.get(
      pickupId,
      destinationId,
      candidateDepartureAt,
      requestedSeats
    );
    const activeGroups =
      Number(
        departureGroupCountForDeparture.get(candidateDepartureAt)?.totalGroups
      ) || 0;
    const bookedSeats =
      Number(seatCountForDeparture.get(pickupId, destinationId, candidateDepartureAt)?.totalSeats) ||
      0;
    const availableSeats = joinableGroup
      ? Math.max(0, Number(joinableGroup.remainingSeats) || 0)
      : activeGroups < maxGroupsPerDeparture
        ? seatCapacity
        : 0;
    if (availableSeats < requestedSeats) {
      continue;
    }

    alternatives.push({
      scheduledDate,
      scheduledTimeLabel: scheduledTimeLabelInLagos(candidateDepartureAt),
      scheduledDepartureAt: candidateDepartureAt,
      latestArrivalAt: candidateDepartureAt + latestArrivalWindowMs,
      dispatchAt: candidateDispatchAt,
      batchCapacity,
      bookedSeats,
      availableSeats,
    });
    if (alternatives.length >= alternativeLimit) {
      break;
    }
  }

  return alternatives;
}

function outboxEventFromDb(row) {
  if (!row) return null;

  let payloadJson = row.payloadJson;
  if (typeof payloadJson === "string") {
    try {
      payloadJson = JSON.parse(payloadJson);
    } catch (_) {}
  }

  return {
    id: row.id,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    eventType: row.eventType,
    payloadJson,
    dedupeKey: row.dedupeKey ?? null,
    status: row.status,
    attemptCount: row.attemptCount ?? 0,
    availableAt: row.availableAt,
    lockedAt: row.lockedAt ?? null,
    lockedBy: row.lockedBy ?? null,
    lockToken: row.lockToken ?? null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
    processedAt: row.processedAt ?? null,
  };
}

function parseJsonText(value, fallback) {
  if (value == null || value === "") return fallback;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function campaignNotificationRunFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignKey: row.campaignKey,
    slot: row.slot,
    localDate: row.localDate,
    status: row.status,
    dueAt: row.dueAt,
    expiresAt: row.expiresAt ?? null,
    lockedAt: row.lockedAt ?? null,
    lockedBy: row.lockedBy ?? null,
    scannedCount: Number(row.scannedCount ?? 0),
    sentCount: Number(row.sentCount ?? 0),
    failedCount: Number(row.failedCount ?? 0),
    lastError: row.lastError ?? null,
    completedAt: row.completedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
function notificationAttemptFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    recipientId: row.recipientId,
    notificationType: row.notificationType,
    rideId: row.rideId ?? null,
    eventType: row.eventType ?? null,
    dedupeKey: row.dedupeKey,
    notification: parseJsonText(row.notificationJson, {}),
    data: parseJsonText(row.dataJson, {}),
    android: parseJsonText(row.androidJson, null),
    apns: parseJsonText(row.apnsJson, null),
    targetTokens: parseJsonText(row.targetTokensJson, []),
    status: row.status,
    attemptCount: row.attemptCount ?? 0,
    maxAttempts: row.maxAttempts ?? 20,
    availableAt: row.availableAt,
    lockedAt: row.lockedAt ?? null,
    lockedBy: row.lockedBy ?? null,
    lockToken: row.lockToken ?? null,
    lastError: row.lastError ?? null,
    lastErrorCode: row.lastErrorCode ?? null,
    lastAttemptAt: row.lastAttemptAt ?? null,
    sentAt: row.sentAt ?? null,
    expiresAt: row.expiresAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function pickMoreRecentRide(left, right) {
  if (!left) return right ?? null;
  if (!right) return left;

  const leftUpdatedAt = Number(left.updatedAt ?? left.createdAt ?? 0);
  const rightUpdatedAt = Number(right.updatedAt ?? right.createdAt ?? 0);
  if (rightUpdatedAt > leftUpdatedAt) return right;
  if (leftUpdatedAt > rightUpdatedAt) return left;

  const leftCreatedAt = Number(left.createdAt ?? 0);
  const rightCreatedAt = Number(right.createdAt ?? 0);
  return rightCreatedAt > leftCreatedAt ? right : left;
}

function serializeSuggestedAlternatives(alternatives) {
  if (!Array.isArray(alternatives) || alternatives.length === 0) return null;
  return JSON.stringify(alternatives);
}

function driverOfferFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    rideId: row.rideId,
    driverId: row.driverId,
    status: row.status,
    searchStep: row.searchStep,
    distanceMeters: row.distanceMeters,
    pickupName: row.pickupName,
    pickupLat: row.pickupLat,
    pickupLng: row.pickupLng,
    destinationName: row.destinationName,
    destLat: row.destLat,
    destLng: row.destLng,
    rideType: row.rideType ?? "private",
    seatCount: row.seatCount ?? 1,
    passengerCount: row.passengerCount ?? 1,
    seatCapacity: row.seatCapacity ?? 1,
    scheduleType: row.scheduleType ?? "on_demand",
    scheduledDate: row.scheduledDate ?? null,
    scheduledDepartureAt: row.scheduledDepartureAt ?? null,
    latestArrivalAt: row.latestArrivalAt ?? null,
    dispatchAt: row.dispatchAt ?? null,
    scheduleGroupKey: row.scheduleGroupKey ?? null,
    scheduledTimeLabel: row.scheduledTimeLabel ?? null,
    farePreviewNaira: row.farePreviewNaira ?? null,
    farePreviewMessage: row.farePreviewMessage ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    acceptedAt: row.acceptedAt ?? null,
    dismissedAt: row.dismissedAt ?? null,
    withdrawnAt: row.withdrawnAt ?? null,
  };
}

function ridePassengerFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    rideId: row.rideId,
    studentId: row.studentId ?? null,
    studentName: row.studentName ?? null,
    studentPhone: row.studentPhone ?? null,
    seatCount: row.seatCount ?? 1,
    paymentStatus: row.paymentStatus ?? null,
    payableAmountNaira: row.payableAmountNaira ?? null,
    status: row.status,
    noShowGraceStartedAt: row.noShowGraceStartedAt ?? null,
    noShowGraceEndsAt: row.noShowGraceEndsAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isSharedScheduledRideRecord(ride) {
  return (
    !!ride &&
    (ride.rideType ?? "private") === "shared" &&
    (ride.scheduleType ?? "on_demand") === "scheduled"
  );
}

function rideWithPassengerScope(ride, passenger) {
  if (!isSharedScheduledRideRecord(ride) || !passenger) {
    return ride;
  }
  return {
    ...ride,
    passengerId: passenger.id ?? ride.passengerId ?? null,
    passengerStatus: passenger.status ?? ride.passengerStatus ?? null,
    passengerSeatCount: passenger.seatCount ?? ride.passengerSeatCount ?? null,
    passengerPaymentStatus:
      passenger.paymentStatus ?? ride.passengerPaymentStatus ?? null,
    passengerPayableAmountNaira:
      passenger.payableAmountNaira ?? ride.passengerPayableAmountNaira ?? null,
    passengerStudentName:
      passenger.studentName ?? ride.passengerStudentName ?? ride.studentName ?? null,
    passengerStudentPhone:
      passenger.studentPhone ?? ride.passengerStudentPhone ?? ride.studentPhone ?? null,
    passengerNoShowGraceStartedAt:
      passenger.noShowGraceStartedAt ?? ride.passengerNoShowGraceStartedAt ?? null,
    passengerNoShowGraceEndsAt:
      passenger.noShowGraceEndsAt ?? ride.passengerNoShowGraceEndsAt ?? null,
    passengerCreatedAt: passenger.createdAt ?? ride.passengerCreatedAt ?? null,
    passengerUpdatedAt: passenger.updatedAt ?? ride.passengerUpdatedAt ?? null,
  };
}

function rideSearchStateFromDb(row) {
  if (!row) return null;
  return {
    rideId: row.rideId,
    status: row.status,
    currentStep: row.currentStep,
    maxStep: row.maxStep,
    currentRadiusMeters: row.currentRadiusMeters,
    maxRadiusMeters: row.maxRadiusMeters,
    notifiedDriversCount: row.notifiedDriversCount ?? 0,
    lastNotifiedAt: row.lastNotifiedAt ?? null,
    lastNotifiedStep: row.lastNotifiedStep ?? null,
    lastExpandedAt: row.lastExpandedAt ?? null,
    nextExpansionAt: row.nextExpansionAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function workerRuntimeStatusFromDb(row) {
  if (!row) return null;
  return {
    workerId: row.workerId,
    releaseEnv: row.releaseEnv,
    status: row.status,
    processingEnabled: row.processingEnabled === 1,
    startedAt: row.startedAt ?? null,
    lastHeartbeatAt: row.lastHeartbeatAt ?? null,
    lastClaimAt: row.lastClaimAt ?? null,
    lastClaimedCount: row.lastClaimedCount ?? null,
    lastProcessedEventAt: row.lastProcessedEventAt ?? null,
    lastProcessedEventId: row.lastProcessedEventId ?? null,
    lastProcessedEventType: row.lastProcessedEventType ?? null,
    lastReconcileAt: row.lastReconcileAt ?? null,
    lastReconcileDueCount: row.lastReconcileDueCount ?? null,
    lastReconcileEnqueuedCount: row.lastReconcileEnqueuedCount ?? null,
    lastErrorAt: row.lastErrorAt ?? null,
    lastError: row.lastError ?? null,
    stopRequestedAt: row.stopRequestedAt ?? null,
    stoppedAt: row.stoppedAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

function asPositiveNumber(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return fallback;
}

function computeSearchWindow({ createdAt, now, stepMeters, maxMeters, stepIntervalMs }) {
  const matching = normalizeMatchingConfig({
    stepMeters,
    maxMeters,
    stepIntervalMs,
  });
  const safeNowBase = Number.isFinite(now) ? now : Date.now();
  const safeCreatedAt = Number.isFinite(createdAt) ? createdAt : safeNowBase;
  const safeNow = Math.max(safeCreatedAt, safeNowBase);
  const dispatchPolicy = readDispatchPolicyFromEnv();

  if (!dispatchPolicy.enableIterativeRadiusDispatch) {
    return {
      currentStep: 1,
      maxStep: 1,
      currentRadiusMeters: matching.maxMeters,
      maxRadiusMeters: matching.maxMeters,
      nextExpansionAt: safeNow + dispatchPolicy.fallbackDelayMs,
    };
  }

  const elapsedMs = Math.max(0, safeNow - safeCreatedAt);
  const maxStep = Math.max(1, Math.ceil(matching.maxMeters / matching.stepMeters));
  const currentStep = Math.min(maxStep, 1 + Math.floor(elapsedMs / matching.stepIntervalMs));
  const currentRadiusMeters = Math.min(
    matching.maxMeters,
    currentStep * matching.stepMeters
  );
  const nextExpansionAt =
    currentStep < maxStep
      ? safeCreatedAt + (currentStep * matching.stepIntervalMs)
      : null;

  return {
    currentStep,
    maxStep,
    currentRadiusMeters,
    maxRadiusMeters: matching.maxMeters,
    nextExpansionAt,
  };
}

function managedLocationFromDb(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    enabled: row.enabled === 1,
    pickupEnabled: row.pickupEnabled === 1,
    destinationEnabled: row.destinationEnabled === 1,
    sortOrder: row.sortOrder ?? 0,
    updatedAt: row.updatedAt ?? null,
  };
}

function loadBundledManagedLocations() {
  const filePath = path.join(__dirname, "..", "..", "data", "pickup_hubs.json");
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const decoded = JSON.parse(raw);
    if (!Array.isArray(decoded)) return [];
    return decoded
      .filter((item) => item && typeof item === "object")
      .map((item) => {
        const id = (item.id ?? "").toString().trim();
        const name = (item.name ?? "").toString().trim();
        const lat = Number(item.lat);
        const lng = Number(item.lng);
        if (!id || !name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return {
          id,
          name,
          lat,
          lng,
          enabled: item.enabled === false ? 0 : 1,
          pickupEnabled: item.pickupEnabled === false ? 0 : 1,
          destinationEnabled: item.destinationEnabled === false ? 0 : 1,
          sortOrder: Number.isFinite(Number(item.sortOrder)) ? Math.trunc(Number(item.sortOrder)) : 0,
          updatedAt: Date.now(),
        };
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function createDb() {
  const dbPath =
    process.env.UNIRIDE_DB_PATH || path.join(__dirname, "..", "uniride.db");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  db.exec(`
    CREATE TABLE IF NOT EXISTS rides (
      id TEXT PRIMARY KEY,
      pickupId TEXT,
      pickupName TEXT NOT NULL,
      pickupLat REAL NOT NULL,
      pickupLng REAL NOT NULL,
      destinationId TEXT,
      destLat REAL NOT NULL,
      destLng REAL NOT NULL,
      destinationName TEXT NOT NULL,
      status TEXT NOT NULL,
      rideType TEXT NOT NULL DEFAULT 'private',
      seatCount INTEGER NOT NULL DEFAULT 1,
      seatCapacity INTEGER NOT NULL DEFAULT 1,
      passengerCount INTEGER NOT NULL DEFAULT 1,
      rideStateVersion INTEGER NOT NULL DEFAULT 0,
      scheduleType TEXT NOT NULL DEFAULT 'on_demand',
      scheduledDate TEXT,
      scheduledDepartureAt INTEGER,
      latestArrivalAt INTEGER,
      dispatchAt INTEGER,
      scheduleGroupKey TEXT,
      studentStatusDetail TEXT,
      graceWindowEndsAt INTEGER,
      keepWaitingUntil INTEGER,
      driverAssignmentFailureStartedAt INTEGER,
      keepWaitingClosedAt INTEGER,
      suggestedAlternatives TEXT,
      studentId TEXT,
      studentName TEXT,
      studentPhone TEXT,
      driverId TEXT,
      driverName TEXT,
      driverPhone TEXT,
      vehicleInfo TEXT,
      scheduledTimeLabel TEXT,
      driverToPickupMeters REAL,
      pickupToDestinationMeters REAL,
      totalMeters REAL,
      routeBaseFareNaira INTEGER,
      driverPickupSurchargeNaira INTEGER,
      fareNaira INTEGER,
      fareMessage TEXT,
      fareCalculatedAt INTEGER,
      completedAt INTEGER,
      cancelledAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS rides_status_idx ON rides(status);
    CREATE INDEX IF NOT EXISTS rides_createdAt_idx ON rides(createdAt);
    DROP INDEX IF EXISTS rides_active_student_unique_idx;
    CREATE UNIQUE INDEX IF NOT EXISTS rides_active_student_unique_idx
      ON rides(studentId)
      WHERE studentId IS NOT NULL
        AND status IN (
          'waiting_for_match',
          'scheduled_confirmed',
          'scheduled_dispatching',
          'waiting',
          'accepted',
          'picked_up',
          'in_progress'
        );
    DROP INDEX IF EXISTS rides_shared_match_idx;
    CREATE INDEX IF NOT EXISTS rides_shared_match_idx
      ON rides(pickupId, destinationId, status, createdAt)
      WHERE rideType = 'shared'
        AND scheduleType = 'on_demand'
        AND status = 'waiting_for_match';
    CREATE INDEX IF NOT EXISTS rides_shared_scheduled_open_pool_idx
      ON rides(scheduleType, pickupId, destinationId, scheduledDepartureAt, status, createdAt)
      WHERE rideType = 'shared'
        AND scheduleType = 'scheduled';
    CREATE INDEX IF NOT EXISTS rides_shared_scheduled_departure_pool_idx
      ON rides(scheduleType, scheduledDepartureAt, status, createdAt)
      WHERE rideType = 'shared'
        AND scheduleType = 'scheduled';
    CREATE INDEX IF NOT EXISTS rides_scheduled_dispatch_due_idx
      ON rides(status, dispatchAt)
      WHERE scheduleType = 'scheduled'
        AND status IN ('scheduled_confirmed', 'scheduled_dispatching');
    CREATE INDEX IF NOT EXISTS rides_schedule_group_key_idx
      ON rides(scheduleGroupKey)
      WHERE scheduleGroupKey IS NOT NULL;

    -- Driver assignment history is immutable at acceptance and updated only with its outcome.
    CREATE TABLE IF NOT EXISTS driver_ride_assignments (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      driverId TEXT NOT NULL,
      driverName TEXT,
      driverPhone TEXT,
      vehicleInfo TEXT,
      rideType TEXT NOT NULL DEFAULT 'private',
      scheduleType TEXT NOT NULL DEFAULT 'on_demand',
      acceptedAt INTEGER NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'active' CHECK (outcome IN (
        'active', 'completed', 'driver_cancelled', 'cancelled_other',
        'missed', 'historical_unknown'
      )),
      completedAt INTEGER,
      driverCancelledAt INTEGER,
      terminalAt INTEGER,
      source TEXT NOT NULL DEFAULT 'live' CHECK (source IN ('live', 'backfill')),
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      UNIQUE (rideId, driverId, acceptedAt)
    );

    CREATE INDEX IF NOT EXISTS driver_ride_assignments_accepted_idx
      ON driver_ride_assignments(acceptedAt DESC, driverId);
    CREATE INDEX IF NOT EXISTS driver_ride_assignments_driver_accepted_idx
      ON driver_ride_assignments(driverId, acceptedAt DESC);
    CREATE INDEX IF NOT EXISTS driver_ride_assignments_outcome_accepted_idx
      ON driver_ride_assignments(outcome, acceptedAt DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS driver_ride_assignments_open_ride_idx
      ON driver_ride_assignments(rideId)
      WHERE outcome = 'active';

    CREATE TABLE IF NOT EXISTS driver_efficiency_metadata (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      trackingCompleteFrom INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    INSERT OR IGNORE INTO driver_efficiency_metadata (
      singleton, trackingCompleteFrom, updatedAt
    ) VALUES (
      1,
      CAST(strftime('%s', 'now') AS INTEGER) * 1000,
      CAST(strftime('%s', 'now') AS INTEGER) * 1000
    );
    CREATE TABLE IF NOT EXISTS shared_scheduled_booking_attempts (
      id TEXT PRIMARY KEY,
      requestId TEXT NOT NULL,
      studentId TEXT,
      rideId TEXT,
      passengerId TEXT,
      attemptedAt INTEGER NOT NULL,
      scheduledDepartureAt INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('admitted', 'batch_full')),
      groupedAt INTEGER,
      matchingFailedAt INTEGER,
      cancelledBeforeGroupingAt INTEGER,
      completedAt INTEGER,
      pickupId TEXT,
      pickupName TEXT,
      destinationId TEXT,
      destinationName TEXT,
      scheduledTimeLabel TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      CHECK (
        (outcome = 'admitted' AND rideId IS NOT NULL AND passengerId IS NOT NULL)
        OR
        (outcome = 'batch_full' AND rideId IS NULL AND passengerId IS NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS shared_scheduled_attempts_attempted_idx
      ON shared_scheduled_booking_attempts(attemptedAt DESC);
    CREATE INDEX IF NOT EXISTS shared_scheduled_attempts_outcome_attempted_idx
      ON shared_scheduled_booking_attempts(outcome, attemptedAt DESC);
    CREATE INDEX IF NOT EXISTS shared_scheduled_attempts_ride_idx
      ON shared_scheduled_booking_attempts(rideId)
      WHERE rideId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS shared_scheduled_attempts_passenger_idx
      ON shared_scheduled_booking_attempts(passengerId)
      WHERE passengerId IS NOT NULL;

    CREATE TABLE IF NOT EXISTS shared_scheduled_metrics_metadata (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      trackingCompleteFrom INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    INSERT OR IGNORE INTO shared_scheduled_metrics_metadata (
      singleton, trackingCompleteFrom, updatedAt
    ) VALUES (
      1,
      CAST(strftime('%s', 'now') AS INTEGER) * 1000,
      CAST(strftime('%s', 'now') AS INTEGER) * 1000
    );

    DROP TRIGGER IF EXISTS shared_scheduled_capture_grouped;
    DROP TRIGGER IF EXISTS shared_scheduled_capture_matching_failed;
    DROP TRIGGER IF EXISTS shared_scheduled_capture_completed;
    DROP TRIGGER IF EXISTS shared_scheduled_capture_cancelled_before_grouping;

    CREATE TRIGGER shared_scheduled_capture_grouped
    AFTER UPDATE OF status ON rides
    WHEN NEW.status = 'scheduled_confirmed'
      AND OLD.status IS NOT 'scheduled_confirmed'
    BEGIN
      UPDATE shared_scheduled_booking_attempts
      SET groupedAt = COALESCE(groupedAt, NEW.updatedAt),
          updatedAt = MAX(updatedAt, NEW.updatedAt)
      WHERE rideId = NEW.id
        AND outcome = 'admitted'
        AND cancelledBeforeGroupingAt IS NULL;
    END;

    CREATE TRIGGER shared_scheduled_capture_matching_failed
    AFTER UPDATE OF studentStatusDetail ON rides
    WHEN NEW.studentStatusDetail = 'matching_failed'
      AND OLD.studentStatusDetail IS NOT 'matching_failed'
    BEGIN
      UPDATE shared_scheduled_booking_attempts
      SET matchingFailedAt = COALESCE(matchingFailedAt, NEW.updatedAt),
          updatedAt = MAX(updatedAt, NEW.updatedAt)
      WHERE rideId = NEW.id
        AND outcome = 'admitted'
        AND groupedAt IS NULL;
    END;

    DROP TRIGGER IF EXISTS driver_assignment_capture_insert;
    DROP TRIGGER IF EXISTS driver_assignment_capture_acceptance;
    DROP TRIGGER IF EXISTS driver_assignment_capture_completion;
    DROP TRIGGER IF EXISTS driver_assignment_capture_driver_cancellation;
    DROP TRIGGER IF EXISTS driver_assignment_capture_other_cancellation;
    DROP TRIGGER IF EXISTS driver_assignment_capture_missed;

    CREATE TRIGGER driver_assignment_capture_insert
    AFTER INSERT ON rides
    WHEN NEW.status = 'accepted' AND NEW.driverId IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO driver_ride_assignments (
        id, rideId, driverId, driverName, driverPhone, vehicleInfo,
        rideType, scheduleType, acceptedAt, outcome, source, createdAt, updatedAt
      ) VALUES (
        NEW.id || ':' || NEW.driverId || ':' || NEW.updatedAt,
        NEW.id, NEW.driverId, NEW.driverName, NEW.driverPhone, NEW.vehicleInfo,
        COALESCE(NEW.rideType, 'private'), COALESCE(NEW.scheduleType, 'on_demand'),
        NEW.updatedAt, 'active', 'live', NEW.updatedAt, NEW.updatedAt
      );
    END;

    CREATE TRIGGER driver_assignment_capture_acceptance
    AFTER UPDATE OF status, driverId ON rides
    WHEN NEW.status = 'accepted'
      AND NEW.driverId IS NOT NULL
      AND (OLD.status IS NOT 'accepted' OR OLD.driverId IS NOT NEW.driverId)
    BEGIN
      INSERT OR IGNORE INTO driver_ride_assignments (
        id, rideId, driverId, driverName, driverPhone, vehicleInfo,
        rideType, scheduleType, acceptedAt, outcome, source, createdAt, updatedAt
      ) VALUES (
        NEW.id || ':' || NEW.driverId || ':' || NEW.updatedAt,
        NEW.id, NEW.driverId, NEW.driverName, NEW.driverPhone, NEW.vehicleInfo,
        COALESCE(NEW.rideType, 'private'), COALESCE(NEW.scheduleType, 'on_demand'),
        NEW.updatedAt, 'active', 'live', NEW.updatedAt, NEW.updatedAt
      );
    END;

    CREATE TRIGGER driver_assignment_capture_completion
    AFTER UPDATE OF status ON rides
    WHEN NEW.status = 'completed'
      AND OLD.status IN ('accepted', 'picked_up', 'in_progress')
      AND OLD.driverId IS NOT NULL
    BEGIN
      UPDATE driver_ride_assignments
      SET outcome = 'completed',
          completedAt = COALESCE(NEW.completedAt, NEW.updatedAt),
          terminalAt = COALESCE(NEW.completedAt, NEW.updatedAt),
          updatedAt = NEW.updatedAt
      WHERE rideId = NEW.id AND driverId = OLD.driverId AND outcome = 'active';
    END;

    CREATE TRIGGER driver_assignment_capture_driver_cancellation
    AFTER UPDATE OF status, driverId ON rides
    WHEN OLD.status = 'accepted'
      AND OLD.driverId IS NOT NULL
      AND NEW.status = 'waiting'
      AND NEW.driverId IS NULL
    BEGIN
      UPDATE driver_ride_assignments
      SET outcome = 'driver_cancelled',
          driverCancelledAt = NEW.updatedAt,
          terminalAt = NEW.updatedAt,
          updatedAt = NEW.updatedAt
      WHERE rideId = NEW.id AND driverId = OLD.driverId AND outcome = 'active';
    END;

    CREATE TRIGGER driver_assignment_capture_other_cancellation
    AFTER UPDATE OF status ON rides
    WHEN NEW.status = 'cancelled'
      AND OLD.status IN ('accepted', 'picked_up', 'in_progress')
      AND OLD.driverId IS NOT NULL
    BEGIN
      UPDATE driver_ride_assignments
      SET outcome = 'cancelled_other',
          terminalAt = COALESCE(NEW.cancelledAt, NEW.updatedAt),
          updatedAt = NEW.updatedAt
      WHERE rideId = NEW.id AND driverId = OLD.driverId AND outcome = 'active';
    END;

    CREATE TRIGGER driver_assignment_capture_missed
    AFTER UPDATE OF status ON rides
    WHEN NEW.status = 'missed'
      AND OLD.status IN ('accepted', 'picked_up', 'in_progress')
      AND OLD.driverId IS NOT NULL
    BEGIN
      UPDATE driver_ride_assignments
      SET outcome = 'missed', terminalAt = NEW.updatedAt, updatedAt = NEW.updatedAt
      WHERE rideId = NEW.id AND driverId = OLD.driverId AND outcome = 'active';
    END;

    CREATE TABLE IF NOT EXISTS scheduled_departure_capacity (
      scheduledDepartureAt INTEGER PRIMARY KEY,
      activeGroupCount INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL,
      CHECK (activeGroupCount >= 0)
    );

    DROP TRIGGER IF EXISTS rides_sync_scheduled_departure_capacity_insert;
    DROP TRIGGER IF EXISTS rides_sync_scheduled_departure_capacity_update;
    DROP TRIGGER IF EXISTS rides_sync_scheduled_departure_capacity_delete;

    CREATE TRIGGER rides_sync_scheduled_departure_capacity_insert
    AFTER INSERT ON rides
    WHEN NEW.rideType = 'shared'
      AND NEW.scheduleType = 'scheduled'
      AND NEW.scheduledDepartureAt IS NOT NULL
      AND NEW.status <> 'cancelled'
    BEGIN
      INSERT INTO scheduled_departure_capacity (
        scheduledDepartureAt,
        activeGroupCount,
        updatedAt
      ) VALUES (
        NEW.scheduledDepartureAt,
        0,
        COALESCE(NEW.updatedAt, NEW.createdAt)
      )
      ON CONFLICT(scheduledDepartureAt) DO NOTHING;

      UPDATE scheduled_departure_capacity
         SET activeGroupCount = activeGroupCount + 1,
             updatedAt = COALESCE(NEW.updatedAt, NEW.createdAt)
       WHERE scheduledDepartureAt = NEW.scheduledDepartureAt;
    END;

    CREATE TRIGGER rides_sync_scheduled_departure_capacity_update
    AFTER UPDATE ON rides
    WHEN (
      (
        OLD.rideType = 'shared'
        AND OLD.scheduleType = 'scheduled'
        AND OLD.scheduledDepartureAt IS NOT NULL
        AND OLD.status <> 'cancelled'
      ) <> (
        NEW.rideType = 'shared'
        AND NEW.scheduleType = 'scheduled'
        AND NEW.scheduledDepartureAt IS NOT NULL
        AND NEW.status <> 'cancelled'
      )
      OR NEW.scheduledDepartureAt IS NOT OLD.scheduledDepartureAt
    )
    BEGIN
      INSERT INTO scheduled_departure_capacity (
        scheduledDepartureAt,
        activeGroupCount,
        updatedAt
      )
      SELECT
        OLD.scheduledDepartureAt,
        0,
        COALESCE(NEW.updatedAt, OLD.updatedAt, OLD.createdAt)
      WHERE OLD.rideType = 'shared'
        AND OLD.scheduleType = 'scheduled'
        AND OLD.scheduledDepartureAt IS NOT NULL
        AND OLD.status <> 'cancelled'
        AND (
          NEW.rideType <> 'shared'
          OR NEW.scheduleType <> 'scheduled'
          OR NEW.scheduledDepartureAt IS NULL
          OR NEW.status = 'cancelled'
          OR NEW.scheduledDepartureAt IS NOT OLD.scheduledDepartureAt
        )
      ON CONFLICT(scheduledDepartureAt) DO NOTHING;

      UPDATE scheduled_departure_capacity
         SET activeGroupCount = activeGroupCount - 1,
             updatedAt = COALESCE(NEW.updatedAt, OLD.updatedAt, OLD.createdAt)
       WHERE scheduledDepartureAt = OLD.scheduledDepartureAt
         AND OLD.rideType = 'shared'
         AND OLD.scheduleType = 'scheduled'
         AND OLD.scheduledDepartureAt IS NOT NULL
         AND OLD.status <> 'cancelled'
         AND (
           NEW.rideType <> 'shared'
           OR NEW.scheduleType <> 'scheduled'
           OR NEW.scheduledDepartureAt IS NULL
           OR NEW.status = 'cancelled'
           OR NEW.scheduledDepartureAt IS NOT OLD.scheduledDepartureAt
         );

      INSERT INTO scheduled_departure_capacity (
        scheduledDepartureAt,
        activeGroupCount,
        updatedAt
      )
      SELECT
        NEW.scheduledDepartureAt,
        0,
        COALESCE(NEW.updatedAt, NEW.createdAt, OLD.updatedAt, OLD.createdAt)
      WHERE NEW.rideType = 'shared'
        AND NEW.scheduleType = 'scheduled'
        AND NEW.scheduledDepartureAt IS NOT NULL
        AND NEW.status <> 'cancelled'
        AND (
          OLD.rideType <> 'shared'
          OR OLD.scheduleType <> 'scheduled'
          OR OLD.scheduledDepartureAt IS NULL
          OR OLD.status = 'cancelled'
          OR NEW.scheduledDepartureAt IS NOT OLD.scheduledDepartureAt
        )
      ON CONFLICT(scheduledDepartureAt) DO NOTHING;

      UPDATE scheduled_departure_capacity
         SET activeGroupCount = activeGroupCount + 1,
             updatedAt = COALESCE(NEW.updatedAt, NEW.createdAt, OLD.updatedAt, OLD.createdAt)
       WHERE scheduledDepartureAt = NEW.scheduledDepartureAt
         AND NEW.rideType = 'shared'
         AND NEW.scheduleType = 'scheduled'
         AND NEW.scheduledDepartureAt IS NOT NULL
         AND NEW.status <> 'cancelled'
         AND (
           OLD.rideType <> 'shared'
           OR OLD.scheduleType <> 'scheduled'
           OR OLD.scheduledDepartureAt IS NULL
           OR OLD.status = 'cancelled'
           OR NEW.scheduledDepartureAt IS NOT OLD.scheduledDepartureAt
         );
    END;

    CREATE TRIGGER rides_sync_scheduled_departure_capacity_delete
    AFTER DELETE ON rides
    WHEN OLD.rideType = 'shared'
      AND OLD.scheduleType = 'scheduled'
      AND OLD.scheduledDepartureAt IS NOT NULL
      AND OLD.status <> 'cancelled'
    BEGIN
      INSERT INTO scheduled_departure_capacity (
        scheduledDepartureAt,
        activeGroupCount,
        updatedAt
      ) VALUES (
        OLD.scheduledDepartureAt,
        0,
        COALESCE(OLD.updatedAt, OLD.createdAt)
      )
      ON CONFLICT(scheduledDepartureAt) DO NOTHING;

      UPDATE scheduled_departure_capacity
         SET activeGroupCount = activeGroupCount - 1,
             updatedAt = COALESCE(OLD.updatedAt, OLD.createdAt)
       WHERE scheduledDepartureAt = OLD.scheduledDepartureAt;
    END;

    DELETE FROM scheduled_departure_capacity;

    INSERT INTO scheduled_departure_capacity (
      scheduledDepartureAt,
      activeGroupCount,
      updatedAt
    )
    SELECT
      scheduledDepartureAt,
      COUNT(*) AS activeGroupCount,
      MAX(COALESCE(updatedAt, createdAt)) AS updatedAt
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND scheduledDepartureAt IS NOT NULL
      AND status <> 'cancelled'
    GROUP BY scheduledDepartureAt;

    CREATE TABLE IF NOT EXISTS ride_passengers (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      studentId TEXT,
      studentName TEXT,
      studentPhone TEXT,
      seatCount INTEGER NOT NULL,
      paymentStatus TEXT,
      payableAmountNaira INTEGER,
      status TEXT NOT NULL,
      noShowGraceStartedAt INTEGER,
      noShowGraceEndsAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      FOREIGN KEY (rideId) REFERENCES rides(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS ride_passengers_ride_status_idx
      ON ride_passengers(rideId, status);
    CREATE INDEX IF NOT EXISTS ride_passengers_student_status_idx
      ON ride_passengers(studentId, status, updatedAt DESC)
      WHERE studentId IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ride_passengers_active_student_unique_idx
      ON ride_passengers(studentId)
      WHERE studentId IS NOT NULL
        AND status = 'active';

    CREATE TRIGGER shared_scheduled_capture_completed
    AFTER UPDATE OF status ON ride_passengers
    WHEN NEW.status = 'completed'
      AND OLD.status IS NOT 'completed'
    BEGIN
      UPDATE shared_scheduled_booking_attempts
      SET completedAt = COALESCE(completedAt, NEW.updatedAt),
          updatedAt = MAX(updatedAt, NEW.updatedAt)
      WHERE passengerId = NEW.id
        AND outcome = 'admitted';
    END;

    CREATE TRIGGER shared_scheduled_capture_cancelled_before_grouping
    AFTER UPDATE OF status ON ride_passengers
    WHEN NEW.status = 'cancelled'
      AND OLD.status IS NOT 'cancelled'
    BEGIN
      UPDATE shared_scheduled_booking_attempts
      SET cancelledBeforeGroupingAt = COALESCE(
            cancelledBeforeGroupingAt,
            NEW.updatedAt
          ),
          updatedAt = MAX(updatedAt, NEW.updatedAt)
      WHERE passengerId = NEW.id
        AND outcome = 'admitted'
        AND groupedAt IS NULL;
    END;

    CREATE TABLE IF NOT EXISTS pickup_points (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      createdAt INTEGER NOT NULL,
      createdBy TEXT
    );

    CREATE INDEX IF NOT EXISTS pickup_points_createdAt_idx ON pickup_points(createdAt);

    CREATE TABLE IF NOT EXISTS managed_locations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      pickupEnabled INTEGER NOT NULL DEFAULT 1,
      destinationEnabled INTEGER NOT NULL DEFAULT 1,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS managed_locations_enabled_idx ON managed_locations(enabled);
    CREATE INDEX IF NOT EXISTS managed_locations_sort_order_idx ON managed_locations(sortOrder);
    CREATE INDEX IF NOT EXISTS managed_locations_updated_at_idx ON managed_locations(updatedAt);

    CREATE TABLE IF NOT EXISTS route_fares (
      pickupId TEXT NOT NULL,
      destinationId TEXT NOT NULL,
      baseFareNaira INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      updatedAt INTEGER NOT NULL,
      PRIMARY KEY (pickupId, destinationId)
    );

    CREATE INDEX IF NOT EXISTS route_fares_active_idx ON route_fares(active);

    CREATE TABLE IF NOT EXISTS user_fcm_tokens (
      uid TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      platform TEXT,
      audience TEXT,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS user_fcm_tokens_uid_idx ON user_fcm_tokens(uid);
    CREATE INDEX IF NOT EXISTS user_fcm_tokens_audience_updated_idx ON user_fcm_tokens(audience, updatedAt DESC);

    CREATE TABLE IF NOT EXISTS campaign_notification_runs (
      id TEXT PRIMARY KEY,
      campaignKey TEXT NOT NULL,
      slot TEXT NOT NULL,
      localDate TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      dueAt INTEGER NOT NULL,
      expiresAt INTEGER,
      lockedAt INTEGER,
      lockedBy TEXT,
      scannedCount INTEGER NOT NULL DEFAULT 0,
      sentCount INTEGER NOT NULL DEFAULT 0,
      failedCount INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      completedAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      UNIQUE(campaignKey, slot, localDate)
    );

    CREATE INDEX IF NOT EXISTS campaign_notification_runs_status_due_idx
      ON campaign_notification_runs(status, dueAt);

    CREATE TABLE IF NOT EXISTS campaign_notification_deliveries (
      runId TEXT NOT NULL,
      uid TEXT NOT NULL,
      tokenHash TEXT NOT NULL,
      status TEXT NOT NULL,
      errorCode TEXT,
      errorMessage TEXT,
      sentAt INTEGER,
      updatedAt INTEGER NOT NULL,
      PRIMARY KEY(runId, tokenHash)
    );

    CREATE INDEX IF NOT EXISTS campaign_notification_deliveries_run_status_idx
      ON campaign_notification_deliveries(runId, status);

    -- Replace in-memory driver locations with durable storage (even in sqlite rollback mode).
    CREATE TABLE IF NOT EXISTS driver_locations (
      driverId TEXT PRIMARY KEY,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      sampledAt INTEGER,
      updatedAt INTEGER NOT NULL,
      available INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS driver_locations_updatedAt_idx ON driver_locations(updatedAt);
    CREATE INDEX IF NOT EXISTS driver_locations_available_idx ON driver_locations(available);
    CREATE INDEX IF NOT EXISTS driver_locations_sampledAt_idx ON driver_locations(sampledAt);

    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      valueText TEXT,
      valueInt INTEGER,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_entitlements (
      userId TEXT PRIMARY KEY,
      freeCompletedRidesLimit INTEGER,
      paywallDisabled INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      userId TEXT PRIMARY KEY,
      billingEmail TEXT NOT NULL,
      status TEXT NOT NULL,
      provider TEXT NOT NULL,
      paymentPlanId INTEGER,
      flutterwaveSubscriptionId INTEGER,
      flutterwaveCustomerId INTEGER,
      lastTxRef TEXT,
      startedAt INTEGER,
      currentPeriodEnd INTEGER,
      cancelledAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS subscriptions_status_idx ON subscriptions(status);
    CREATE INDEX IF NOT EXISTS subscriptions_billing_email_idx ON subscriptions(billingEmail);

    CREATE TABLE IF NOT EXISTS billing_events (
      id TEXT PRIMARY KEY,
      userId TEXT,
      subscriptionUserId TEXT,
      eventType TEXT NOT NULL,
      provider TEXT NOT NULL,
      txRef TEXT,
      flutterwaveTransactionId INTEGER,
      payloadJson TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS billing_events_created_at_idx ON billing_events(createdAt);
    CREATE INDEX IF NOT EXISTS billing_events_tx_ref_idx ON billing_events(txRef);

    CREATE TABLE IF NOT EXISTS ride_notifications (
      rideId TEXT NOT NULL,
      driverId TEXT NOT NULL,
      lastNotifiedStep INTEGER NOT NULL,
      lastNotifiedAt INTEGER NOT NULL,
      PRIMARY KEY (rideId, driverId)
    );

    CREATE INDEX IF NOT EXISTS ride_notifications_ride_id_idx ON ride_notifications(rideId);

    CREATE TABLE IF NOT EXISTS driver_offers (
      id TEXT PRIMARY KEY,
      rideId TEXT NOT NULL,
      driverId TEXT NOT NULL,
      status TEXT NOT NULL,
      searchStep INTEGER NOT NULL,
      distanceMeters REAL,
      pickupName TEXT NOT NULL,
      pickupLat REAL NOT NULL,
      pickupLng REAL NOT NULL,
      destinationName TEXT NOT NULL,
      destLat REAL NOT NULL,
      destLng REAL NOT NULL,
      scheduledTimeLabel TEXT,
      rideType TEXT NOT NULL DEFAULT 'private',
      seatCount INTEGER NOT NULL DEFAULT 1,
      passengerCount INTEGER NOT NULL DEFAULT 1,
      seatCapacity INTEGER NOT NULL DEFAULT 1,
      scheduleType TEXT NOT NULL DEFAULT 'on_demand',
      scheduledDate TEXT,
      scheduledDepartureAt INTEGER,
      latestArrivalAt INTEGER,
      dispatchAt INTEGER,
      scheduleGroupKey TEXT,
      farePreviewNaira INTEGER,
      farePreviewMessage TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      acceptedAt INTEGER,
      dismissedAt INTEGER,
      withdrawnAt INTEGER
    );

    CREATE INDEX IF NOT EXISTS driver_offers_driver_status_created_idx
      ON driver_offers(driverId, status, createdAt DESC);
    CREATE INDEX IF NOT EXISTS driver_offers_ride_status_created_idx
      ON driver_offers(rideId, status, createdAt DESC);
    CREATE INDEX IF NOT EXISTS driver_offers_pending_created_idx
      ON driver_offers(createdAt, id)
      WHERE status = 'pending';
    CREATE UNIQUE INDEX IF NOT EXISTS driver_offers_active_unique_idx
      ON driver_offers(rideId, driverId)
      WHERE status = 'pending';

    CREATE TABLE IF NOT EXISTS ride_search_state (
      rideId TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      currentStep INTEGER NOT NULL,
      maxStep INTEGER NOT NULL,
      currentRadiusMeters REAL NOT NULL,
      maxRadiusMeters REAL NOT NULL,
      notifiedDriversCount INTEGER NOT NULL DEFAULT 0,
      lastNotifiedAt INTEGER,
      lastNotifiedStep INTEGER,
      lastExpandedAt INTEGER,
      nextExpansionAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS ride_search_state_status_next_expansion_idx
      ON ride_search_state(status, nextExpansionAt);
    CREATE INDEX IF NOT EXISTS ride_search_state_status_updated_idx
      ON ride_search_state(status, updatedAt DESC);

    CREATE TABLE IF NOT EXISTS outbox_events (
      id TEXT PRIMARY KEY,
      aggregateType TEXT NOT NULL,
      aggregateId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      payloadJson TEXT NOT NULL,
      dedupeKey TEXT,
      status TEXT NOT NULL,
      attemptCount INTEGER NOT NULL DEFAULT 0,
      availableAt INTEGER NOT NULL,
      lockedAt INTEGER,
      lockedBy TEXT,
      lockToken TEXT,
      lastError TEXT,
      createdAt INTEGER NOT NULL,
      processedAt INTEGER
    );

    CREATE INDEX IF NOT EXISTS outbox_events_status_available_created_idx
      ON outbox_events(status, availableAt, createdAt);
    CREATE INDEX IF NOT EXISTS outbox_events_processing_locked_created_idx
      ON outbox_events(lockedAt, createdAt)
      WHERE status = 'processing';
    CREATE INDEX IF NOT EXISTS outbox_events_aggregate_idx
      ON outbox_events(aggregateType, aggregateId, createdAt DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS outbox_events_dedupe_key_unique_idx
      ON outbox_events(dedupeKey)
      WHERE dedupeKey IS NOT NULL;

    CREATE TABLE IF NOT EXISTS notification_attempts (
      id TEXT PRIMARY KEY,
      recipientId TEXT NOT NULL,
      notificationType TEXT NOT NULL,
      rideId TEXT,
      eventType TEXT,
      dedupeKey TEXT NOT NULL UNIQUE,
      notificationJson TEXT NOT NULL,
      dataJson TEXT NOT NULL,
      androidJson TEXT NOT NULL,
      apnsJson TEXT NOT NULL DEFAULT 'null',
      targetTokensJson TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,
      attemptCount INTEGER NOT NULL DEFAULT 0,
      maxAttempts INTEGER NOT NULL DEFAULT 20,
      expiresAt INTEGER,
      availableAt INTEGER NOT NULL,
      lockedAt INTEGER,
      lockedBy TEXT,
      lockToken TEXT,
      lastError TEXT,
      lastErrorCode TEXT,
      lastAttemptAt INTEGER,
      sentAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS notification_attempts_status_available_created_idx
      ON notification_attempts(status, availableAt, createdAt);
    CREATE INDEX IF NOT EXISTS notification_attempts_processing_locked_created_idx
      ON notification_attempts(lockedAt, createdAt)
      WHERE status = 'processing';
    CREATE INDEX IF NOT EXISTS notification_attempts_ride_idx
      ON notification_attempts(rideId, createdAt DESC);

    CREATE TABLE IF NOT EXISTS worker_runtime_status (
      workerId TEXT PRIMARY KEY,
      releaseEnv TEXT NOT NULL,
      status TEXT NOT NULL,
      processingEnabled INTEGER NOT NULL DEFAULT 0,
      startedAt INTEGER NOT NULL,
      lastHeartbeatAt INTEGER,
      lastClaimAt INTEGER,
      lastClaimedCount INTEGER,
      lastProcessedEventAt INTEGER,
      lastProcessedEventId TEXT,
      lastProcessedEventType TEXT,
      lastReconcileAt INTEGER,
      lastReconcileDueCount INTEGER,
      lastReconcileEnqueuedCount INTEGER,
      lastErrorAt INTEGER,
      lastError TEXT,
      stopRequestedAt INTEGER,
      stoppedAt INTEGER,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS worker_runtime_status_updated_idx
      ON worker_runtime_status(updatedAt DESC);
    CREATE INDEX IF NOT EXISTS worker_runtime_status_heartbeat_idx
      ON worker_runtime_status(lastHeartbeatAt DESC);

    CREATE TABLE IF NOT EXISTS worker_health_snapshot (
      snapshotKey TEXT PRIMARY KEY,
      lastReconcileAt INTEGER,
      lastReconcileDurationMs INTEGER,
      lastReconcileDueCount INTEGER,
      lastReconcileEnqueuedCount INTEGER,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worker_event_type_metrics (
      eventType TEXT PRIMARY KEY,
      processedCount INTEGER NOT NULL DEFAULT 0,
      failedCount INTEGER NOT NULL DEFAULT 0,
      retriedCount INTEGER NOT NULL DEFAULT 0,
      lostClaimCount INTEGER NOT NULL DEFAULT 0,
      lastFailureAt INTEGER,
      lastFailureMessage TEXT,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS worker_event_type_metrics_updated_idx
      ON worker_event_type_metrics(updatedAt DESC, eventType ASC);

    CREATE TABLE IF NOT EXISTS worker_claim_conflicts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workerId TEXT,
      eventType TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS worker_claim_conflicts_created_idx
      ON worker_claim_conflicts(createdAt DESC);
    CREATE INDEX IF NOT EXISTS worker_claim_conflicts_event_created_idx
      ON worker_claim_conflicts(eventType, createdAt DESC);
  `);

  // Forward-only migrations for existing SQLite databases.
  const alterIfMissing = (sql) => {
    try {
      db.exec(sql);
    } catch (_) {
      // Ignore if the column already exists.
    }
  };

  alterIfMissing("ALTER TABLE rides ADD COLUMN driverToPickupMeters REAL;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN rideStateVersion INTEGER NOT NULL DEFAULT 0;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN pickupToDestinationMeters REAL;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN totalMeters REAL;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN pickupId TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN destinationId TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN routeBaseFareNaira INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN driverPickupSurchargeNaira INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN fareNaira INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN fareMessage TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN fareCalculatedAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN scheduledTimeLabel TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN completedAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN cancelledAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN rideType TEXT NOT NULL DEFAULT 'private';");
  alterIfMissing("ALTER TABLE rides ADD COLUMN seatCount INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN seatCapacity INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN passengerCount INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN scheduleType TEXT NOT NULL DEFAULT 'on_demand';");
  alterIfMissing("ALTER TABLE rides ADD COLUMN scheduledDate TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN scheduledDepartureAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN latestArrivalAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN dispatchAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN scheduleGroupKey TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN studentStatusDetail TEXT;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN graceWindowEndsAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN keepWaitingUntil INTEGER;");
  alterIfMissing(
    "ALTER TABLE rides ADD COLUMN driverAssignmentFailureStartedAt INTEGER;"
  );
  alterIfMissing("ALTER TABLE rides ADD COLUMN keepWaitingClosedAt INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN suggestedAlternatives TEXT;");
  alterIfMissing("ALTER TABLE ride_passengers ADD COLUMN noShowGraceStartedAt INTEGER;");
  alterIfMissing("ALTER TABLE ride_passengers ADD COLUMN noShowGraceEndsAt INTEGER;");
  alterIfMissing("ALTER TABLE ride_passengers ADD COLUMN paymentStatus TEXT;");
  alterIfMissing("ALTER TABLE ride_passengers ADD COLUMN payableAmountNaira INTEGER;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN rideType TEXT NOT NULL DEFAULT 'private';");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN seatCount INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN passengerCount INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN seatCapacity INTEGER NOT NULL DEFAULT 1;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN scheduleType TEXT NOT NULL DEFAULT 'on_demand';");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN scheduledDate TEXT;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN scheduledDepartureAt INTEGER;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN latestArrivalAt INTEGER;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN dispatchAt INTEGER;");
  alterIfMissing("ALTER TABLE driver_offers ADD COLUMN scheduleGroupKey TEXT;");
  alterIfMissing("ALTER TABLE driver_locations ADD COLUMN sampledAt INTEGER;");
  alterIfMissing("ALTER TABLE outbox_events ADD COLUMN lockToken TEXT;");
  alterIfMissing("ALTER TABLE notification_attempts ADD COLUMN targetTokensJson TEXT NOT NULL DEFAULT '[]';");
  alterIfMissing("ALTER TABLE user_fcm_tokens ADD COLUMN audience TEXT;");

  alterIfMissing('ALTER TABLE notification_attempts ADD COLUMN apnsJson TEXT NOT NULL DEFAULT \'null\';');
  alterIfMissing('ALTER TABLE notification_attempts ADD COLUMN expiresAt INTEGER;');
  alterIfMissing("ALTER TABLE shared_scheduled_booking_attempts ADD COLUMN pickupId TEXT;");
  alterIfMissing("ALTER TABLE shared_scheduled_booking_attempts ADD COLUMN pickupName TEXT;");
  alterIfMissing("ALTER TABLE shared_scheduled_booking_attempts ADD COLUMN destinationId TEXT;");
  alterIfMissing("ALTER TABLE shared_scheduled_booking_attempts ADD COLUMN destinationName TEXT;");
  alterIfMissing("ALTER TABLE shared_scheduled_booking_attempts ADD COLUMN scheduledTimeLabel TEXT;");

  db.exec(`
    UPDATE shared_scheduled_booking_attempts
    SET pickupId = COALESCE(
          pickupId,
          (SELECT rides.pickupId FROM rides WHERE rides.id = rideId)
        ),
        pickupName = COALESCE(
          pickupName,
          (SELECT rides.pickupName FROM rides WHERE rides.id = rideId)
        ),
        destinationId = COALESCE(
          destinationId,
          (SELECT rides.destinationId FROM rides WHERE rides.id = rideId)
        ),
        destinationName = COALESCE(
          destinationName,
          (SELECT rides.destinationName FROM rides WHERE rides.id = rideId)
        ),
        scheduledTimeLabel = COALESCE(
          scheduledTimeLabel,
          (SELECT rides.scheduledTimeLabel FROM rides WHERE rides.id = rideId)
        )
    WHERE rideId IS NOT NULL
      AND (
        pickupId IS NULL OR pickupName IS NULL
        OR destinationId IS NULL OR destinationName IS NULL
        OR scheduledTimeLabel IS NULL
      );
  `);

  const driverOfferDistanceColumn = db
    .prepare("PRAGMA table_info(driver_offers)")
    .all()
    .find((column) => column.name === "distanceMeters");
  if (driverOfferDistanceColumn?.notnull === 1) {
    db.exec(`
      BEGIN IMMEDIATE;

      ALTER TABLE driver_offers
        RENAME TO driver_offers_distance_required;

      CREATE TABLE driver_offers (
        id TEXT PRIMARY KEY,
        rideId TEXT NOT NULL,
        driverId TEXT NOT NULL,
        status TEXT NOT NULL,
        searchStep INTEGER NOT NULL,
        distanceMeters REAL,
        pickupName TEXT NOT NULL,
        pickupLat REAL NOT NULL,
        pickupLng REAL NOT NULL,
        destinationName TEXT NOT NULL,
        destLat REAL NOT NULL,
        destLng REAL NOT NULL,
        scheduledTimeLabel TEXT,
        rideType TEXT NOT NULL DEFAULT 'private',
        seatCount INTEGER NOT NULL DEFAULT 1,
        passengerCount INTEGER NOT NULL DEFAULT 1,
        seatCapacity INTEGER NOT NULL DEFAULT 1,
        scheduleType TEXT NOT NULL DEFAULT 'on_demand',
        scheduledDate TEXT,
        scheduledDepartureAt INTEGER,
        latestArrivalAt INTEGER,
        dispatchAt INTEGER,
        scheduleGroupKey TEXT,
        farePreviewNaira INTEGER,
        farePreviewMessage TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        acceptedAt INTEGER,
        dismissedAt INTEGER,
        withdrawnAt INTEGER
      );

      INSERT INTO driver_offers (
        id,
        rideId,
        driverId,
        status,
        searchStep,
        distanceMeters,
        pickupName,
        pickupLat,
        pickupLng,
        destinationName,
        destLat,
        destLng,
        scheduledTimeLabel,
        rideType,
        seatCount,
        passengerCount,
        seatCapacity,
        scheduleType,
        scheduledDate,
        scheduledDepartureAt,
        latestArrivalAt,
        dispatchAt,
        scheduleGroupKey,
        farePreviewNaira,
        farePreviewMessage,
        createdAt,
        updatedAt,
        acceptedAt,
        dismissedAt,
        withdrawnAt
      )
      SELECT
        id,
        rideId,
        driverId,
        status,
        searchStep,
        distanceMeters,
        pickupName,
        pickupLat,
        pickupLng,
        destinationName,
        destLat,
        destLng,
        scheduledTimeLabel,
        rideType,
        seatCount,
        passengerCount,
        seatCapacity,
        scheduleType,
        scheduledDate,
        scheduledDepartureAt,
        latestArrivalAt,
        dispatchAt,
        scheduleGroupKey,
        farePreviewNaira,
        farePreviewMessage,
        createdAt,
        updatedAt,
        acceptedAt,
        dismissedAt,
        withdrawnAt
      FROM driver_offers_distance_required;

      DROP TABLE driver_offers_distance_required;

      CREATE INDEX driver_offers_driver_status_created_idx
        ON driver_offers(driverId, status, createdAt DESC);
      CREATE INDEX driver_offers_ride_status_created_idx
        ON driver_offers(rideId, status, createdAt DESC);
      CREATE INDEX driver_offers_pending_created_idx
        ON driver_offers(createdAt, id)
        WHERE status = 'pending';
      CREATE UNIQUE INDEX driver_offers_active_unique_idx
        ON driver_offers(rideId, driverId)
        WHERE status = 'pending';

      COMMIT;
    `);
  }

  const managedLocationsCount =
    db.prepare("SELECT COUNT(*) AS c FROM managed_locations").get()?.c ?? 0;
  if (managedLocationsCount === 0) {
    const seedLocations = loadBundledManagedLocations();
    if (seedLocations.length > 0) {
      const insertSeed = db.prepare(`
        INSERT INTO managed_locations (
          id,
          name,
          lat,
          lng,
          enabled,
          pickupEnabled,
          destinationEnabled,
          sortOrder,
          updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertMany = db.transaction((items) => {
        for (const item of items) {
          insertSeed.run(
            item.id,
            item.name,
            item.lat,
            item.lng,
            item.enabled,
            item.pickupEnabled,
            item.destinationEnabled,
            item.sortOrder,
            item.updatedAt
          );
        }
      });
      insertMany(seedLocations);
    }
  }

  return db;
}

function createSqliteStores({ logger } = {}) {
  const db = createDb();

  const ridesInsert = db.prepare(`
    INSERT INTO rides (
      id,
      pickupId,
      pickupName,
      pickupLat,
      pickupLng,
      destinationId,
      destLat,
      destLng,
      destinationName,
      status,
      rideType,
      seatCount,
      seatCapacity,
      passengerCount,
      scheduleType,
      scheduledDate,
      scheduledDepartureAt,
      latestArrivalAt,
      dispatchAt,
      scheduleGroupKey,
      studentStatusDetail,
      graceWindowEndsAt,
      keepWaitingUntil,
      driverAssignmentFailureStartedAt,
      suggestedAlternatives,
      studentId,
      studentName,
      studentPhone,
      driverId,
      driverName,
      driverPhone,
      vehicleInfo,
      scheduledTimeLabel,
      completedAt,
      cancelledAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ridesById = db.prepare("SELECT * FROM rides WHERE id = ?");
  const ridesWaiting = db.prepare(`
    SELECT *
    FROM rides
    WHERE status = 'waiting'
  `);
  const sharedOpenGroupByRoute = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'on_demand'
      AND status = 'waiting_for_match'
      AND pickupId = ?
      AND destinationId = ?
      AND seatCapacity - seatCount >= ?
    ORDER BY createdAt ASC, updatedAt ASC
    LIMIT 1
  `);
  const sharedOpenGroupBySchedule = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = 'waiting_for_match'
      AND pickupId = ?
      AND destinationId = ?
      AND scheduledDepartureAt = ?
      AND seatCapacity - seatCount >= ?
    ORDER BY createdAt ASC, updatedAt ASC
    LIMIT 1
  `);
  const sharedScheduledReplacementGroupBySchedule = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND pickupId = ?
      AND destinationId = ?
      AND scheduledDepartureAt = ?
      AND seatCapacity - seatCount >= ?
      AND (
        status IN ('accepted', 'waiting', 'scheduled_dispatching', 'waiting_for_match')
      )
      AND COALESCE(studentStatusDetail, '') <> 'grace_window'
    ORDER BY
      CASE status
        WHEN 'accepted' THEN 0
        WHEN 'waiting' THEN 1
        WHEN 'scheduled_dispatching' THEN 2
        WHEN 'waiting_for_match' THEN 3
        ELSE 4
      END,
      createdAt ASC,
      updatedAt ASC
    LIMIT 1
  `);
  const sharedScheduledBatchSeatCount = db.prepare(`
    SELECT COALESCE(SUM(passengers.seatCount), 0) AS totalSeats
    FROM rides
    JOIN ride_passengers AS passengers ON passengers.rideId = rides.id
    WHERE rides.rideType = 'shared'
      AND rides.scheduleType = 'scheduled'
      AND rides.pickupId = ?
      AND rides.destinationId = ?
      AND rides.scheduledDepartureAt = ?
      AND rides.status <> 'cancelled'
      AND passengers.status = 'active'
  `);
  const scheduledDepartureCapacityEnsure = db.prepare(`
    INSERT INTO scheduled_departure_capacity (
      scheduledDepartureAt,
      activeGroupCount,
      updatedAt
    ) VALUES (?, 0, ?)
    ON CONFLICT(scheduledDepartureAt) DO NOTHING
  `);
  const sharedScheduledDepartureGroupCount = db.prepare(`
    SELECT COALESCE(activeGroupCount, 0) AS totalGroups
    FROM scheduled_departure_capacity
    WHERE scheduledDepartureAt = ?
  `);
  const sharedScheduledJoinableGroupByBatch = db.prepare(`
    SELECT id, seatCapacity - seatCount AS remainingSeats
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status IN ('accepted', 'waiting', 'scheduled_dispatching', 'waiting_for_match')
      AND COALESCE(studentStatusDetail, '') <> 'grace_window'
      AND pickupId = ?
      AND destinationId = ?
      AND scheduledDepartureAt = ?
      AND seatCapacity - seatCount >= ?
    ORDER BY createdAt ASC, updatedAt ASC
    LIMIT 1
  `);
  const activePassengerByStudent = db.prepare(`
    SELECT rides.*,
           passengers.id AS passengerId,
           passengers.status AS passengerStatus,
           passengers.seatCount AS passengerSeatCount,
           passengers.paymentStatus AS passengerPaymentStatus,
           passengers.payableAmountNaira AS passengerPayableAmountNaira,
           passengers.studentName AS passengerStudentName,
           passengers.studentPhone AS passengerStudentPhone,
           passengers.noShowGraceStartedAt AS passengerNoShowGraceStartedAt,
           passengers.noShowGraceEndsAt AS passengerNoShowGraceEndsAt,
           passengers.createdAt AS passengerCreatedAt,
           passengers.updatedAt AS passengerUpdatedAt
    FROM ride_passengers AS passengers
    JOIN rides ON rides.id = passengers.rideId
    WHERE passengers.studentId = ?
      AND passengers.status = 'active'
      AND rides.status IN (
        'waiting_for_match',
        'scheduled_confirmed',
        'scheduled_dispatching',
        'waiting',
        'accepted',
        'picked_up',
        'in_progress'
      )
    ORDER BY rides.updatedAt DESC, rides.createdAt DESC
    LIMIT 1
  `);
  const healTerminalPassengerRowsByStudent = db.prepare(`
    UPDATE ride_passengers
       SET status = CASE (
             SELECT rides.status
               FROM rides
              WHERE rides.id = ride_passengers.rideId
           )
             WHEN 'completed' THEN 'completed'
             WHEN 'cancelled' THEN 'cancelled'
             WHEN 'missed' THEN 'missed'
             ELSE status
           END,
           updatedAt = MAX(
             COALESCE(updatedAt, ?),
             COALESCE((
               SELECT rides.updatedAt
                 FROM rides
                WHERE rides.id = ride_passengers.rideId
             ), ?),
             ?
           )
     WHERE studentId = ?
       AND status = 'active'
       AND rideId IN (
         SELECT id
           FROM rides
          WHERE status IN ('completed', 'cancelled', 'missed')
       )
  `);
  const scheduledRideByStudent = db.prepare(`
    SELECT *
    FROM rides
    WHERE studentId = ?
      AND scheduleType = 'scheduled'
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT 1
  `);
  const scheduledPassengerRideByStudent = db.prepare(`
    SELECT rides.*,
           passengers.id AS passengerId,
           passengers.status AS passengerStatus,
           passengers.seatCount AS passengerSeatCount,
           passengers.paymentStatus AS passengerPaymentStatus,
           passengers.payableAmountNaira AS passengerPayableAmountNaira,
           passengers.studentName AS passengerStudentName,
           passengers.studentPhone AS passengerStudentPhone,
           passengers.noShowGraceStartedAt AS passengerNoShowGraceStartedAt,
           passengers.noShowGraceEndsAt AS passengerNoShowGraceEndsAt,
           passengers.createdAt AS passengerCreatedAt,
           passengers.updatedAt AS passengerUpdatedAt
    FROM ride_passengers AS passengers
    JOIN rides ON rides.id = passengers.rideId
    WHERE passengers.studentId = ?
      AND rides.scheduleType = 'scheduled'
    ORDER BY rides.updatedAt DESC, rides.createdAt DESC
    LIMIT 1
  `);
  const ridePassengerInsert = db.prepare(`
    INSERT INTO ride_passengers (
      id,
      rideId,
      studentId,
      studentName,
      studentPhone,
      seatCount,
      paymentStatus,
      payableAmountNaira,
      status,
      noShowGraceStartedAt,
      noShowGraceEndsAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const sharedScheduledAttemptInsert = db.prepare(`
    INSERT INTO shared_scheduled_booking_attempts (
      id, requestId, studentId, rideId, passengerId, attemptedAt,
      scheduledDepartureAt, outcome, groupedAt, pickupId, pickupName,
      destinationId, destinationName, scheduledTimeLabel, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ridePassengersActiveByRide = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ? AND status = 'active'
    ORDER BY createdAt ASC, id ASC
  `);
  const ridePassengersByRide = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ?
    ORDER BY createdAt ASC, id ASC
  `);
  const ridePassengerActiveByRideStudent = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ?
      AND studentId = ?
      AND status = 'active'
    LIMIT 1
  `);
  const ridePassengerByRideStudent = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ?
      AND studentId = ?
    ORDER BY createdAt DESC, id DESC
    LIMIT 1
  `);
  const ridePassengerMarkStatus = db.prepare(`
    UPDATE ride_passengers
    SET status = ?,
        updatedAt = ?
    WHERE id = ?
      AND status = 'active'
  `);
  const ridePassengerByRideId = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ?
      AND id = ?
    LIMIT 1
  `);
  const ridePassengerPaymentAllocationUpdate = db.prepare(`
    UPDATE ride_passengers
    SET payableAmountNaira = ?,
        paymentStatus = CASE
          WHEN ? IS NULL THEN NULL
          WHEN paymentStatus IS NULL OR TRIM(paymentStatus) = '' THEN 'pending'
          ELSE paymentStatus
        END,
        updatedAt = ?
    WHERE rideId = ?
      AND id = ?
  `);
  const ridePassengerOpenNoShowGrace = db.prepare(`
    UPDATE ride_passengers
    SET noShowGraceStartedAt = ?,
        noShowGraceEndsAt = ?,
        updatedAt = ?
    WHERE rideId = ?
      AND id = ?
      AND status = 'active'
      AND noShowGraceEndsAt IS NULL
  `);
  const ridePassengerMarkNoShow = db.prepare(`
    UPDATE ride_passengers
    SET status = 'missed',
        updatedAt = ?
    WHERE rideId = ?
      AND id = ?
      AND status = 'active'
      AND noShowGraceEndsAt IS NOT NULL
      AND noShowGraceEndsAt <= ?
  `);
  const rideActivePassengerCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM ride_passengers
    WHERE rideId = ?
      AND status = 'active'
  `);
  const rideActivePassengerTotals = db.prepare(`
    SELECT COALESCE(SUM(seatCount), 0) AS totalSeats,
           COUNT(*) AS passengerCount
    FROM ride_passengers
    WHERE rideId = ?
      AND status = 'active'
  `);
  const rideActivePassengerPrimary = db.prepare(`
    SELECT *
    FROM ride_passengers
    WHERE rideId = ?
      AND status = 'active'
    ORDER BY createdAt ASC
    LIMIT 1
  `);
  const rideSharedActivePassengerSummaryUpdate = db.prepare(`
    UPDATE rides
    SET seatCount = ?,
        passengerCount = ?,
        studentId = ?,
        studentName = ?,
        studentPhone = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
  `);
  const rideTouchStateVersion = db.prepare(`
    UPDATE rides
    SET rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
  `);
  const ridePassengersMarkActiveByRideStatus = db.prepare(`
    UPDATE ride_passengers
    SET status = ?,
        updatedAt = ?
    WHERE rideId = ?
      AND status = 'active'
  `);
  const rideSharedTotalsUpdate = db.prepare(`
    UPDATE rides
    SET seatCount = ?,
        passengerCount = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
  `);
  const rideSharedScheduledReopenAfterSeatCancel = db.prepare(`
    UPDATE rides
    SET status = 'waiting_for_match',
        studentStatusDetail = NULL,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        seatCount = ?,
        passengerCount = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND status = 'scheduled_confirmed'
      AND rideType = 'shared'
      AND scheduleType = 'scheduled'
  `);
  const rideSharedSeatCancelKeepStatus = db.prepare(`
    UPDATE rides
    SET seatCount = ?,
        passengerCount = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND rideType = 'shared'
      AND (
        status = 'waiting_for_match'
        OR (
          scheduleType = 'scheduled'
          AND status IN ('scheduled_dispatching', 'waiting', 'accepted')
        )
      )
  `);
  const rideSharedDispatch = db.prepare(`
    UPDATE rides
    SET status = 'waiting',
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND status = 'waiting_for_match'
      AND rideType = 'shared'
  `);
  const rideSharedScheduledConfirm = db.prepare(`
    UPDATE rides
    SET status = 'scheduled_confirmed',
        studentStatusDetail = 'driver_assignment_pending',
        suggestedAlternatives = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND status = 'waiting_for_match'
      AND rideType = 'shared'
      AND scheduleType = 'scheduled'
  `);
  const scheduledDispatchDueRides = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = 'scheduled_confirmed'
      AND dispatchAt <= ?
    ORDER BY dispatchAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledDispatchClaimRide = db.prepare(`
    UPDATE rides
    SET status = 'scheduled_dispatching',
        updatedAt = ?
    WHERE id = ?
      AND rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = 'scheduled_confirmed'
  `);
  const scheduledDispatchMarkWaiting = db.prepare(`
    UPDATE rides
    SET status = 'waiting',
        studentStatusDetail = 'assigning_driver',
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = 'scheduled_dispatching'
  `);
  const rideSharedCancelIfEmpty = db.prepare(`
    UPDATE rides
    SET status = 'cancelled',
        seatCount = 0,
        passengerCount = 0,
        studentStatusDetail = NULL,
        graceWindowEndsAt = NULL,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        cancelledAt = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND (
        status = 'waiting_for_match'
        OR (
          scheduleType = 'scheduled'
          AND status IN ('scheduled_confirmed', 'scheduled_dispatching', 'waiting', 'accepted')
        )
      )
      AND rideType = 'shared'
      AND NOT EXISTS (
        SELECT 1
        FROM ride_passengers
        WHERE rideId = rides.id AND status = 'active'
      )
  `);
  const ridesAccept = db.prepare(`
    UPDATE rides
    SET status = 'accepted',
        studentStatusDetail = CASE
          WHEN scheduleType = 'scheduled' THEN 'driver_assigned'
          ELSE NULL
        END,
        graceWindowEndsAt = NULL,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        driverId = ?,
        driverName = ?,
        driverPhone = ?,
        vehicleInfo = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ? AND status = 'waiting'
  `);
  const ridesUpdateStatus = db.prepare(`
    UPDATE rides
    SET status = ?,
        studentStatusDetail = CASE
          WHEN ? = 'missed' THEN 'missed_ride'
          ELSE NULL
        END,
        graceWindowEndsAt = CASE
          WHEN ? = 'missed' THEN NULL
          ELSE graceWindowEndsAt
        END,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        completedAt = COALESCE(?, completedAt),
        cancelledAt = COALESCE(?, cancelledAt),
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
  `);
  const ridesOpenGraceWindow = db.prepare(`
    UPDATE rides
    SET studentStatusDetail = 'grace_window',
        graceWindowEndsAt = ?,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND status = 'accepted'
      AND scheduleType = 'scheduled'
      AND driverId = ?
      AND scheduledDepartureAt IS NOT NULL
      AND scheduledDepartureAt <= ?
  `);
  const ridesAdminPatchScheduledAuditFields = db.prepare(`
    UPDATE rides
    SET status = ?,
        studentStatusDetail = ?,
        graceWindowEndsAt = ?,
        keepWaitingUntil = ?,
        driverAssignmentFailureStartedAt = ?,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = ?,
        scheduledDate = ?,
        scheduledDepartureAt = ?,
        latestArrivalAt = ?,
        dispatchAt = ?,
        scheduleGroupKey = ?,
        scheduledTimeLabel = ?,
        completedAt = NULL,
        cancelledAt = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND scheduleType = 'scheduled'
  `);
  const scheduledGraceWindowDueRides = db.prepare(`
    SELECT *
    FROM rides
    WHERE scheduleType = 'scheduled'
      AND status = 'accepted'
      AND studentStatusDetail = 'grace_window'
      AND graceWindowEndsAt IS NOT NULL
      AND graceWindowEndsAt <= ?
    ORDER BY graceWindowEndsAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledGraceWindowMarkMissed = db.prepare(`
    UPDATE rides
    SET status = 'missed',
        studentStatusDetail = 'missed_ride',
        graceWindowEndsAt = NULL,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND scheduleType = 'scheduled'
      AND status = 'accepted'
      AND studentStatusDetail = 'grace_window'
      AND graceWindowEndsAt IS NOT NULL
      AND graceWindowEndsAt <= ?
  `);
  const scheduledLifecyclePickupApproaching10mDue = db.prepare(`
    SELECT *
    FROM rides
    WHERE scheduleType = 'scheduled'
      AND status = 'accepted'
      AND scheduledDepartureAt IS NOT NULL
      AND scheduledDepartureAt - ? <= ?
      AND scheduledDepartureAt > ?
      AND COALESCE(studentStatusDetail, '') NOT IN (
        'pickup_approaching_10m',
        'grace_window',
        'missed_ride',
        'ride_completed',
        'cancelled'
      )
    ORDER BY scheduledDepartureAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledLifecyclePickupApproaching20mDue = db.prepare(`
    SELECT *
    FROM rides
    WHERE scheduleType = 'scheduled'
      AND status = 'accepted'
      AND scheduledDepartureAt IS NOT NULL
      AND scheduledDepartureAt - ? <= ?
      AND scheduledDepartureAt - ? > ?
      AND COALESCE(studentStatusDetail, '') NOT IN (
        'pickup_approaching_20m',
        'pickup_approaching_10m',
        'grace_window',
        'missed_ride',
        'ride_completed',
        'cancelled'
      )
    ORDER BY scheduledDepartureAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledLifecycleMatchingFailedDue = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = 'waiting_for_match'
      AND scheduledDepartureAt IS NOT NULL
      AND scheduledDepartureAt - ? <= ?
      AND COALESCE(studentStatusDetail, '') <> 'matching_failed'
    ORDER BY scheduledDepartureAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledLifecycleDriverAssignmentFailedDue = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status IN ('scheduled_dispatching', 'waiting')
      AND scheduledDepartureAt IS NOT NULL
      AND scheduledDepartureAt - ? <= ?
      AND COALESCE(studentStatusDetail, '') <> 'driver_assignment_failed'
    ORDER BY scheduledDepartureAt ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledLifecycleKeepWaitingCloseDue = db.prepare(`
    SELECT *
    FROM rides
    WHERE rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status IN ('scheduled_dispatching', 'waiting')
      AND studentStatusDetail = 'driver_assignment_failed'
      AND keepWaitingUntil IS NOT NULL
      AND keepWaitingUntil <= ?
      AND keepWaitingClosedAt IS NULL
    ORDER BY keepWaitingUntil ASC, updatedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const scheduledLifecycleSetDetail = db.prepare(`
    UPDATE rides
    SET studentStatusDetail = ?,
        keepWaitingUntil = ?,
        driverAssignmentFailureStartedAt = ?,
        keepWaitingClosedAt = NULL,
        suggestedAlternatives = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND scheduleType = 'scheduled'
      AND status = ?
      AND COALESCE(studentStatusDetail, '') <> ?
  `);
  const scheduledLifecycleCloseKeepWaiting = db.prepare(`
    UPDATE rides
    SET keepWaitingClosedAt = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
      AND rideType = 'shared'
      AND scheduleType = 'scheduled'
      AND status = ?
      AND studentStatusDetail = 'driver_assignment_failed'
      AND keepWaitingClosedAt IS NULL
  `);
  const ridesSetFareDetails = db.prepare(`
    UPDATE rides
    SET driverToPickupMeters = ?,
        pickupToDestinationMeters = NULL,
        totalMeters = NULL,
        routeBaseFareNaira = ?,
        driverPickupSurchargeNaira = ?,
        fareNaira = ?,
        fareMessage = ?,
        fareCalculatedAt = ?,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ?
  `);
  const ridesRevertToWaiting = db.prepare(`
    UPDATE rides
    SET status = 'waiting',
        studentStatusDetail = NULL,
        graceWindowEndsAt = NULL,
        keepWaitingUntil = NULL,
        driverAssignmentFailureStartedAt = NULL,
        driverId = NULL,
        driverName = NULL,
        driverPhone = NULL,
        vehicleInfo = NULL,
        driverToPickupMeters = NULL,
        pickupToDestinationMeters = NULL,
        totalMeters = NULL,
        routeBaseFareNaira = NULL,
        driverPickupSurchargeNaira = NULL,
        fareNaira = NULL,
        fareMessage = NULL,
        fareCalculatedAt = NULL,
        completedAt = NULL,
        cancelledAt = NULL,
        rideStateVersion = rideStateVersion + 1,
        updatedAt = ?
    WHERE id = ? AND status = 'accepted' AND driverId = ?
  `);
  const ridesCompletedCountByStudent = db.prepare(`
    SELECT COUNT(*) AS c
    FROM rides
    WHERE studentId = ? AND status = 'completed'
  `);
  const ridesLatestActiveByStudent = db.prepare(`
    SELECT *
    FROM rides
    WHERE studentId = ?
      AND status IN (?, ?, ?, ?, ?, ?, ?)
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT 1
  `);
  const ridesLatestActiveByDriver = db.prepare(`
    SELECT *
    FROM rides
    WHERE driverId = ?
      AND status IN (?, ?, ?, ?, ?, ?, ?)
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT 1
  `);
  const ridesByDriverStatuses = db.prepare(`
    SELECT *
    FROM rides
    WHERE driverId = ?
      AND status IN (?, ?, ?, ?, ?, ?, ?)
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT ?
  `);
  const ridesActiveCountByDriverForAcceptance = db.prepare(`
    SELECT COUNT(*) AS c
    FROM rides
    WHERE driverId = ?
      AND status IN ('accepted', 'picked_up', 'in_progress')
  `);
  const ridesByStatuses = db.prepare(`
    SELECT *
    FROM rides
    WHERE status IN (${["?", "?", "?", "?", "?", "?", "?"].join(", ")})
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT ?
  `);

  const pickupInsert = db.prepare(`
    INSERT INTO pickup_points (id, name, lat, lng, createdAt, createdBy)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const pickupAll = db.prepare(`
    SELECT id, name, lat, lng, createdAt
    FROM pickup_points
    ORDER BY createdAt DESC
    LIMIT 2000
  `);
  const pickupSince = db.prepare(`
    SELECT id, name, lat, lng, createdAt
    FROM pickup_points
    WHERE createdAt > ?
    ORDER BY createdAt DESC
    LIMIT 2000
  `);
  const managedLocationsEnabled = db.prepare(`
    SELECT id, name, lat, lng, enabled, pickupEnabled, destinationEnabled, sortOrder, updatedAt
    FROM managed_locations
    WHERE enabled = 1
    ORDER BY sortOrder ASC, LOWER(name) ASC
  `);

  const fcmUpsert = db.prepare(`
    INSERT INTO user_fcm_tokens (uid, token, platform, audience, updatedAt)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET
      uid = excluded.uid,
      platform = excluded.platform,
      audience = excluded.audience,
      updatedAt = excluded.updatedAt
  `);
  const fcmTokensForUid = db.prepare(
    "SELECT token FROM user_fcm_tokens WHERE uid = ? ORDER BY updatedAt DESC LIMIT 50"
  );
  const fcmCampaignRecipients = db.prepare(`
    SELECT uid, token, platform, audience, updatedAt
    FROM user_fcm_tokens
    WHERE audience = ? AND updatedAt >= ? AND updatedAt <= ?
    ORDER BY updatedAt DESC
    LIMIT ? OFFSET ?
  `);
  const fcmDeleteToken = db.prepare("DELETE FROM user_fcm_tokens WHERE token = ?");
  const fcmDeleteTokenForUid = db.prepare(
    'DELETE FROM user_fcm_tokens WHERE uid = ? AND token = ?'
  );
  const campaignRunByKey = db.prepare(`
    SELECT * FROM campaign_notification_runs
    WHERE campaignKey = ? AND slot = ? AND localDate = ?
    LIMIT 1
  `);
  const campaignRunById = db.prepare("SELECT * FROM campaign_notification_runs WHERE id = ? LIMIT 1");
  const campaignRunInsert = db.prepare(`
    INSERT OR IGNORE INTO campaign_notification_runs (
      id, campaignKey, slot, localDate, status, dueAt, expiresAt, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
  `);
  const campaignRunRefresh = db.prepare(`
    UPDATE campaign_notification_runs
       SET dueAt = ?, expiresAt = ?, updatedAt = ?
     WHERE campaignKey = ? AND slot = ? AND localDate = ? AND status <> 'completed'
  `);
  const campaignRunClaim = db.prepare(`
    UPDATE campaign_notification_runs
       SET status = 'processing', lockedAt = ?, lockedBy = ?, updatedAt = ?
     WHERE id = ?
       AND (status IN ('pending', 'failed') OR (status = 'processing' AND lockedAt <= ?))
  `);
  const campaignRunComplete = db.prepare(`
    UPDATE campaign_notification_runs
       SET status = 'completed', scannedCount = ?, sentCount = ?, failedCount = ?, completedAt = ?, updatedAt = ?
     WHERE id = ? AND lockedBy = ?
  `);
  const campaignRunFail = db.prepare(`
    UPDATE campaign_notification_runs
       SET status = 'failed', lastError = ?, updatedAt = ?
     WHERE id = ? AND lockedBy = ?
  `);
  const campaignDeliveryUpsert = db.prepare(`
    INSERT INTO campaign_notification_deliveries (
      runId, uid, tokenHash, status, errorCode, errorMessage, sentAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(runId, tokenHash) DO UPDATE SET
      uid = excluded.uid,
      status = excluded.status,
      errorCode = excluded.errorCode,
      errorMessage = excluded.errorMessage,
      sentAt = excluded.sentAt,
      updatedAt = excluded.updatedAt
  `);
  const appConfigByKey = db.prepare(`
    SELECT key, valueText, valueInt, updatedAt
    FROM app_config
    WHERE key = ?
    LIMIT 1
  `);
  const userEntitlementByUserId = db.prepare(`
    SELECT userId, freeCompletedRidesLimit, paywallDisabled, updatedAt
    FROM user_entitlements
    WHERE userId = ?
    LIMIT 1
  `);
  const subscriptionByUserId = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE userId = ?
    LIMIT 1
  `);
  const subscriptionByBillingEmail = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE billingEmail = ?
    ORDER BY updatedAt DESC
    LIMIT 1
  `);
  const subscriptionByTxRef = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE lastTxRef = ?
    LIMIT 1
  `);
  const subscriptionByFlutterwaveSubscriptionId = db.prepare(`
    SELECT *
    FROM subscriptions
    WHERE flutterwaveSubscriptionId = ?
    LIMIT 1
  `);
  const subscriptionUpsert = db.prepare(`
    INSERT INTO subscriptions (
      userId,
      billingEmail,
      status,
      provider,
      paymentPlanId,
      flutterwaveSubscriptionId,
      flutterwaveCustomerId,
      lastTxRef,
      startedAt,
      currentPeriodEnd,
      cancelledAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(userId) DO UPDATE SET
      billingEmail = excluded.billingEmail,
      status = excluded.status,
      provider = excluded.provider,
      paymentPlanId = excluded.paymentPlanId,
      flutterwaveSubscriptionId = excluded.flutterwaveSubscriptionId,
      flutterwaveCustomerId = excluded.flutterwaveCustomerId,
      lastTxRef = excluded.lastTxRef,
      startedAt = excluded.startedAt,
      currentPeriodEnd = excluded.currentPeriodEnd,
      cancelledAt = excluded.cancelledAt,
      updatedAt = excluded.updatedAt
  `);
  const subscriptionMarkActive = db.prepare(`
    UPDATE subscriptions
    SET billingEmail = ?,
        status = 'active',
        paymentPlanId = ?,
        flutterwaveSubscriptionId = ?,
        flutterwaveCustomerId = ?,
        lastTxRef = ?,
        startedAt = COALESCE(startedAt, ?),
        currentPeriodEnd = ?,
        cancelledAt = NULL,
        updatedAt = ?
    WHERE userId = ?
  `);
  const subscriptionMarkCancelled = db.prepare(`
    UPDATE subscriptions
    SET status = 'cancelled',
        cancelledAt = ?,
        updatedAt = ?
    WHERE userId = ?
  `);
  const subscriptionMarkPastDue = db.prepare(`
    UPDATE subscriptions
    SET status = 'past_due',
        updatedAt = ?
    WHERE userId = ?
  `);
  const subscriptionMarkInactive = db.prepare(`
    UPDATE subscriptions
    SET status = 'inactive',
        currentPeriodEnd = NULL,
        cancelledAt = NULL,
        updatedAt = ?
    WHERE userId = ?
  `);
  const billingEventInsert = db.prepare(`
    INSERT OR REPLACE INTO billing_events (
      id,
      userId,
      subscriptionUserId,
      eventType,
      provider,
      txRef,
      flutterwaveTransactionId,
      payloadJson,
      createdAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const driverUpsert = db.prepare(`
    INSERT INTO driver_locations (driverId, lat, lng, sampledAt, updatedAt, available)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(driverId) DO UPDATE SET
      lat = excluded.lat,
      lng = excluded.lng,
      sampledAt = excluded.sampledAt,
      updatedAt = excluded.updatedAt,
      available = excluded.available
  `);
  const driversSinceInBounds = db.prepare(`
    SELECT driverId, lat, lng, sampledAt, updatedAt, available
    FROM driver_locations
    WHERE available = 1
      AND updatedAt >= ?
      AND lat BETWEEN ? AND ?
      AND lng BETWEEN ? AND ?
    LIMIT ?
  `);
  const driversAvailableSince = db.prepare(`
    SELECT driverId, lat, lng, sampledAt, updatedAt, available
    FROM driver_locations
    ORDER BY updatedAt DESC, driverId ASC
  `);
  const driverById = db.prepare(`
    SELECT driverId, lat, lng, sampledAt, updatedAt, available
    FROM driver_locations
    WHERE driverId = ?
    LIMIT 1
  `);
  const driverAll = db.prepare(`
    SELECT driverId, lat, lng, sampledAt, updatedAt, available
    FROM driver_locations
    ORDER BY updatedAt DESC, driverId ASC
  `);
  const driverDeleteById = db.prepare(`
    DELETE FROM driver_locations
    WHERE driverId = ?
  `);
  const rideNotificationsByRideId = db.prepare(`
    SELECT rideId, driverId, lastNotifiedStep, lastNotifiedAt
    FROM ride_notifications
    WHERE rideId = ?
  `);
  const rideNotificationUpsert = db.prepare(`
    INSERT INTO ride_notifications (rideId, driverId, lastNotifiedStep, lastNotifiedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(rideId, driverId) DO UPDATE SET
      lastNotifiedStep = excluded.lastNotifiedStep,
      lastNotifiedAt = excluded.lastNotifiedAt
  `);
  const driverOffersByRideId = db.prepare(`
    SELECT *
    FROM driver_offers
    WHERE rideId = ?
    ORDER BY createdAt ASC, id ASC
  `);
  const driverOffersPendingByRideId = db.prepare(`
    SELECT *
    FROM driver_offers
    WHERE rideId = ?
      AND status = 'pending'
    ORDER BY createdAt ASC, id ASC
  `);
  const pendingDriverOffersByDriverId = db.prepare(`
    SELECT offers.*
    FROM driver_offers AS offers
    JOIN rides AS rides
      ON rides.id = offers.rideId
    WHERE offers.driverId = ?
      AND offers.status = 'pending'
      AND rides.status = 'waiting'
    ORDER BY offers.createdAt DESC, offers.id DESC
    LIMIT ?
  `);
  const driverOfferById = db.prepare(`
    SELECT *
    FROM driver_offers
    WHERE id = ?
    LIMIT 1
  `);
  const missingDriverOfferCreatedEventCandidates = db.prepare(`
    SELECT offers.*
    FROM driver_offers AS offers
    JOIN rides AS rides
      ON rides.id = offers.rideId
    LEFT JOIN outbox_events AS events
      ON events.dedupeKey = 'driver_offer.created:' || offers.id
    WHERE offers.status = 'pending'
      AND rides.status = 'waiting'
      AND events.id IS NULL
    ORDER BY offers.createdAt ASC, offers.id ASC
    LIMIT ?
  `);
  const driverOfferPendingByRideDriver = db.prepare(`
    SELECT *
    FROM driver_offers
    WHERE rideId = ? AND driverId = ? AND status = 'pending'
    ORDER BY createdAt DESC, id DESC
    LIMIT 1
  `);
  const driverOfferInsert = db.prepare(`
    INSERT INTO driver_offers (
      id,
      rideId,
      driverId,
      status,
      searchStep,
      distanceMeters,
      pickupName,
      pickupLat,
      pickupLng,
      destinationName,
      destLat,
      destLng,
      scheduledTimeLabel,
      rideType,
      seatCount,
      passengerCount,
      seatCapacity,
      scheduleType,
      scheduledDate,
      scheduledDepartureAt,
      latestArrivalAt,
      dispatchAt,
      scheduleGroupKey,
      farePreviewNaira,
      farePreviewMessage,
      createdAt,
      updatedAt,
      acceptedAt,
      dismissedAt,
      withdrawnAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const driverOfferAccept = db.prepare(`
    UPDATE driver_offers
    SET status = 'accepted',
        updatedAt = ?,
        acceptedAt = ?,
        withdrawnAt = NULL,
        dismissedAt = NULL
    WHERE rideId = ?
      AND driverId = ?
      AND status = 'pending'
  `);
  const driverOfferWithdrawSiblings = db.prepare(`
    UPDATE driver_offers
    SET status = 'withdrawn',
        updatedAt = ?,
        withdrawnAt = ?
    WHERE rideId = ?
      AND driverId <> ?
      AND status = 'pending'
  `);
  const driverOfferWithdrawPendingByRide = db.prepare(`
    UPDATE driver_offers
    SET status = 'withdrawn',
        updatedAt = ?,
        withdrawnAt = ?
    WHERE rideId = ?
      AND status = 'pending'
  `);
  const driverOfferRefreshPendingSnapshotsByRide = db.prepare(`
    UPDATE driver_offers
    SET pickupName = ?,
        pickupLat = ?,
        pickupLng = ?,
        destinationName = ?,
        destLat = ?,
        destLng = ?,
        scheduledTimeLabel = ?,
        rideType = ?,
        seatCount = ?,
        passengerCount = ?,
        seatCapacity = ?,
        scheduleType = ?,
        scheduledDate = ?,
        scheduledDepartureAt = ?,
        latestArrivalAt = ?,
        dispatchAt = ?,
        scheduleGroupKey = ?,
        updatedAt = ?
    WHERE rideId = ?
      AND status = 'pending'
  `);
  const rideSearchStateByRideId = db.prepare(`
    SELECT *
    FROM ride_search_state
    WHERE rideId = ?
    LIMIT 1
  `);
  const rideSearchStateUpsert = db.prepare(`
    INSERT INTO ride_search_state (
      rideId,
      status,
      currentStep,
      maxStep,
      currentRadiusMeters,
      maxRadiusMeters,
      notifiedDriversCount,
      lastNotifiedAt,
      lastNotifiedStep,
      lastExpandedAt,
      nextExpansionAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(rideId) DO UPDATE SET
      status = excluded.status,
      currentStep = excluded.currentStep,
      maxStep = excluded.maxStep,
      currentRadiusMeters = excluded.currentRadiusMeters,
      maxRadiusMeters = excluded.maxRadiusMeters,
      notifiedDriversCount = excluded.notifiedDriversCount,
      lastNotifiedAt = excluded.lastNotifiedAt,
      lastNotifiedStep = excluded.lastNotifiedStep,
      lastExpandedAt = excluded.lastExpandedAt,
      nextExpansionAt = excluded.nextExpansionAt,
      createdAt = excluded.createdAt,
      updatedAt = excluded.updatedAt
  `);
  const rideSearchStateDue = db.prepare(`
    SELECT *
    FROM ride_search_state
    WHERE status = 'searching'
      AND nextExpansionAt IS NOT NULL
      AND nextExpansionAt <= ?
    ORDER BY nextExpansionAt ASC, updatedAt ASC
    LIMIT ?
  `);
  const rideNotificationsUpsertMany = db.transaction((items) => {
    for (const item of items) {
      rideNotificationUpsert.run(
        item.rideId,
        item.driverId,
        item.lastNotifiedStep,
        item.lastNotifiedAt
      );
    }
  });
  const outboxInsert = db.prepare(`
    INSERT INTO outbox_events (
      id,
      aggregateType,
      aggregateId,
      eventType,
      payloadJson,
      dedupeKey,
      status,
      attemptCount,
      availableAt,
      lockedAt,
      lockedBy,
      lockToken,
      lastError,
      createdAt,
      processedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const outboxByDedupeKey = db.prepare(`
    SELECT *
    FROM outbox_events
    WHERE dedupeKey = ?
    ORDER BY createdAt DESC, id DESC
    LIMIT 1
  `);
  const notificationAttemptInsert = db.prepare(`
    INSERT INTO notification_attempts (
      id,
      recipientId,
      notificationType,
      rideId,
      eventType,
      dedupeKey,
      notificationJson,
      dataJson,
      androidJson,
      apnsJson,
      targetTokensJson,
      status,
      attemptCount,
      maxAttempts,
      expiresAt,
      availableAt,
      lockedAt,
      lockedBy,
      lockToken,
      lastError,
      lastErrorCode,
      lastAttemptAt,
      sentAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const notificationAttemptByDedupeKey = db.prepare(`
    SELECT *
    FROM notification_attempts
    WHERE dedupeKey = ?
    LIMIT 1
  `);
  const notificationAttemptById = db.prepare(`
    SELECT *
    FROM notification_attempts
    WHERE id = ?
    LIMIT 1
  `);
  const notificationAttemptReadyClaimCandidates = db.prepare(`
    SELECT id
    FROM notification_attempts
    WHERE status = 'pending'
      AND availableAt <= ?
    ORDER BY availableAt ASC, createdAt ASC
    LIMIT ?
  `);
  const notificationAttemptStaleClaimCandidates = db.prepare(`
    SELECT id
    FROM notification_attempts
    WHERE status = 'processing'
      AND lockedAt IS NOT NULL
      AND lockedAt <= ?
    ORDER BY lockedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const notificationAttemptClaimById = db.prepare(`
    UPDATE notification_attempts
    SET status = 'processing',
        lockedAt = ?,
        lockedBy = ?,
        lockToken = ?,
        attemptCount = attemptCount + 1,
        lastAttemptAt = ?,
        updatedAt = ?
    WHERE id = ?
      AND (
        status = 'pending'
        OR (
          status = 'processing'
          AND lockedAt IS NOT NULL
          AND lockedAt <= ?
        )
      )
  `);
  const notificationAttemptMarkSent = db.prepare(`
    UPDATE notification_attempts
    SET status = 'sent',
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        lastError = NULL,
        lastErrorCode = NULL,
        sentAt = ?,
        updatedAt = ?
    WHERE id = ?
      AND status = 'processing'
      AND lockedBy = ?
      AND lockToken = ?
  `);
  const notificationAttemptScheduleRetry = db.prepare(`
    UPDATE notification_attempts
    SET status = 'pending',
        availableAt = ?,
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        lastError = ?,
        lastErrorCode = ?,
        updatedAt = ?
    WHERE id = ?
      AND status = 'processing'
      AND lockedBy = ?
      AND lockToken = ?
      AND attemptCount < maxAttempts
  `);
  const notificationAttemptMarkFailed = db.prepare(`
    UPDATE notification_attempts
    SET status = 'failed',
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        lastError = ?,
        lastErrorCode = ?,
        updatedAt = ?
    WHERE id = ?
      AND status = 'processing'
      AND lockedBy = ?
      AND lockToken = ?
  `);
  const notificationAttemptMarkExpired = db.prepare(`
    UPDATE notification_attempts
    SET status = 'expired',
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        updatedAt = ?
    WHERE id = ?
      AND status = 'processing'
      AND lockedBy = ?
      AND lockToken = ?
  `);
  const notificationAttemptReactivateRecipient = db.prepare(`
    UPDATE notification_attempts
    SET status = 'pending',
        availableAt = ?,
        attemptCount = 0,
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        lastError = NULL,
        lastErrorCode = NULL,
        updatedAt = ?
    WHERE recipientId = ?
      AND status IN ('pending', 'failed')
      AND lastErrorCode IN (
        'no_tokens',
        'messaging/registration-token-not-registered',
        'messaging/invalid-registration-token'
      )
      AND (expiresAt IS NULL OR expiresAt > ?)
  `);
  const outboxClaimBatch = ({ workerId, now, limit, processingLeaseMs }) => {
    const safeWorkerId = (workerId ?? "").toString().trim();
    const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : 0;
    if (!safeWorkerId || safeLimit <= 0) return [];

    const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeProcessingLeaseMs =
      typeof processingLeaseMs === "number" && Number.isFinite(processingLeaseMs) && processingLeaseMs > 0
        ? Math.trunc(processingLeaseMs)
        : 120_000;

    db.exec("BEGIN IMMEDIATE");
    try {
      const staleBefore = safeNow - safeProcessingLeaseMs;
      const staleCandidates = outboxStaleClaimCandidates.all(staleBefore, safeLimit);
      const claimed = [];

      for (const candidate of staleCandidates) {
        const lockToken = randomUUID();
        const result = outboxClaimById.run(safeNow, safeWorkerId, lockToken, candidate.id, staleBefore);
        if (result.changes > 0) {
          const row = outboxById.get(candidate.id);
          if (row) claimed.push(outboxEventFromDb(row));
        }
      }

      const remaining = safeLimit - claimed.length;
      if (remaining > 0) {
        const readyCandidates = outboxReadyClaimCandidates.all(safeNow, remaining);
        for (const candidate of readyCandidates) {
          const lockToken = randomUUID();
          const result = outboxClaimById.run(safeNow, safeWorkerId, lockToken, candidate.id, staleBefore);
          if (result.changes > 0) {
            const row = outboxById.get(candidate.id);
            if (row) claimed.push(outboxEventFromDb(row));
          }
        }
      }

      db.exec("COMMIT");
      return claimed;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const enqueueOutboxEvent = ({
    aggregateType,
    aggregateId,
    eventType,
    payloadJson,
    dedupeKey,
    availableAt,
    createdAt,
  }) => {
    const eventId = randomUUID();
    const payloadText = JSON.stringify(payloadJson ?? {});

    try {
      outboxInsert.run(
        eventId,
        aggregateType,
        aggregateId,
        eventType,
        payloadText,
        dedupeKey ?? null,
        "pending",
        0,
        availableAt,
        null,
        null,
        null,
        null,
        createdAt,
        null
      );
      return {
        ok: true,
        eventId,
        duplicate: false,
      };
    } catch (error) {
      if (
        dedupeKey &&
        typeof error?.message === "string" &&
        error.message.toLowerCase().includes("unique")
      ) {
        const existing = outboxByDedupeKey.get(dedupeKey);
        return {
          ok: true,
          eventId: existing?.id ?? null,
          duplicate: true,
        };
      }
      throw error;
    }
  };
  const enqueueNotificationAttempt = ({
    recipientId,
    notificationType,
    rideId,
    eventType,
    dedupeKey,
    notification,
    data,
    android,
    apns,
    targetTokens,
    expiresAt,
    availableAt,
    createdAt,
    maxAttempts,
  }) => {
    const safeRecipientId = (recipientId ?? "").toString().trim();
    const safeNotificationType = (notificationType ?? "").toString().trim();
    const safeDedupeKey = (dedupeKey ?? "").toString().trim();
    const safeCreatedAt =
      typeof createdAt === "number" && Number.isFinite(createdAt)
        ? Math.trunc(createdAt)
        : Date.now();
    const safeAvailableAt =
      typeof availableAt === "number" && Number.isFinite(availableAt)
        ? Math.trunc(availableAt)
        : safeCreatedAt;
    const safeMaxAttempts =
      typeof maxAttempts === "number" && Number.isFinite(maxAttempts) && maxAttempts > 0
        ? Math.trunc(maxAttempts)
        : 20;
    const safeTargetTokens = Array.isArray(targetTokens)
      ? [...new Set(targetTokens.map((token) => (token ?? "").toString().trim()).filter(Boolean))]
      : [];
    if (!safeRecipientId || !safeNotificationType || !safeDedupeKey) {
      return { ok: false, reason: "invalid_notification_attempt" };
    }

    const attemptId = randomUUID();
    try {
      notificationAttemptInsert.run(
        attemptId,
        safeRecipientId,
        safeNotificationType,
        rideId == null ? null : rideId.toString(),
        eventType == null ? null : eventType.toString(),
        safeDedupeKey,
        JSON.stringify(notification ?? {}),
        JSON.stringify(data ?? {}),
        JSON.stringify(android ?? null),
        JSON.stringify(apns ?? null),
        JSON.stringify(safeTargetTokens),
        "pending",
        0,
        safeMaxAttempts,
        Number.isFinite(Number(expiresAt)) ? Math.trunc(Number(expiresAt)) : null,
        safeAvailableAt,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        safeCreatedAt,
        safeCreatedAt
      );
      return { ok: true, attemptId, duplicate: false };
    } catch (error) {
      if (
        typeof error?.message === "string" &&
        error.message.toLowerCase().includes("unique")
      ) {
        const existing = notificationAttemptByDedupeKey.get(safeDedupeKey);
        return {
          ok: true,
          attemptId: existing?.id ?? null,
          duplicate: true,
          status: existing?.status ?? null,
        };
      }
      throw error;
    }
  };
  const claimNotificationAttempts = ({ workerId, now, limit, processingLeaseMs }) => {
    const safeWorkerId = (workerId ?? "").toString().trim();
    const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : 0;
    if (!safeWorkerId || safeLimit <= 0) return [];

    const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeProcessingLeaseMs =
      typeof processingLeaseMs === "number" && Number.isFinite(processingLeaseMs) && processingLeaseMs > 0
        ? Math.trunc(processingLeaseMs)
        : 120_000;
    const staleBefore = safeNow - safeProcessingLeaseMs;

    db.exec("BEGIN IMMEDIATE");
    try {
      const claimed = [];
      const staleCandidates = notificationAttemptStaleClaimCandidates.all(staleBefore, safeLimit);
      for (const candidate of staleCandidates) {
        const lockToken = randomUUID();
        const result = notificationAttemptClaimById.run(
          safeNow,
          safeWorkerId,
          lockToken,
          safeNow,
          safeNow,
          candidate.id,
          staleBefore
        );
        if (result.changes > 0) {
          const row = notificationAttemptById.get(candidate.id);
          if (row) claimed.push(notificationAttemptFromDb(row));
        }
      }

      const remaining = safeLimit - claimed.length;
      if (remaining > 0) {
        const readyCandidates = notificationAttemptReadyClaimCandidates.all(safeNow, remaining);
        for (const candidate of readyCandidates) {
          const lockToken = randomUUID();
          const result = notificationAttemptClaimById.run(
            safeNow,
            safeWorkerId,
            lockToken,
            safeNow,
            safeNow,
            candidate.id,
            staleBefore
          );
          if (result.changes > 0) {
            const row = notificationAttemptById.get(candidate.id);
            if (row) claimed.push(notificationAttemptFromDb(row));
          }
        }
      }

      db.exec("COMMIT");
      return claimed;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const claimNotificationAttemptByDedupeKey = ({
    dedupeKey,
    workerId,
    now,
    processingLeaseMs,
  }) => {
    const safeDedupeKey = (dedupeKey ?? "").toString().trim();
    const safeWorkerId = (workerId ?? "").toString().trim();
    if (!safeDedupeKey || !safeWorkerId) return null;

    const safeNow =
      typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeProcessingLeaseMs =
      typeof processingLeaseMs === "number" &&
      Number.isFinite(processingLeaseMs) &&
      processingLeaseMs > 0
        ? Math.trunc(processingLeaseMs)
        : 120_000;
    const staleBefore = safeNow - safeProcessingLeaseMs;

    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = notificationAttemptByDedupeKey.get(safeDedupeKey);
      if (
        !existing ||
        (existing.status === "pending" && Number(existing.availableAt) > safeNow) ||
        (existing.status === "processing" &&
          (existing.lockedAt == null || Number(existing.lockedAt) > staleBefore)) ||
        (existing.status !== "pending" && existing.status !== "processing")
      ) {
        db.exec("COMMIT");
        return null;
      }

      const lockToken = randomUUID();
      const result = notificationAttemptClaimById.run(
        safeNow,
        safeWorkerId,
        lockToken,
        safeNow,
        safeNow,
        existing.id,
        staleBefore
      );
      if (result.changes < 1) {
        db.exec("COMMIT");
        return null;
      }

      const row = notificationAttemptById.get(existing.id);
      db.exec("COMMIT");
      return notificationAttemptFromDb(row);
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const enqueueDriverOfferCreatedEvent = (offer, createdAt) => {
    if (!offer?.id || !offer?.rideId || !offer?.driverId) {
      return {
        ok: false,
        eventId: null,
      };
    }
    return enqueueOutboxEvent({
      aggregateType: "driver_offer",
      aggregateId: offer.id,
      eventType: "driver_offer.created",
      payloadJson: {
        rideId: offer.rideId,
        offerId: offer.id,
        driverId: offer.driverId,
      },
      dedupeKey: `driver_offer.created:${offer.id}`,
      availableAt: createdAt,
      createdAt,
    });
  };
  const refreshPendingDriverOfferSnapshotsForRide = ({ rideId, updatedAt, mutationKey }) => {
    const ride = ridesById.get(rideId);
    if (!ride) return 0;
    const refreshKey =
      typeof mutationKey === "string" && mutationKey.trim()
        ? mutationKey.trim()
        : `${updatedAt}`;

    driverOfferRefreshPendingSnapshotsByRide.run(
      ride.pickupName,
      ride.pickupLat,
      ride.pickupLng,
      ride.destinationName,
      ride.destLat,
      ride.destLng,
      ride.scheduledTimeLabel ?? null,
      ride.rideType ?? "private",
      ride.seatCount ?? 1,
      ride.passengerCount ?? 1,
      ride.seatCapacity ?? 1,
      ride.scheduleType ?? "on_demand",
      ride.scheduledDate ?? null,
      ride.scheduledDepartureAt ?? null,
      ride.latestArrivalAt ?? null,
      ride.dispatchAt ?? null,
      ride.scheduleGroupKey ?? null,
      updatedAt,
      rideId
    );

    let enqueuedCount = 0;
    const refreshedOffers = driverOffersPendingByRideId
      .all(rideId)
      .map(driverOfferFromDb)
      .filter(Boolean);
    for (const offer of refreshedOffers) {
      const result = enqueueOutboxEvent({
        aggregateType: "driver_offer",
        aggregateId: offer.id,
        eventType: "driver_offer.created",
        payloadJson: {
          rideId: offer.rideId,
          offerId: offer.id,
          driverId: offer.driverId,
          refreshedAt: updatedAt,
          refreshKey,
        },
        dedupeKey: `driver_offer.created:${offer.id}:refresh:${refreshKey}`,
        availableAt: updatedAt,
        createdAt: updatedAt,
      });
      if (result?.ok) enqueuedCount += 1;
    }
    return enqueuedCount;
  };
  const enqueueMissingDriverOfferCreatedEvents = ({ now, limit }) => {
    const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(1000, Math.max(1, Math.trunc(limit)))
        : 500;

    db.exec("BEGIN IMMEDIATE");
    try {
      const candidates = missingDriverOfferCreatedEventCandidates
        .all(safeLimit)
        .map(driverOfferFromDb)
        .filter(Boolean);
      let enqueuedCount = 0;
      for (const offer of candidates) {
        const result = enqueueDriverOfferCreatedEvent(offer, safeNow);
        if (result?.ok) enqueuedCount += 1;
      }
      db.exec("COMMIT");
      return {
        ok: true,
        dueCount: candidates.length,
        enqueuedCount,
      };
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const dispatchDueScheduledRides = ({
    now,
    limit,
    stepMeters,
    maxMeters,
    stepIntervalMs,
  }) => {
    const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(500, Math.max(1, Math.trunc(limit)))
        : 100;

    db.exec("BEGIN IMMEDIATE");
    try {
      const dueRides = scheduledDispatchDueRides.all(safeNow, safeLimit);
      const rideIds = [];
      let claimedCount = 0;
      let dispatchedCount = 0;
      let enqueuedCount = 0;

      for (const ride of dueRides) {
        const claimResult = scheduledDispatchClaimRide.run(safeNow, ride.id);
        if (claimResult.changes < 1) {
          continue;
        }
        claimedCount += 1;

        const searchWindow = computeSearchWindow({
          createdAt: safeNow,
          now: safeNow,
          stepMeters,
          maxMeters,
          stepIntervalMs,
        });
        rideSearchStateUpsert.run(
          ride.id,
          "searching",
          searchWindow.currentStep,
          searchWindow.maxStep,
          searchWindow.currentRadiusMeters,
          searchWindow.maxRadiusMeters,
          0,
          null,
          null,
          null,
          searchWindow.nextExpansionAt,
          safeNow,
          safeNow
        );

        const waitingResult = scheduledDispatchMarkWaiting.run(safeNow, ride.id);
        if (waitingResult.changes < 1) {
          throw new Error(`Failed to mark scheduled ride ${ride.id} waiting after dispatch claim.`);
        }

        const eventResult = enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: ride.id,
          eventType: "ride.requested",
          payloadJson: {
            rideId: ride.id,
            studentId: null,
            pickupLat: ride.pickupLat,
            pickupLng: ride.pickupLng,
            pickupName: ride.pickupName,
            destinationName: ride.destinationName,
            destLat: ride.destLat,
            destLng: ride.destLng,
            scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
            scheduleType: ride.scheduleType ?? "scheduled",
            scheduledDate: ride.scheduledDate ?? null,
            scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
            latestArrivalAt: ride.latestArrivalAt ?? null,
            dispatchAt: ride.dispatchAt ?? null,
            scheduleGroupKey: ride.scheduleGroupKey ?? null,
            createdAt: safeNow,
            matching: {
              stepMeters,
              maxMeters,
              stepIntervalMs,
            },
          },
          dedupeKey: `ride.requested:${ride.id}`,
          availableAt: safeNow,
          createdAt: safeNow,
        });

        if (eventResult?.ok) {
          enqueuedCount += 1;
        }
        dispatchedCount += 1;
        rideIds.push(ride.id);
      }

      db.exec("COMMIT");
      return {
        ok: true,
        claimedCount,
        dispatchedCount,
        enqueuedCount,
        rideIds,
      };
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const advanceDueScheduledRideLifecycle = ({
    now,
    limit,
    scheduledBatchCapacity = null,
    scheduledDispatchLeadMinutes = null,
    scheduledPickupReminderLeadMinutes = null,
    scheduledFinalReminderLeadMinutes = null,
    scheduledMatchingFailureLeadMinutes = null,
    scheduledDriverAssignmentFailureLeadMinutes = null,
    scheduledKeepWaitingEndLeadMinutes = null,
  } = {}) => {
    const safeNow =
      typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
    const safeLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(500, Math.max(1, Math.trunc(limit)))
        : 100;
    const dispatchLeadMinutes = Math.max(
      2,
      Math.trunc(
        Number(scheduledDispatchLeadMinutes) ||
          readSharedScheduledDispatchLeadMinutes()
      )
    );
    const timingPolicy = normalizeSharedScheduledPolicy({
      dispatchLeadMinutes,
      pickupReminderLeadMinutes: scheduledPickupReminderLeadMinutes,
      finalReminderLeadMinutes: scheduledFinalReminderLeadMinutes,
      matchingFailureLeadMinutes: scheduledMatchingFailureLeadMinutes,
      driverAssignmentFailureLeadMinutes:
        scheduledDriverAssignmentFailureLeadMinutes,
      keepWaitingEndLeadMinutes: scheduledKeepWaitingEndLeadMinutes,
    });
    const dispatchLeadMs = dispatchLeadMinutes * 60 * 1000;
    const pickupReminderOffsetMs =
      timingPolicy.pickupReminderLeadMinutes * 60 * 1000;
    const finalReminderOffsetMs =
      timingPolicy.finalReminderLeadMinutes * 60 * 1000;
    const matchingFailureOffsetMs =
      timingPolicy.matchingFailureLeadMinutes * 60 * 1000;
    const driverAssignmentFailureOffsetMs =
      timingPolicy.driverAssignmentFailureLeadMinutes * 60 * 1000;
    const keepWaitingEndOffsetMs =
      timingPolicy.keepWaitingEndLeadMinutes * 60 * 1000;

    const buildLifecycleAlternatives = (ride) => {
      const seatCapacity = Math.max(1, Math.trunc(Number(ride.seatCapacity) || 1));
      const requestedSeats = Math.max(1, Math.trunc(Number(ride.seatCount) || 1));
      const batchCapacity = Math.max(
        seatCapacity,
        Math.trunc(Number(scheduledBatchCapacity) || seatCapacity * 10)
      );
      return buildSharedScheduledAlternatives({
        pickupId: ride.pickupId,
        destinationId: ride.destinationId,
        scheduledDate: ride.scheduledDate,
        scheduledDepartureAt: ride.scheduledDepartureAt,
        requestedSeats,
        batchCapacity,
        seatCapacity,
        maxGroupsPerDeparture: Math.max(1, Math.floor(batchCapacity / seatCapacity)),
        seatCountForDeparture: sharedScheduledBatchSeatCount,
        departureGroupCountForDeparture: sharedScheduledDepartureGroupCount,
        joinableGroupForBatch: sharedScheduledJoinableGroupByBatch,
        dispatchLeadMs,
        nowMs: safeNow,
      });
    };

    const phases = [
      {
        detail: "pickup_approaching_10m",
        eventType: "ride.pickup_approaching_10m",
        scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
        rows: () =>
          scheduledLifecyclePickupApproaching10mDue.all(
            finalReminderOffsetMs,
            safeNow,
            safeNow,
            safeLimit
          ),
        keepWaitingUntil: null,
        driverAssignmentFailureStartedAt: null,
        alternatives: null,
        reminderLeadMinutes: timingPolicy.finalReminderLeadMinutes,
        notificationExpiresAt: (ride) => Number(ride.scheduledDepartureAt),
      },
      {
        detail: "pickup_approaching_20m",
        eventType: "ride.pickup_approaching_20m",
        scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
        rows: () =>
          scheduledLifecyclePickupApproaching20mDue.all(
            pickupReminderOffsetMs,
            safeNow,
            finalReminderOffsetMs,
            safeNow,
            safeLimit
          ),
        keepWaitingUntil: null,
        driverAssignmentFailureStartedAt: null,
        alternatives: null,
        reminderLeadMinutes: timingPolicy.pickupReminderLeadMinutes,
        notificationExpiresAt: (ride) =>
          Number(ride.scheduledDepartureAt) - finalReminderOffsetMs,
      },
      {
        detail: "matching_failed",
        eventType: "ride.matching_failed",
        scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
        rows: () =>
          scheduledLifecycleMatchingFailedDue.all(
            matchingFailureOffsetMs,
            safeNow,
            safeLimit
          ),
        keepWaitingUntil: null,
        driverAssignmentFailureStartedAt: null,
        alternatives: buildLifecycleAlternatives,
      },
      {
        detail: "driver_assignment_failed",
        eventType: "ride.driver_assignment_failed",
        scheduledEvent: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
        rows: () =>
          scheduledLifecycleDriverAssignmentFailedDue.all(
            driverAssignmentFailureOffsetMs,
            safeNow,
            safeLimit
          ),
        keepWaitingUntil: (ride) =>
          Number(ride.scheduledDepartureAt) - keepWaitingEndOffsetMs,
        driverAssignmentFailureStartedAt: (ride) =>
          Number(ride.scheduledDepartureAt) - driverAssignmentFailureOffsetMs,
        alternatives: buildLifecycleAlternatives,
      },
    ];

    db.exec("BEGIN IMMEDIATE");
    try {
      const rideIds = [];
      const counts = {
        pickupApproaching20mCount: 0,
        pickupApproaching10mCount: 0,
        matchingFailedCount: 0,
        driverAssignmentFailedCount: 0,
        keepWaitingClosedCount: 0,
      };
      let claimedCount = 0;
      let enqueuedCount = 0;
      let duplicateCount = 0;

      for (const phase of phases) {
        const rows = phase.rows();
        for (const ride of rows) {
          const keepWaitingUntil =
            typeof phase.keepWaitingUntil === "function"
              ? phase.keepWaitingUntil(ride)
              : phase.keepWaitingUntil;
          const driverAssignmentFailureStartedAt =
            typeof phase.driverAssignmentFailureStartedAt === "function"
              ? phase.driverAssignmentFailureStartedAt(ride)
              : phase.driverAssignmentFailureStartedAt;
          const alternatives =
            typeof phase.alternatives === "function"
              ? phase.alternatives(ride)
              : phase.alternatives;
          const result = scheduledLifecycleSetDetail.run(
            phase.detail,
            keepWaitingUntil,
            driverAssignmentFailureStartedAt,
            serializeSuggestedAlternatives(alternatives),
            safeNow,
            ride.id,
            ride.status,
            phase.detail
          );
          if (result.changes < 1) continue;

          claimedCount += 1;
          rideIds.push(ride.id);
          if (phase.detail === "pickup_approaching_20m") {
            counts.pickupApproaching20mCount += 1;
          } else if (phase.detail === "pickup_approaching_10m") {
            counts.pickupApproaching10mCount += 1;
          } else if (phase.detail === "matching_failed") {
            counts.matchingFailedCount += 1;
          } else if (phase.detail === "driver_assignment_failed") {
            counts.driverAssignmentFailedCount += 1;
          }

          const dedupeKey = scheduledRideNotificationDedupeKey({
            rideId: ride.id,
            eventType: phase.scheduledEvent,
          });
          const eventResult = enqueueOutboxEvent({
            aggregateType: "ride",
            aggregateId: ride.id,
            eventType: phase.eventType,
            payloadJson: {
              rideId: ride.id,
              scheduledEvent: phase.scheduledEvent,
              studentStatusDetail: phase.detail,
              scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
              ...(phase.reminderLeadMinutes == null
                ? {}
                : { reminderLeadMinutes: phase.reminderLeadMinutes }),
              ...(typeof phase.notificationExpiresAt !== "function"
                ? {}
                : { notificationExpiresAt: phase.notificationExpiresAt(ride) }),
              suggestedAlternatives: alternatives ?? [],
              updatedAt: safeNow,
            },
            dedupeKey,
            availableAt: safeNow,
            createdAt: safeNow,
          });
          if (eventResult?.duplicate) {
            duplicateCount += 1;
          } else if (eventResult?.ok) {
            enqueuedCount += 1;
          }
        }
      }

      const closeRows = scheduledLifecycleKeepWaitingCloseDue.all(
        safeNow,
        safeLimit
      );
      for (const ride of closeRows) {
        const result = scheduledLifecycleCloseKeepWaiting.run(
          safeNow,
          safeNow,
          ride.id,
          ride.status
        );
        if (result.changes < 1) continue;

        claimedCount += 1;
        counts.keepWaitingClosedCount += 1;
        rideIds.push(ride.id);

        const dedupeKey = `ride.scheduled.keep_waiting_closed:${ride.id}`;
        const eventResult = enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: ride.id,
          eventType: "ride.keep_waiting_window_closed",
          payloadJson: {
            rideId: ride.id,
            studentStatusDetail: "driver_assignment_failed",
            keepWaitingClosedAt: safeNow,
            scheduledDepartureAt: ride.scheduledDepartureAt ?? null,
            updatedAt: safeNow,
          },
          dedupeKey,
          availableAt: safeNow,
          createdAt: safeNow,
        });
        if (eventResult?.duplicate) {
          duplicateCount += 1;
        } else if (eventResult?.ok) {
          enqueuedCount += 1;
        }
      }

      db.exec("COMMIT");
      return {
        ok: true,
        claimedCount,
        enqueuedCount,
        duplicateCount,
        rideIds,
        ...counts,
      };
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const applySearchDispatch = ({
    rideId,
    searchStatus = "searching",
    currentStep,
    currentRadiusMeters,
    nextExpansionAt,
    updatedAt,
    lastExpandedAt = null,
    notificationStep = null,
    notificationAt = null,
    offers = [],
  }) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const insertedOffers = [];

      for (const offer of Array.isArray(offers) ? offers : []) {
        const safeDriverId = (offer?.driverId ?? "").toString().trim();
        if (!safeDriverId) continue;
        const existing = driverOfferPendingByRideDriver.get(rideId, safeDriverId);
        if (existing) continue;

        const createdId = randomUUID();
        driverOfferInsert.run(
          createdId,
          rideId,
          safeDriverId,
          "pending",
          offer.searchStep,
          offer.distanceMeters,
          offer.pickupName,
          offer.pickupLat,
          offer.pickupLng,
          offer.destinationName,
          offer.destLat,
          offer.destLng,
          offer.scheduledTimeLabel ?? null,
          offer.rideType ?? "private",
          offer.seatCount ?? 1,
          offer.passengerCount ?? 1,
          offer.seatCapacity ?? 1,
          offer.scheduleType ?? "on_demand",
          offer.scheduledDate ?? null,
          offer.scheduledDepartureAt ?? null,
          offer.latestArrivalAt ?? null,
          offer.dispatchAt ?? null,
          offer.scheduleGroupKey ?? null,
          offer.farePreviewNaira ?? null,
          offer.farePreviewMessage ?? null,
          updatedAt,
          updatedAt,
          null,
          null,
          null
        );

        const insertedOffer = driverOfferFromDb(driverOfferById.get(createdId));
        if (insertedOffer) {
          enqueueDriverOfferCreatedEvent(insertedOffer, updatedAt);
          insertedOffers.push(insertedOffer);
        }
      }

      const existingState = rideSearchStateByRideId.get(rideId);
      if (!existingState) {
        throw new Error(`Missing ride_search_state for ride ${rideId}.`);
      }

      const totalOfferCount =
        db.prepare("SELECT COUNT(*) AS c FROM driver_offers WHERE rideId = ?").get(rideId)?.c ?? 0;

      rideSearchStateUpsert.run(
        rideId,
        searchStatus,
        currentStep,
        existingState.maxStep,
        currentRadiusMeters,
        existingState.maxRadiusMeters,
        totalOfferCount,
        insertedOffers.length > 0 ? notificationAt : existingState.lastNotifiedAt,
        insertedOffers.length > 0 ? notificationStep : existingState.lastNotifiedStep,
        lastExpandedAt ?? existingState.lastExpandedAt ?? null,
        nextExpansionAt ?? null,
        existingState.createdAt,
        updatedAt
      );

      db.prepare(`
        UPDATE rides
        SET rideStateVersion = rideStateVersion + 1,
            updatedAt = ?
        WHERE id = ? AND status = 'waiting'
      `).run(updatedAt, rideId);
      const rideAfterSearchUpdate = ridesById.get(rideId);
      const state = rideSearchStateFromDb(rideSearchStateByRideId.get(rideId));
      db.exec("COMMIT");
      return {
        ok: true,
        rideId,
        insertedCount: insertedOffers.length,
        insertedOffers,
        searchState: state,
        rideStateVersion: rideAfterSearchUpdate?.rideStateVersion ?? null,
      };
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch (_) {}
      throw error;
    }
  };
  const outboxById = db.prepare(`
    SELECT
      id,
      aggregateType,
      aggregateId,
      eventType,
      payloadJson,
      dedupeKey,
      status,
      attemptCount,
      availableAt,
      lockedAt,
      lockedBy,
      lockToken,
      lastError,
      createdAt,
      processedAt
    FROM outbox_events
    WHERE id = ?
  `);
  const outboxStaleClaimCandidates = db.prepare(`
    SELECT id
    FROM outbox_events
    WHERE status = 'processing'
      AND lockedAt IS NOT NULL
      AND lockedAt <= ?
    ORDER BY lockedAt ASC, createdAt ASC
    LIMIT ?
  `);
  const outboxReadyClaimCandidates = db.prepare(`
    SELECT id
    FROM outbox_events
    WHERE status IN ('pending', 'failed')
      AND availableAt <= ?
    ORDER BY createdAt ASC
    LIMIT ?
  `);
  const outboxClaimById = db.prepare(`
    UPDATE outbox_events
    SET status = 'processing',
        lockedAt = ?,
        lockedBy = ?,
        lockToken = ?,
        attemptCount = attemptCount + 1,
        lastError = NULL
    WHERE id = ?
      AND (
        status IN ('pending', 'failed')
        OR (
          status = 'processing'
          AND lockedAt IS NOT NULL
          AND lockedAt <= ?
        )
      )
  `);
  const outboxComplete = db.prepare(`
    UPDATE outbox_events
    SET status = 'processed',
        processedAt = ?,
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL
    WHERE id = ?
      AND lockedBy = ?
      AND lockToken = ?
      AND status = 'processing'
  `);
  const outboxFail = db.prepare(`
    UPDATE outbox_events
    SET status = 'failed',
        availableAt = ?,
        lastError = ?,
        lockedAt = NULL,
        lockedBy = NULL,
        lockToken = NULL,
        processedAt = NULL
    WHERE id = ?
      AND lockedBy = ?
      AND lockToken = ?
      AND status = 'processing'
  `);
  const workerRuntimeStatusByWorkerId = db.prepare(`
    SELECT *
    FROM worker_runtime_status
    WHERE workerId = ?
    LIMIT 1
  `);
  const workerRuntimeStatusList = db.prepare(`
    SELECT *
    FROM worker_runtime_status
    ORDER BY updatedAt DESC, workerId ASC
    LIMIT ?
  `);
  const workerRuntimeStatusUpsert = db.prepare(`
    INSERT INTO worker_runtime_status (
      workerId,
      releaseEnv,
      status,
      processingEnabled,
      startedAt,
      lastHeartbeatAt,
      lastClaimAt,
      lastClaimedCount,
      lastProcessedEventAt,
      lastProcessedEventId,
      lastProcessedEventType,
      lastReconcileAt,
      lastReconcileDueCount,
      lastReconcileEnqueuedCount,
      lastErrorAt,
      lastError,
      stopRequestedAt,
      stoppedAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workerId) DO UPDATE SET
      releaseEnv = excluded.releaseEnv,
      status = excluded.status,
      processingEnabled = excluded.processingEnabled,
      startedAt = excluded.startedAt,
      lastHeartbeatAt = excluded.lastHeartbeatAt,
      lastClaimAt = excluded.lastClaimAt,
      lastClaimedCount = excluded.lastClaimedCount,
      lastProcessedEventAt = excluded.lastProcessedEventAt,
      lastProcessedEventId = excluded.lastProcessedEventId,
      lastProcessedEventType = excluded.lastProcessedEventType,
      lastReconcileAt = excluded.lastReconcileAt,
      lastReconcileDueCount = excluded.lastReconcileDueCount,
      lastReconcileEnqueuedCount = excluded.lastReconcileEnqueuedCount,
      lastErrorAt = excluded.lastErrorAt,
      lastError = excluded.lastError,
      stopRequestedAt = excluded.stopRequestedAt,
      stoppedAt = excluded.stoppedAt,
      updatedAt = excluded.updatedAt
  `);
  const workerHealthSnapshotByKey = db.prepare(`
    SELECT *
    FROM worker_health_snapshot
    WHERE snapshotKey = ?
    LIMIT 1
  `);
  const workerHealthSnapshotUpsert = db.prepare(`
    INSERT INTO worker_health_snapshot (
      snapshotKey,
      lastReconcileAt,
      lastReconcileDurationMs,
      lastReconcileDueCount,
      lastReconcileEnqueuedCount,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshotKey) DO UPDATE SET
      lastReconcileAt = excluded.lastReconcileAt,
      lastReconcileDurationMs = excluded.lastReconcileDurationMs,
      lastReconcileDueCount = excluded.lastReconcileDueCount,
      lastReconcileEnqueuedCount = excluded.lastReconcileEnqueuedCount,
      updatedAt = excluded.updatedAt
  `);
  const workerEventTypeMetricsList = db.prepare(`
    SELECT *
    FROM worker_event_type_metrics
    ORDER BY updatedAt DESC, eventType ASC
  `);
  const workerEventTypeMetricUpsert = db.prepare(`
    INSERT INTO worker_event_type_metrics (
      eventType,
      processedCount,
      failedCount,
      retriedCount,
      lostClaimCount,
      lastFailureAt,
      lastFailureMessage,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(eventType) DO UPDATE SET
      processedCount = worker_event_type_metrics.processedCount + excluded.processedCount,
      failedCount = worker_event_type_metrics.failedCount + excluded.failedCount,
      retriedCount = worker_event_type_metrics.retriedCount + excluded.retriedCount,
      lostClaimCount = worker_event_type_metrics.lostClaimCount + excluded.lostClaimCount,
      lastFailureAt = COALESCE(excluded.lastFailureAt, worker_event_type_metrics.lastFailureAt),
      lastFailureMessage = COALESCE(excluded.lastFailureMessage, worker_event_type_metrics.lastFailureMessage),
      updatedAt = excluded.updatedAt
  `);
  const workerClaimConflictInsert = db.prepare(`
    INSERT INTO worker_claim_conflicts (
      workerId,
      eventType,
      createdAt
    ) VALUES (?, ?, ?)
  `);
  const workerClaimConflictRecentSummary = db.prepare(`
    SELECT
      COUNT(*) AS recentLostClaimCount,
      MAX(createdAt) AS lastLostClaimAt
    FROM worker_claim_conflicts
    WHERE createdAt >= ?
  `);
  const workerClaimConflictRecentByEventType = db.prepare(`
    SELECT
      eventType,
      COUNT(*) AS recentLostClaimCount
    FROM worker_claim_conflicts
    WHERE createdAt >= ?
    GROUP BY eventType
    ORDER BY eventType ASC
  `);
  const notificationDeliveryMetricsSummary = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processingCount,
      SUM(CASE WHEN status = 'expired' AND updatedAt >= ? THEN 1 ELSE 0 END)
        AS recentExpiredCount,
      SUM(
        CASE
          WHEN status IN ('pending', 'failed') AND availableAt <= ? THEN 1
          ELSE 0
        END
      ) AS readyCount,
      MIN(
        CASE
          WHEN status IN ('pending', 'failed') AND availableAt <= ? THEN availableAt
          ELSE NULL
        END
      ) AS oldestReadyAvailableAt
    FROM notification_attempts
  `);
  const outboxMetricsSummary = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingCount,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processingCount,
      SUM(
        CASE
          WHEN status IN ('pending', 'failed') AND availableAt <= ? THEN 1
          ELSE 0
        END
      ) AS readyCount,
      MIN(
        CASE
          WHEN status IN ('pending', 'failed') AND availableAt <= ? THEN availableAt
          ELSE NULL
        END
      ) AS oldestReadyAvailableAt,
      MIN(
        CASE
          WHEN status IN ('pending', 'failed', 'processing') THEN createdAt
          ELSE NULL
        END
      ) AS oldestUnprocessedCreatedAt
    FROM outbox_events
  `);
  const routeFareByIds = db.prepare(`
    SELECT pickupId, destinationId, baseFareNaira, active, updatedAt
    FROM route_fares
    WHERE pickupId = ? AND destinationId = ? AND active = 1
    LIMIT 1
  `);
  const routeFareUpsert = db.prepare(`
    INSERT INTO route_fares (
      pickupId,
      destinationId,
      baseFareNaira,
      active,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(pickupId, destinationId) DO UPDATE SET
      baseFareNaira = excluded.baseFareNaira,
      active = excluded.active,
      updatedAt = excluded.updatedAt
  `);

  const rides = {
    async insertRide(ride) {
      ridesInsert.run(
        ride.id,
        ride.pickupId ?? null,
        ride.pickupName,
        ride.pickupLat,
        ride.pickupLng,
        ride.destinationId ?? null,
        ride.destLat,
        ride.destLng,
        ride.destinationName,
        ride.status,
        ride.rideType ?? "private",
        ride.seatCount ?? 1,
        ride.seatCapacity ?? 1,
        ride.passengerCount ?? 1,
        ride.scheduleType ?? "on_demand",
        ride.scheduledDate ?? null,
        ride.scheduledDepartureAt ?? null,
        ride.latestArrivalAt ?? null,
        ride.dispatchAt ?? null,
        ride.scheduleGroupKey ?? null,
        ride.studentStatusDetail ?? null,
        ride.graceWindowEndsAt ?? null,
        ride.keepWaitingUntil ?? null,
        ride.driverAssignmentFailureStartedAt ?? null,
        serializeSuggestedAlternatives(ride.suggestedAlternatives),
        ride.studentId,
        ride.studentName,
        ride.studentPhone,
        ride.driverId ?? null,
        ride.driverName ?? null,
        ride.driverPhone ?? null,
        ride.vehicleInfo ?? null,
        ride.scheduledTimeLabel,
        ride.completedAt ?? null,
        ride.cancelledAt ?? null,
        ride.createdAt,
        ride.updatedAt
      );
      return ridesById.get(ride.id) ?? null;
    },
    async getRideById(id) {
      return ridesById.get(id) ?? null;
    },
    async listWaitingRides() {
      return ridesWaiting.all();
    },
    async acceptRide({ rideId, driverId, driverName, driverPhone, vehicleInfo, updatedAt }) {
      const result = ridesAccept.run(driverId, driverName, driverPhone, vehicleInfo, updatedAt, rideId);
      if (result.changes === 0) return null;
      return ridesById.get(rideId) ?? null;
    },
    async updateRideStatus({ rideId, status, updatedAt, completedAt, cancelledAt }) {
      ridesUpdateStatus.run(
        status,
        status,
        status,
        completedAt ?? null,
        cancelledAt ?? null,
        updatedAt,
        rideId
      );
      if (status === "completed" || status === "cancelled" || status === "missed") {
        ridePassengersMarkActiveByRideStatus.run(status, updatedAt, rideId);
      }
      return true;
    },
    async markStudentNoShow({
      rideId,
      driverId,
      updatedAt,
      graceWindowEndsAt,
    }) {
      const result = ridesOpenGraceWindow.run(
        graceWindowEndsAt,
        updatedAt,
        rideId,
        driverId,
        updatedAt
      );
      return result.changes > 0;
    },
    async adminPatchScheduledAuditFields({
      rideId,
      status,
      studentStatusDetail,
      graceWindowEndsAt,
      keepWaitingUntil,
      driverAssignmentFailureStartedAt,
      suggestedAlternatives,
      scheduledDate,
      scheduledDepartureAt,
      latestArrivalAt,
      dispatchAt,
      scheduleGroupKey,
      scheduledTimeLabel,
      updatedAt,
    }) {
      const result = ridesAdminPatchScheduledAuditFields.run(
        status,
        studentStatusDetail ?? null,
        graceWindowEndsAt ?? null,
        keepWaitingUntil ?? null,
        driverAssignmentFailureStartedAt ?? null,
        serializeSuggestedAlternatives(suggestedAlternatives),
        scheduledDate ?? null,
        scheduledDepartureAt ?? null,
        latestArrivalAt ?? null,
        dispatchAt ?? null,
        scheduleGroupKey ?? null,
        scheduledTimeLabel ?? null,
        updatedAt,
        rideId
      );
      return result.changes > 0;
    },
    async countCompletedRidesByStudent(studentId) {
      if (!studentId) return 0;
      return ridesCompletedCountByStudent.get(studentId)?.c ?? 0;
    },
    async getLatestActiveRideByStudent(studentId, statuses) {
      if (!studentId || !Array.isArray(statuses) || statuses.length === 0 || statuses.length > 7) {
        return null;
      }
      const params = [studentId, ...statuses];
      while (params.length < 8) params.push("__unmatched_status__");
      const direct = ridesLatestActiveByStudent.get(...params) ?? null;
      if (direct) {
        if (!isSharedScheduledRideRecord(direct)) return direct;
        return rideWithPassengerScope(
          direct,
          ridePassengerFromDb(ridePassengerByRideStudent.get(direct.id, studentId) ?? null)
        );
      }
      return activePassengerByStudent.get(studentId) ?? null;
    },
    async getCurrentOrLatestScheduledRideByStudent(studentId, activeStatuses) {
      if (!studentId) return null;

      const activeRide = await this.getLatestActiveRideByStudent(studentId, activeStatuses);
      if (activeRide) return activeRide;

      const directScheduledRide = scheduledRideByStudent.get(studentId) ?? null;
      const passengerScopedRide = scheduledPassengerRideByStudent.get(studentId) ?? null;
      if (
        directScheduledRide &&
        passengerScopedRide &&
        directScheduledRide.id === passengerScopedRide.id &&
        isSharedScheduledRideRecord(directScheduledRide)
      ) {
        return passengerScopedRide;
      }

      return pickMoreRecentRide(directScheduledRide, passengerScopedRide);
    },
    async getLatestActiveRideByDriver(driverId, statuses) {
      if (!driverId || !Array.isArray(statuses) || statuses.length === 0 || statuses.length > 7) {
        return null;
      }
      const params = [driverId, ...statuses];
      while (params.length < 8) params.push("__unmatched_status__");
      return (
        ridesLatestActiveByDriver.get(...params) ?? null
      );
    },
    async listRidesByDriver(driverId, statuses, limit) {
      if (!driverId || !Array.isArray(statuses) || statuses.length === 0 || statuses.length > 7) {
        return [];
      }
      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;
      const params = [driverId, ...statuses];
      while (params.length < 8) params.push("__unmatched_status__");
      params.push(safeLimit);
      return ridesByDriverStatuses.all(...params).filter(Boolean);
    },
    async listRidesByStatuses({ statuses, limit }) {
      const safeStatuses = Array.isArray(statuses)
        ? statuses.filter((status) => typeof status === "string" && status.trim().length > 0)
        : [];
      if (safeStatuses.length === 0 || safeStatuses.length > 7) return [];

      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;

      const params = [...safeStatuses];
      while (params.length < 7) {
        params.push("__unmatched_status__");
      }
      params.push(safeLimit);

      return ridesByStatuses.all(...params);
    },
    async setFareDetails({
      rideId,
      driverToPickupMeters,
      routeBaseFareNaira,
      driverPickupSurchargeNaira,
      fareNaira,
      fareMessage,
      fareCalculatedAt,
    }) {
      const now = Date.now();
      const result = db.transaction(() => {
        const update = ridesSetFareDetails.run(
          driverToPickupMeters,
          routeBaseFareNaira ?? null,
          driverPickupSurchargeNaira ?? null,
          fareNaira,
          fareMessage ?? null,
          fareCalculatedAt,
          now,
          rideId
        );
        if (update.changes < 1) return { ok: false };

        const updatedRide = ridesById.get(rideId) ?? null;
        if (
          updatedRide &&
          updatedRide.rideType === "shared" &&
          updatedRide.scheduleType === "scheduled"
        ) {
          const passengers = ridePassengersByRide
            .all(rideId)
            .map(ridePassengerFromDb)
            .filter(Boolean);
          const activePassengers = passengers.filter(
            (passenger) =>
              (passenger.status ?? "").toString().trim().toLowerCase() === "active"
          );
          const hasLockedPassengerFare = activePassengers.some(
            (passenger) => passenger.payableAmountNaira != null
          );

          if (!hasLockedPassengerFare) {
            const fareShares = allocateLockedPassengerFareShares({
              fareNaira,
              seatCapacity: updatedRide.seatCapacity,
              passengers: activePassengers,
            });
            const fareShareByPassengerId = new Map(
              fareShares
                .filter((share) => share?.passengerId)
                .map((share) => [share.passengerId, share.payableAmountNaira])
            );
            for (const passenger of passengers) {
              const passengerStatus = (passenger.status ?? "")
                .toString()
                .trim()
                .toLowerCase();
              const payableAmountNaira =
                passengerStatus === "active"
                  ? fareShareByPassengerId.get(passenger.id) ?? null
                  : null;
              ridePassengerPaymentAllocationUpdate.run(
                payableAmountNaira,
                payableAmountNaira,
                now,
                rideId,
                passenger.id
              );
            }
          }
        }

        const finalRide = ridesById.get(rideId) ?? updatedRide;
        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.status_changed",
          payloadJson: {
            rideId,
            status: finalRide?.status ?? "accepted",
            updatedAt: finalRide?.updatedAt ?? now,
            fareCalculatedAt,
          },
          dedupeKey: `ride.fare_finalized:${rideId}:${fareCalculatedAt ?? now}`,
          availableAt: finalRide?.updatedAt ?? now,
          createdAt: finalRide?.updatedAt ?? now,
        });
        return { ok: true };
      })();
      return result.ok === true;
    },
    async revertAcceptedToWaiting({ rideId, driverId, updatedAt }) {
      const result = ridesRevertToWaiting.run(updatedAt, rideId, driverId);
      return result.changes > 0;
    },
  };

  const pickupPoints = {
    async insertPickupPoint(point) {
      pickupInsert.run(point.id, point.name, point.lat, point.lng, point.createdAt, point.createdBy);
      return true;
    },
    async listPickupPoints({ sinceMs }) {
      return sinceMs == null ? pickupAll.all() : pickupSince.all(sinceMs);
    },
  };

  const managedLocations = {
    async listEnabledLocations() {
      return managedLocationsEnabled.all().map(managedLocationFromDb).filter(Boolean);
    },
  };

  const fcmTokens = {
    async upsertToken({ uid, token, platform, updatedAt, audience }) {
      fcmUpsert.run(uid, token, platform, audience ?? null, updatedAt);
      return true;
    },
    async tokensForUid(uid) {
      const rows = fcmTokensForUid.all(uid);
      return rows.map((r) => (r.token ?? "").toString()).filter((t) => t.trim().length > 0);
    },
    async listCampaignRecipients({ audience, updatedAfter, updatedBefore, limit, offset } = {}) {
      const safeAudience = (audience ?? "").toString().trim();
      if (!safeAudience) return [];
      const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 500));
      const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
      return fcmCampaignRecipients
        .all(safeAudience, Number(updatedAfter) || 0, Number(updatedBefore) || Date.now(), safeLimit, safeOffset)
        .map((row) => ({
          uid: row.uid,
          token: (row.token ?? "").toString().trim(),
          platform: row.platform ?? null,
          audience: row.audience ?? null,
          updatedAt: row.updatedAt,
        }))
        .filter((row) => row.uid && row.token);
    },
    async deleteToken(token) {
      fcmDeleteToken.run(token);
      return true;
    },
    async deleteTokenForUid({ uid, token }) {
      fcmDeleteTokenForUid.run(uid, token);
      return true;
    },
  };

  const campaignNotifications = {
    async upsertRun({ campaignKey, slot, localDate, dueAt, expiresAt, now }) {
      const timestamp = Number(now) || Date.now();
      const existing = campaignRunByKey.get(campaignKey, slot, localDate);
      if (!existing) {
        campaignRunInsert.run(randomUUID(), campaignKey, slot, localDate, dueAt, expiresAt ?? null, timestamp, timestamp);
      } else if (existing.status !== "completed") {
        campaignRunRefresh.run(dueAt, expiresAt ?? null, timestamp, campaignKey, slot, localDate);
      }
      return campaignNotificationRunFromDb(campaignRunByKey.get(campaignKey, slot, localDate));
    },
    async claimRun({ runId, workerId, now, processingLeaseMs }) {
      const timestamp = Number(now) || Date.now();
      const staleBefore = timestamp - Math.max(10_000, Number(processingLeaseMs) || 600_000);
      const result = campaignRunClaim.run(timestamp, workerId, timestamp, runId, staleBefore);
      if (result.changes < 1) return { ok: false, reason: "not_claimed" };
      return { ok: true, run: campaignNotificationRunFromDb(campaignRunById.get(runId)) };
    },
    async completeRun({ runId, workerId, now, scannedCount, sentCount, failedCount }) {
      const timestamp = Number(now) || Date.now();
      campaignRunComplete.run(scannedCount ?? 0, sentCount ?? 0, failedCount ?? 0, timestamp, timestamp, runId, workerId);
      return { ok: true, runId };
    },
    async failRun({ runId, workerId, now, error }) {
      const timestamp = Number(now) || Date.now();
      campaignRunFail.run((error ?? "").toString().slice(0, 2000), timestamp, runId, workerId);
      return { ok: true, runId };
    },
    async listSentTokenHashes({ runId, tokenHashes }) {
      const hashes = Array.isArray(tokenHashes) ? tokenHashes.filter(Boolean) : [];
      if (!runId || hashes.length === 0) return [];
      const placeholders = hashes.map(() => "?").join(",");
      const rows = db.prepare(`
        SELECT tokenHash FROM campaign_notification_deliveries
        WHERE runId = ? AND status = 'sent' AND tokenHash IN (${placeholders})
      `).all(runId, ...hashes);
      return rows.map((row) => row.tokenHash).filter(Boolean);
    },
    async upsertDeliveries(rows) {
      const safeRows = Array.isArray(rows) ? rows : [];
      if (safeRows.length === 0) return { ok: true, count: 0 };
      const tx = db.transaction((items) => {
        for (const row of items) {
          campaignDeliveryUpsert.run(
            row.runId,
            row.uid,
            row.tokenHash,
            row.status,
            row.errorCode ?? null,
            row.errorMessage ?? null,
            row.sentAt ?? null,
            row.updatedAt ?? Date.now()
          );
        }
      });
      tx(safeRows);
      return { ok: true, count: safeRows.length };
    },
  };

  const entitlements = {
    async getConfig(key) {
      if (!key) return null;
      return appConfigByKey.get(key) ?? null;
    },
    async getConfigs(keys) {
      if (!Array.isArray(keys)) return [];
      return [...new Set(keys)]
        .map((key) => (key ? appConfigByKey.get(key) ?? null : null))
        .filter(Boolean);
    },
    async getUserEntitlement(userId) {
      if (!userId) return null;
      const row = userEntitlementByUserId.get(userId);
      if (!row) return null;
      return {
        ...row,
        paywallDisabled: row.paywallDisabled === 1,
      };
    },
  };

  const subscriptions = {
    async getByUserId(userId) {
      if (!userId) return null;
      return subscriptionByUserId.get(userId) ?? null;
    },
    async getByBillingEmail(billingEmail) {
      if (!billingEmail) return null;
      return subscriptionByBillingEmail.get(billingEmail) ?? null;
    },
    async getByTxRef(txRef) {
      if (!txRef) return null;
      return subscriptionByTxRef.get(txRef) ?? null;
    },
    async getByFlutterwaveSubscriptionId(subscriptionId) {
      if (subscriptionId == null) return null;
      return subscriptionByFlutterwaveSubscriptionId.get(subscriptionId) ?? null;
    },
    async upsert(item) {
      subscriptionUpsert.run(
        item.userId,
        item.billingEmail,
        item.status,
        item.provider,
        item.paymentPlanId ?? null,
        item.flutterwaveSubscriptionId ?? null,
        item.flutterwaveCustomerId ?? null,
        item.lastTxRef ?? null,
        item.startedAt ?? null,
        item.currentPeriodEnd ?? null,
        item.cancelledAt ?? null,
        item.createdAt,
        item.updatedAt
      );
      return subscriptionByUserId.get(item.userId) ?? null;
    },
    async markActive(item) {
      subscriptionMarkActive.run(
        item.billingEmail,
        item.paymentPlanId ?? null,
        item.flutterwaveSubscriptionId ?? null,
        item.flutterwaveCustomerId ?? null,
        item.lastTxRef ?? null,
        item.startedAt ?? null,
        item.currentPeriodEnd ?? null,
        item.updatedAt,
        item.userId
      );
      return subscriptionByUserId.get(item.userId) ?? null;
    },
    async markCancelled({ userId, updatedAt, cancelledAt }) {
      subscriptionMarkCancelled.run(cancelledAt ?? updatedAt, updatedAt, userId);
      return subscriptionByUserId.get(userId) ?? null;
    },
    async markPastDue({ userId, updatedAt }) {
      subscriptionMarkPastDue.run(updatedAt, userId);
      return subscriptionByUserId.get(userId) ?? null;
    },
    async markInactive({ userId, updatedAt }) {
      subscriptionMarkInactive.run(updatedAt, userId);
      return subscriptionByUserId.get(userId) ?? null;
    },
  };

  const billingEvents = {
    async insertEvent(item) {
      billingEventInsert.run(
        item.id,
        item.userId ?? null,
        item.subscriptionUserId ?? null,
        item.eventType,
        item.provider,
        item.txRef ?? null,
        item.flutterwaveTransactionId ?? null,
        item.payloadJson,
        item.createdAt
      );
      return true;
    },
  };

  const routeFares = {
    async getRouteFare({ pickupId, destinationId }) {
      const safePickupId = (pickupId ?? "").toString().trim();
      const safeDestinationId = (destinationId ?? "").toString().trim();
      if (!safePickupId || !safeDestinationId) return null;
      return routeFareByIds.get(safePickupId, safeDestinationId) ?? null;
    },
    async upsertRouteFare({ pickupId, destinationId, baseFareNaira, active = true, updatedAt }) {
      const safePickupId = (pickupId ?? "").toString().trim();
      const safeDestinationId = (destinationId ?? "").toString().trim();
      if (!safePickupId || !safeDestinationId) {
        throw new Error("pickupId and destinationId are required for route fare upsert.");
      }
      routeFareUpsert.run(
        safePickupId,
        safeDestinationId,
        baseFareNaira,
        active ? 1 : 0,
        updatedAt
      );
      return routeFareByIds.get(safePickupId, safeDestinationId) ?? null;
    },
  };

  const driverLocations = {
    async upsertLocation({ driverId, lat, lng, sampledAt, updatedAt, available }) {
      driverUpsert.run(driverId, lat, lng, sampledAt ?? null, updatedAt, available ? 1 : 0);
      return true;
    },
    async getByDriverId(driverId) {
      if (!driverId) return null;
      return driverById.get(driverId) ?? null;
    },
    async listAll() {
      return driverAll.all();
    },
    async deleteByDriverId(driverId) {
      if (!driverId) return true;
      driverDeleteById.run(driverId);
      return true;
    },
    async listAvailableSinceInBounds({ sinceMs, minLat, maxLat, minLng, maxLng, limit }) {
      return driversSinceInBounds.all(
        sinceMs,
        minLat,
        maxLat,
        minLng,
        maxLng,
        typeof limit === "number" && Number.isFinite(limit) ? limit : 5000
      );
    },
    async listAvailableForDispatch() {
      return driversAvailableSince.all();
    },
  };

  const rideNotifications = {
    async listByRideId(rideId) {
      if (!rideId) return [];
      return rideNotificationsByRideId.all(rideId);
    },
    async upsertMany(items) {
      const safeItems = Array.isArray(items)
        ? items.filter(
            (item) =>
              item &&
              typeof item.rideId === "string" &&
              item.rideId.trim().length > 0 &&
              typeof item.driverId === "string" &&
              item.driverId.trim().length > 0
          )
        : [];
      if (safeItems.length === 0) return true;
      rideNotificationsUpsertMany(safeItems);
      return true;
    },
  };

  const runtime = {
    async ping() {
      const row = db.prepare("SELECT 1 AS ok").get();
      return {
        ok: row?.ok === 1,
        dbTimestamp: Date.now(),
      };
    },
    async getOutboxMetrics({ now }) {
      const currentNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
      const row = outboxMetricsSummary.get(currentNow, currentNow) ?? {};
      const oldestReadyAvailableAt = row.oldestReadyAvailableAt ?? null;
      const oldestUnprocessedCreatedAt = row.oldestUnprocessedCreatedAt ?? null;

      return {
        pendingCount: row.pendingCount ?? 0,
        failedCount: row.failedCount ?? 0,
        processingCount: row.processingCount ?? 0,
        readyCount: row.readyCount ?? 0,
        oldestReadyAvailableAt,
        oldestReadyAgeMs:
          oldestReadyAvailableAt == null ? null : Math.max(0, currentNow - oldestReadyAvailableAt),
        oldestUnprocessedCreatedAt,
        oldestUnprocessedAgeMs:
          oldestUnprocessedCreatedAt == null
            ? null
            : Math.max(0, currentNow - oldestUnprocessedCreatedAt),
      };
    },
    async getNotificationDeliveryMetrics({ now }) {
      const currentNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
      const row =
        notificationDeliveryMetricsSummary.get(
          currentNow - 3_600_000,
          currentNow,
          currentNow
        ) ?? {};
      const oldestReadyAvailableAt = row.oldestReadyAvailableAt ?? null;
      return {
        pendingCount: row.pendingCount ?? 0,
        failedCount: row.failedCount ?? 0,
        processingCount: row.processingCount ?? 0,
        recentExpiredCount: row.recentExpiredCount ?? 0,
        readyCount: row.readyCount ?? 0,
        oldestReadyAvailableAt,
        oldestReadyAgeMs:
          oldestReadyAvailableAt == null
            ? null
            : Math.max(0, currentNow - oldestReadyAvailableAt),
      };
    },
    async getWorkerHealthMetrics({ now, claimConflictWindowMs } = {}) {
      const currentNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
      const recentWindowMs =
        typeof claimConflictWindowMs === "number" && Number.isFinite(claimConflictWindowMs)
          ? Math.max(0, Math.trunc(claimConflictWindowMs))
          : 300_000;
      const outbox = await this.getOutboxMetrics({ now: currentNow });
      const snapshot = workerHealthSnapshotByKey.get("global") ?? {};
      const handlerRows = workerEventTypeMetricsList.all();
      const claimSince = currentNow - recentWindowMs;
      const claimSummary = workerClaimConflictRecentSummary.get(claimSince) ?? {};
      const claimRows = workerClaimConflictRecentByEventType.all(claimSince);

      let processedCount = 0;
      let failedCount = 0;
      let retriedCount = 0;
      let lostClaimCount = 0;
      const byEventType = {};
      for (const row of handlerRows) {
        const eventType = (row?.eventType ?? "unknown").toString().trim() || "unknown";
        const processed = Number(row?.processedCount ?? 0);
        const failed = Number(row?.failedCount ?? 0);
        const retried = Number(row?.retriedCount ?? 0);
        const lostClaim = Number(row?.lostClaimCount ?? 0);
        processedCount += processed;
        failedCount += failed;
        retriedCount += retried;
        lostClaimCount += lostClaim;
        byEventType[eventType] = {
          processedCount: processed,
          failedCount: failed,
          retriedCount: retried,
          lostClaimCount: lostClaim,
          lastFailureAt: row?.lastFailureAt ?? null,
          lastFailureMessage: row?.lastFailureMessage ?? null,
          updatedAt: row?.updatedAt ?? null,
        };
      }

      const lostClaimByEventType = {};
      for (const row of claimRows) {
        const eventType = (row?.eventType ?? "unknown").toString().trim() || "unknown";
        lostClaimByEventType[eventType] = Number(row?.recentLostClaimCount ?? 0);
      }

      return {
        outbox: {
          ...outbox,
          backlogCount:
            Number(outbox?.pendingCount ?? 0) +
            Number(outbox?.failedCount ?? 0) +
            Number(outbox?.processingCount ?? 0),
        },
        claims: {
          recentWindowMs,
          recentLostClaimCount: Number(claimSummary?.recentLostClaimCount ?? 0),
          lastLostClaimAt: claimSummary?.lastLostClaimAt ?? null,
          lostClaimByEventType,
        },
        reconcile: {
          lastRunAt: snapshot?.lastReconcileAt ?? null,
          lastRunDurationMs: snapshot?.lastReconcileDurationMs ?? null,
          lastLagMs:
            snapshot?.lastReconcileAt == null ? null : Math.max(0, currentNow - snapshot.lastReconcileAt),
          lastDueCount: snapshot?.lastReconcileDueCount ?? null,
          lastEnqueuedCount: snapshot?.lastReconcileEnqueuedCount ?? null,
        },
        handlers: {
          totals: {
            processedCount,
            failedCount,
            retriedCount,
            lostClaimCount,
          },
          byEventType,
        },
      };
    },
    async listWorkerStatuses({ limit } = {}) {
      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 10;
      return workerRuntimeStatusList.all(safeLimit).map(workerRuntimeStatusFromDb).filter(Boolean);
    },
    async upsertWorkerStatus(status) {
      const existing = workerRuntimeStatusFromDb(workerRuntimeStatusByWorkerId.get(status.workerId));
      const next = {
        ...existing,
        ...status,
        processingEnabled: status.processingEnabled === true,
        startedAt:
          status.startedAt ??
          existing?.startedAt ??
          status.updatedAt ??
          Date.now(),
      };

      workerRuntimeStatusUpsert.run(
        next.workerId,
        next.releaseEnv,
        next.status,
        next.processingEnabled ? 1 : 0,
        next.startedAt,
        next.lastHeartbeatAt ?? null,
        next.lastClaimAt ?? null,
        next.lastClaimedCount ?? null,
        next.lastProcessedEventAt ?? null,
        next.lastProcessedEventId ?? null,
        next.lastProcessedEventType ?? null,
        next.lastReconcileAt ?? null,
        next.lastReconcileDueCount ?? null,
        next.lastReconcileEnqueuedCount ?? null,
        next.lastErrorAt ?? null,
        next.lastError ?? null,
        next.stopRequestedAt ?? null,
        next.stoppedAt ?? null,
        next.updatedAt ?? Date.now()
      );

      return { ok: true, workerId: next.workerId };
    },
    async upsertWorkerHealthSnapshot(snapshot) {
      workerHealthSnapshotUpsert.run(
        "global",
        snapshot?.lastReconcileAt ?? null,
        snapshot?.lastReconcileDurationMs ?? null,
        snapshot?.lastReconcileDueCount ?? null,
        snapshot?.lastReconcileEnqueuedCount ?? null,
        snapshot?.updatedAt ?? Date.now()
      );
      return { ok: true, snapshotKey: "global" };
    },
    async recordWorkerEventTypeMetric(metric) {
      const eventType = (metric?.eventType ?? "").toString().trim() || "unknown";
      workerEventTypeMetricUpsert.run(
        eventType,
        Number(metric?.processedDelta ?? 0),
        Number(metric?.failedDelta ?? 0),
        Number(metric?.retriedDelta ?? 0),
        Number(metric?.lostClaimDelta ?? 0),
        metric?.lastFailureAt ?? null,
        metric?.lastFailureMessage ?? null,
        metric?.updatedAt ?? Date.now()
      );
      return { ok: true, eventType };
    },
    async recordWorkerClaimConflict(conflict) {
      workerClaimConflictInsert.run(
        (conflict?.workerId ?? "").toString().trim() || null,
        (conflict?.eventType ?? "").toString().trim() || "unknown",
        conflict?.createdAt ?? Date.now()
      );
      return { ok: true };
    },
  };

  const workflow = {
    rides: {
      async createRideRequest({
        rideId,
        pickupId,
        pickupName,
        pickupLat,
        pickupLng,
        destinationId,
        destLat,
        destLng,
        destinationName,
        studentId,
        studentName,
        studentPhone,
        scheduledTimeLabel,
        rideType = "private",
        seatCount = 1,
        seatCapacity = 1,
        scheduleType = "on_demand",
        scheduledDate = null,
        scheduledDepartureAt = null,
        latestArrivalAt = null,
        dispatchAt = null,
        scheduleGroupKey = null,
        scheduledBatchCapacity = null,
        scheduledDispatchLeadMinutes = SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES_DEFAULT,
        scheduledBookingCutoffBufferMinutes = SHARED_SCHEDULED_BOOKING_CUTOFF_BUFFER_MINUTES_DEFAULT,
        scheduledLatestArrivalWindowMinutes = SHARED_SCHEDULED_LATEST_ARRIVAL_WINDOW_MS / 60000,
        scheduledAlternativeLimit = SHARED_SCHEDULED_ALTERNATIVE_LIMIT,
        createdAt,
        updatedAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        const normalizedRideType = rideType === "shared" ? "shared" : "private";
        const normalizedScheduleType = scheduleType === "scheduled" ? "scheduled" : "on_demand";
        const requestedSeats = Math.max(1, Math.trunc(Number(seatCount) || 1));
        const capacity = Math.max(1, Math.trunc(Number(seatCapacity) || 1));
        const batchCapacity = Math.max(
          capacity,
          Math.trunc(Number(scheduledBatchCapacity) || capacity * 10)
        );
        // The external batchCapacity field remains seat-derived for API
        // compatibility; scheduled fullness is enforced by departure-wide
        // group count across all batches sharing a departure slot.
        const maxGroupsPerDeparture = Math.max(1, Math.floor(batchCapacity / capacity));
        const requestNow = Math.trunc(Number(createdAt) || Date.now());
        const dispatchLeadMs =
          Math.max(1, Math.trunc(Number(scheduledDispatchLeadMinutes) || 0)) * 60 * 1000;
        const bookingCutoffBufferMs =
          Math.max(0, Math.trunc(Number(scheduledBookingCutoffBufferMinutes) || 0)) *
          60 * 1000;
        const latestArrivalWindowMs =
          Math.max(1, Math.trunc(Number(scheduledLatestArrivalWindowMinutes) || 0)) *
          60 * 1000;
        const alternativeLimit = Math.max(
          1,
          Math.trunc(Number(scheduledAlternativeLimit) || SHARED_SCHEDULED_ALTERNATIVE_LIMIT)
        );
        const effectiveDispatchAt =
          normalizedScheduleType === "scheduled" && scheduledDepartureAt != null
            ? Number(scheduledDepartureAt) - dispatchLeadMs
            : dispatchAt;
        const resolvedScheduleGroupKey =
          scheduleGroupKey ??
          (normalizedScheduleType === "scheduled" &&
          pickupId &&
          destinationId &&
          scheduledDate &&
          scheduledDepartureAt != null
            ? `${pickupId}:${destinationId}:${scheduledDate}:${scheduledDepartureAt}`
            : null);

        if (normalizedScheduleType === "scheduled" && normalizedRideType !== "shared") {
          return {
            ok: false,
            reason: "invalid_scheduled_private_ride",
            rideId,
          };
        }

        if (
          normalizedScheduleType === "scheduled" &&
          (!scheduledDate ||
            scheduledDepartureAt == null ||
            latestArrivalAt == null ||
            effectiveDispatchAt == null ||
            !resolvedScheduleGroupKey)
        ) {
          return {
            ok: false,
            reason: "invalid_scheduled_request",
            rideId,
          };
        }
        if (
          normalizedScheduleType === "scheduled" &&
          Number(effectiveDispatchAt) - bookingCutoffBufferMs <= requestNow
        ) {
          return {
            ok: false,
            reason: "scheduled_dispatch_window_closed",
            rideId,
          };
        }

        if (studentId) {
          healTerminalPassengerRowsByStudent.run(
            requestNow,
            requestNow,
            requestNow,
            studentId
          );
          const existingActiveRide =
            ridesLatestActiveByStudent.get(
            studentId,
            "waiting_for_match",
            "scheduled_confirmed",
            "scheduled_dispatching",
            "waiting",
            "accepted",
            "picked_up",
            "in_progress"
            ) ?? activePassengerByStudent.get(studentId);
          if (existingActiveRide) {
            return {
              ok: false,
              reason: "active_ride_exists",
              rideId: existingActiveRide.id,
            };
          }
        }

        if (ridesById.get(rideId)) {
          return {
            ok: false,
            reason: "duplicate_ride_id",
            rideId,
          };
        }

        if (normalizedRideType === "shared") {
          if (!pickupId || !destinationId) {
            return {
              ok: false,
              reason: "shared_route_ids_required",
              rideId,
            };
          }
          if (requestedSeats > capacity) {
            return {
              ok: false,
              reason: "seat_count_exceeds_capacity",
              rideId,
            };
          }

          db.exec("BEGIN IMMEDIATE");
          try {
            let group =
              normalizedScheduleType === "scheduled"
                ? sharedScheduledReplacementGroupBySchedule.get(
                    pickupId,
                    destinationId,
                    scheduledDepartureAt,
                    requestedSeats
                  )
                : sharedOpenGroupByRoute.get(pickupId, destinationId, requestedSeats);
            if (normalizedScheduleType === "scheduled") {
              if (!group) {
                scheduledDepartureCapacityEnsure.run(
                  scheduledDepartureAt,
                  updatedAt ?? requestNow
                );
                group = sharedScheduledReplacementGroupBySchedule.get(
                  pickupId,
                  destinationId,
                  scheduledDepartureAt,
                  requestedSeats
                );
              }

              const activeGroups =
                Number(
                  sharedScheduledDepartureGroupCount.get(scheduledDepartureAt)?.totalGroups
                ) || 0;
              if (!group && activeGroups >= maxGroupsPerDeparture) {
                const bookedSeats =
                  Number(
                    sharedScheduledBatchSeatCount.get(
                      pickupId,
                      destinationId,
                      scheduledDepartureAt
                    )?.totalSeats
                  ) || 0;
                sharedScheduledAttemptInsert.run(
                  randomUUID(),
                  rideId,
                  studentId ?? null,
                  null,
                  null,
                  requestNow,
                  Number(scheduledDepartureAt),
                  "batch_full",
                  null,
                  pickupId ?? null,
                  pickupName ?? null,
                  destinationId ?? null,
                  destinationName ?? null,
                  scheduledTimeLabel ?? null,
                  requestNow,
                  updatedAt ?? requestNow
                );
                db.exec("COMMIT");
                return {
                  ok: false,
                  reason: "scheduled_batch_full",
                  rideId,
                  batchCapacity,
                  bookedSeats,
                  requestedSeats,
                  alternatives: [],
                };
              }
            }

            let groupCreated = false;
            if (!group) {
              ridesInsert.run(
                rideId,
                pickupId,
                pickupName,
                pickupLat,
                pickupLng,
                destinationId,
                destLat,
                destLng,
                destinationName,
                "waiting_for_match",
                "shared",
                0,
                capacity,
                0,
                normalizedScheduleType,
                scheduledDate ?? null,
                scheduledDepartureAt ?? null,
                latestArrivalAt ?? null,
                effectiveDispatchAt ?? null,
                resolvedScheduleGroupKey,
                normalizedScheduleType === "scheduled" ? "seat_reserved" : null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                scheduledTimeLabel ?? null,
                null,
                null,
                createdAt,
                updatedAt
              );
              group = ridesById.get(rideId);
              groupCreated = true;
            }

            const passengerId = randomUUID();
            ridePassengerInsert.run(
              passengerId,
              group.id,
              studentId ?? null,
              studentName ?? null,
              studentPhone ?? null,
              requestedSeats,
              null,
              null,
              "active",
              null,
              null,
              createdAt,
              updatedAt
            );

            if (normalizedScheduleType === "scheduled") {
              const groupedAt = [
                "scheduled_confirmed",
                "scheduled_dispatching",
                "waiting",
                "accepted",
                "picked_up",
                "in_progress",
                "completed",
              ].includes(group.status)
                ? updatedAt ?? requestNow
                : null;
              sharedScheduledAttemptInsert.run(
                randomUUID(),
                rideId,
                studentId ?? null,
                group.id,
                passengerId,
                requestNow,
                Number(scheduledDepartureAt),
                "admitted",
                groupedAt,
                pickupId ?? null,
                pickupName ?? null,
                destinationId ?? null,
                destinationName ?? null,
                scheduledTimeLabel ?? null,
                requestNow,
                updatedAt ?? requestNow
              );
            }

            const activePassengers = ridePassengersActiveByRide.all(group.id);
            const totalSeats = activePassengers.reduce(
              (sum, passenger) => sum + (Number(passenger.seatCount) || 0),
              0
            );
            const passengerCount = activePassengers.length;
            rideSharedTotalsUpdate.run(totalSeats, passengerCount, updatedAt, group.id);

            let nextStatus = group.status ?? "waiting_for_match";
            if (totalSeats >= capacity) {
              if (
                normalizedScheduleType === "scheduled" &&
                (group.status ?? "waiting_for_match") === "waiting_for_match"
              ) {
                rideSharedScheduledConfirm.run(updatedAt, group.id);
                enqueueOutboxEvent({
                  aggregateType: "ride",
                  aggregateId: group.id,
                  eventType: "ride.status_changed",
                  payloadJson: {
                    rideId: group.id,
                    status: "scheduled_confirmed",
                    updatedAt,
                  },
                  dedupeKey: `ride.scheduled_confirmed:${group.id}:${updatedAt}`,
                  availableAt: updatedAt,
                  createdAt: updatedAt,
                });
                db.exec("COMMIT");
                return {
                  ok: true,
                  rideId: group.id,
                  status: "scheduled_confirmed",
                };
              }

              if (normalizedScheduleType === "scheduled") {
                refreshPendingDriverOfferSnapshotsForRide({
                  rideId: group.id,
                  updatedAt,
                  mutationKey: `shared_join:${studentId ?? "anonymous"}:${updatedAt}`,
                });
                enqueueOutboxEvent({
                  aggregateType: "ride",
                  aggregateId: group.id,
                  eventType: "ride.status_changed",
                  payloadJson: {
                    rideId: group.id,
                    status: nextStatus,
                    updatedAt,
                  },
                  dedupeKey: `ride.shared_join:${group.id}:${studentId ?? "anonymous"}:${updatedAt}`,
                  availableAt: updatedAt,
                  createdAt: updatedAt,
                });
                db.exec("COMMIT");
                return {
                  ok: true,
                  rideId: group.id,
                  status: nextStatus,
                };
              }

              rideSharedDispatch.run(updatedAt, group.id);
              const searchWindow = computeSearchWindow({
                createdAt: group.createdAt ?? createdAt,
                now: updatedAt,
                stepMeters,
                maxMeters,
                stepIntervalMs,
              });
              rideSearchStateUpsert.run(
                group.id,
                "searching",
                searchWindow.currentStep,
                searchWindow.maxStep,
                searchWindow.currentRadiusMeters,
                searchWindow.maxRadiusMeters,
                0,
                null,
                null,
                null,
                searchWindow.nextExpansionAt,
                group.createdAt ?? createdAt,
                updatedAt
              );
              enqueueOutboxEvent({
                aggregateType: "ride",
                aggregateId: group.id,
                eventType: "ride.requested",
                payloadJson: {
                  rideId: group.id,
                  studentId: null,
                  pickupLat,
                  pickupLng,
                  pickupName,
                  destinationName,
                  destLat,
                  destLng,
                  scheduledTimeLabel: scheduledTimeLabel ?? null,
                  createdAt: group.createdAt ?? createdAt,
                  matching: {
                    stepMeters,
                    maxMeters,
                    stepIntervalMs,
                  },
                },
                dedupeKey: `ride.requested:${group.id}`,
                availableAt: updatedAt,
                createdAt: updatedAt,
              });
              nextStatus = "waiting";
            } else if (
              normalizedScheduleType === "scheduled" &&
              nextStatus !== "waiting_for_match"
            ) {
              refreshPendingDriverOfferSnapshotsForRide({
                rideId: group.id,
                updatedAt,
                mutationKey: `shared_join:${studentId ?? "anonymous"}:${updatedAt}`,
              });
              enqueueOutboxEvent({
                aggregateType: "ride",
                aggregateId: group.id,
                eventType: "ride.status_changed",
                payloadJson: {
                  rideId: group.id,
                  status: nextStatus,
                  updatedAt,
                },
                dedupeKey: `ride.shared_join:${group.id}:${studentId ?? "anonymous"}:${updatedAt}`,
                availableAt: updatedAt,
                createdAt: updatedAt,
              });
            } else if (!groupCreated) {
              enqueueOutboxEvent({
                aggregateType: "ride",
                aggregateId: group.id,
                eventType: "ride.status_changed",
                payloadJson: {
                  rideId: group.id,
                  status: "waiting_for_match",
                  updatedAt,
                },
                dedupeKey: `ride.shared_matching:${group.id}:${updatedAt}`,
                availableAt: updatedAt,
                createdAt: updatedAt,
              });
            }

            db.exec("COMMIT");
            return {
              ok: true,
              rideId: group.id,
              status: nextStatus,
            };
          } catch (error) {
            try {
              db.exec("ROLLBACK");
            } catch (_) {}
            throw error;
          }
        }

        ridesInsert.run(
          rideId,
          pickupId ?? null,
          pickupName,
          pickupLat,
          pickupLng,
          destinationId ?? null,
          destLat,
          destLng,
          destinationName,
          "waiting",
          "private",
          1,
          1,
          1,
          normalizedScheduleType,
          scheduledDate ?? null,
          scheduledDepartureAt ?? null,
          latestArrivalAt ?? null,
          dispatchAt ?? null,
          resolvedScheduleGroupKey,
          null,
          null,
          null,
          null,
          null,
          studentId ?? null,
          studentName ?? null,
          studentPhone ?? null,
          null,
          null,
          null,
          null,
          scheduledTimeLabel ?? null,
          null,
          null,
          createdAt,
          updatedAt
        );

        const searchWindow = computeSearchWindow({
          createdAt,
          now: createdAt,
          stepMeters,
          maxMeters,
          stepIntervalMs,
        });

        rideSearchStateUpsert.run(
          rideId,
          "searching",
          searchWindow.currentStep,
          searchWindow.maxStep,
          searchWindow.currentRadiusMeters,
          searchWindow.maxRadiusMeters,
          0,
          null,
          null,
          null,
          searchWindow.nextExpansionAt,
          createdAt,
          updatedAt
        );

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.requested",
          payloadJson: {
            rideId,
            studentId: studentId ?? null,
            pickupLat,
            pickupLng,
            pickupName,
            destinationName,
            destLat,
            destLng,
            scheduledTimeLabel: scheduledTimeLabel ?? null,
            createdAt,
            matching: {
              stepMeters,
              maxMeters,
              stepIntervalMs,
            },
          },
          dedupeKey: `ride.requested:${rideId}`,
          availableAt: createdAt,
          createdAt,
        });

        return {
          ok: true,
          rideId,
          status: "waiting",
        };
      },
      async cancelSharedSeat({ rideId, studentId, updatedAt, cancelledAt }) {
        if (!rideId || !studentId) {
          return { ok: false, reason: "missing_identity", rideId };
        }
        db.exec("BEGIN IMMEDIATE");
        try {
          const ride = ridesById.get(rideId);
          const currentStatus = ride?.status ?? null;
          const isScheduledShared =
            ride?.rideType === "shared" && ride?.scheduleType === "scheduled";
          const cancellableStatuses = isScheduledShared
            ? new Set([
                "waiting_for_match",
                "scheduled_confirmed",
                "scheduled_dispatching",
                "waiting",
                "accepted",
              ])
            : new Set(["waiting_for_match"]);
          if (
            !ride ||
            ride.rideType !== "shared" ||
            !cancellableStatuses.has(currentStatus) ||
            (ride.studentStatusDetail ?? "") === "grace_window"
          ) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "not_cancellable", rideId };
          }
          const passenger = ridePassengerActiveByRideStudent.get(rideId, studentId);
          if (!passenger) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "passenger_not_found", rideId };
          }
          if (
            passenger.noShowGraceStartedAt != null ||
            passenger.noShowGraceEndsAt != null
          ) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "grace_window", rideId };
          }
          ridePassengerMarkStatus.run("cancelled", updatedAt, passenger.id);
          const activePassengers = ridePassengersActiveByRide.all(rideId);
          const totalSeats = activePassengers.reduce(
            (sum, item) => sum + (Number(item.seatCount) || 0),
            0
          );
          const passengerCount = activePassengers.length;
          if (passengerCount === 0) {
            rideSharedCancelIfEmpty.run(cancelledAt, updatedAt, rideId);
            if (
              currentStatus === "scheduled_dispatching" ||
              currentStatus === "waiting" ||
              currentStatus === "accepted"
            ) {
              const existingState = rideSearchStateByRideId.get(rideId);
              if (existingState) {
                rideSearchStateUpsert.run(
                  rideId,
                  "cancelled",
                  existingState.currentStep,
                  existingState.maxStep,
                  existingState.currentRadiusMeters,
                  existingState.maxRadiusMeters,
                  existingState.notifiedDriversCount,
                  existingState.lastNotifiedAt ?? null,
                  existingState.lastNotifiedStep ?? null,
                  existingState.lastExpandedAt ?? null,
                  null,
                  existingState.createdAt,
                  updatedAt
                );
              }

              driverOfferWithdrawPendingByRide.run(updatedAt, cancelledAt, rideId);
              enqueueOutboxEvent({
                aggregateType: "ride",
                aggregateId: rideId,
                eventType: "ride.cancelled",
                payloadJson: {
                  rideId,
                  cancelledBy: studentId,
                  cancelledAt,
                },
                dedupeKey: `ride.cancelled:${rideId}:${cancelledAt}`,
                availableAt: updatedAt,
                createdAt: updatedAt,
              });
            }
          } else {
            let nextStatus = currentStatus;
            if (currentStatus === "scheduled_confirmed") {
              rideSharedScheduledReopenAfterSeatCancel.run(
                totalSeats,
                passengerCount,
                updatedAt,
                rideId
              );
              nextStatus = "waiting_for_match";
            } else {
              rideSharedSeatCancelKeepStatus.run(
                totalSeats,
                passengerCount,
                updatedAt,
                rideId
              );
              if (currentStatus === "scheduled_dispatching" || currentStatus === "waiting") {
                refreshPendingDriverOfferSnapshotsForRide({
                  rideId,
                  updatedAt,
                  mutationKey: `shared_cancel_seat:${studentId}:${updatedAt}`,
                });
              }
            }
            enqueueOutboxEvent({
              aggregateType: "ride",
              aggregateId: rideId,
              eventType: "ride.status_changed",
              payloadJson: {
                rideId,
                status: nextStatus,
                updatedAt,
              },
              dedupeKey: `ride.shared_cancel_seat:${rideId}:${studentId}:${updatedAt}`,
              availableAt: updatedAt,
              createdAt: updatedAt,
            });
          }
          db.exec("COMMIT");
          return {
            ok: true,
            rideId,
            seatCount: passenger.seatCount ?? 1,
            studentName: passenger.studentName ?? null,
            studentPhone: passenger.studentPhone ?? null,
            status:
              passengerCount === 0
                ? "cancelled"
                : currentStatus === "scheduled_confirmed"
                  ? "waiting_for_match"
                  : currentStatus,
          };
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch (_) {}
          throw error;
        }
      },
      async switchSharedSeatToPrivate({
        rideId,
        privateRideId,
        studentId,
        updatedAt,
        cancelledAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        if (!rideId || !privateRideId || !studentId) {
          return { ok: false, reason: "missing_identity", rideId };
        }
        db.exec("BEGIN IMMEDIATE");
        try {
          const ride = ridesById.get(rideId);
          const rideStatus = ride?.status ?? "";
          const studentStatusDetail = ride?.studentStatusDetail ?? "";
          const canSwitchSharedSeat =
            ride?.rideType === "shared" &&
            (rideStatus === "waiting_for_match" ||
              (ride?.scheduleType === "scheduled" &&
                ["scheduled_dispatching", "waiting"].includes(rideStatus) &&
                ["matching_failed", "driver_assignment_failed"].includes(
                  studentStatusDetail
                )));
          if (!ride || !canSwitchSharedSeat) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "not_switchable", rideId };
          }
          if (ridesById.get(privateRideId)) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "duplicate_private_ride_id", rideId };
          }
          const passenger = ridePassengerActiveByRideStudent.get(rideId, studentId);
          if (!passenger) {
            db.exec("ROLLBACK");
            return { ok: false, reason: "passenger_not_found", rideId };
          }
          ridePassengerMarkStatus.run("switched_private", updatedAt, passenger.id);
          const activePassengers = ridePassengersActiveByRide.all(rideId);
          const totalSeats = activePassengers.reduce(
            (sum, item) => sum + (Number(item.seatCount) || 0),
            0
          );
          const passengerCount = activePassengers.length;
          if (passengerCount === 0) {
            rideSharedCancelIfEmpty.run(cancelledAt, updatedAt, rideId);
          } else {
            rideSharedTotalsUpdate.run(totalSeats, passengerCount, updatedAt, rideId);
            enqueueOutboxEvent({
              aggregateType: "ride",
              aggregateId: rideId,
              eventType: "ride.status_changed",
              payloadJson: {
                rideId,
                status: ride.status,
                updatedAt,
              },
              dedupeKey: `ride.shared_switch_private:${rideId}:${studentId}:${updatedAt}`,
              availableAt: updatedAt,
              createdAt: updatedAt,
            });
          }

          ridesInsert.run(
            privateRideId,
            ride.pickupId ?? null,
            ride.pickupName,
            ride.pickupLat,
            ride.pickupLng,
            ride.destinationId ?? null,
            ride.destLat,
            ride.destLng,
            ride.destinationName,
            "waiting",
            "private",
            passenger.seatCount ?? 1,
            passenger.seatCount ?? 1,
            1,
            "on_demand",
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            studentId,
            passenger.studentName ?? ride.studentName ?? null,
            passenger.studentPhone ?? ride.studentPhone ?? null,
            null,
            null,
            null,
            null,
            ride.scheduledTimeLabel ?? null,
            null,
            null,
            updatedAt,
            updatedAt
          );

          const searchWindow = computeSearchWindow({
            createdAt: updatedAt,
            now: updatedAt,
            stepMeters,
            maxMeters,
            stepIntervalMs,
          });
          rideSearchStateUpsert.run(
            privateRideId,
            "searching",
            searchWindow.currentStep,
            searchWindow.maxStep,
            searchWindow.currentRadiusMeters,
            searchWindow.maxRadiusMeters,
            0,
            null,
            null,
            null,
            searchWindow.nextExpansionAt,
            updatedAt,
            updatedAt
          );
          enqueueOutboxEvent({
            aggregateType: "ride",
            aggregateId: privateRideId,
            eventType: "ride.requested",
            payloadJson: {
              rideId: privateRideId,
              studentId,
              pickupLat: ride.pickupLat,
              pickupLng: ride.pickupLng,
              pickupName: ride.pickupName,
              destinationName: ride.destinationName,
              destLat: ride.destLat,
              destLng: ride.destLng,
              scheduledTimeLabel: ride.scheduledTimeLabel ?? null,
              createdAt: updatedAt,
              matching: {
                stepMeters,
                maxMeters,
                stepIntervalMs,
              },
            },
            dedupeKey: `ride.requested:${privateRideId}`,
            availableAt: updatedAt,
            createdAt: updatedAt,
          });

          db.exec("COMMIT");
          return {
            ok: true,
            rideId,
            privateRideId,
            status: "waiting",
          };
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch (_) {}
          throw error;
        }
      },
      async claimRideAcceptance({
        rideId,
        driverId,
        driverName,
        driverPhone,
        vehicleInfo,
        updatedAt,
      }) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const activeRideCount =
            Number(ridesActiveCountByDriverForAcceptance.get(driverId)?.c ?? 0) || 0;
          if (activeRideCount >= MAX_ACTIVE_DRIVER_RIDES) {
            db.exec("COMMIT");
            return {
              ok: false,
              reason: "driver_active_ride_limit_reached",
              rideId,
              driverId,
              activeRideCount,
              maxActiveRideCount: MAX_ACTIVE_DRIVER_RIDES,
            };
          }

          const result = ridesAccept.run(
            driverId,
            driverName,
            driverPhone,
            vehicleInfo,
            updatedAt,
            rideId
          );
          if (result.changes < 1) {
            db.exec("COMMIT");
            return {
              ok: false,
              reason: "not_waiting",
              rideId,
            };
          }

          driverOfferAccept.run(updatedAt, updatedAt, rideId, driverId);
          driverOfferWithdrawSiblings.run(updatedAt, updatedAt, rideId, driverId);

          const existingState = rideSearchStateByRideId.get(rideId);
          if (existingState) {
            rideSearchStateUpsert.run(
              rideId,
              "matched",
              existingState.currentStep,
              existingState.maxStep,
              existingState.currentRadiusMeters,
              existingState.maxRadiusMeters,
              existingState.notifiedDriversCount,
              existingState.lastNotifiedAt ?? null,
              existingState.lastNotifiedStep ?? null,
              existingState.lastExpandedAt ?? null,
              null,
              existingState.createdAt,
              updatedAt
            );
          }

          enqueueOutboxEvent({
            aggregateType: "ride",
            aggregateId: rideId,
            eventType: "ride.accepted",
            payloadJson: {
              rideId,
              driverId,
              acceptedAt: updatedAt,
            },
            dedupeKey: `ride.accepted:${rideId}:${driverId}`,
            availableAt: updatedAt,
            createdAt: updatedAt,
          });

          db.exec("COMMIT");
          return {
            ok: true,
            rideId,
            status: "accepted",
            driverId,
          };
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch (_) {}
          throw error;
        }
      },
      async requeueAcceptedRide({
        rideId,
        driverId,
        updatedAt,
        stepMeters,
        maxMeters,
        stepIntervalMs,
      }) {
        const result = ridesRevertToWaiting.run(updatedAt, rideId, driverId);
        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_requeueable",
            rideId,
          };
        }

        const ride = ridesById.get(rideId);
        const searchWindow = computeSearchWindow({
          createdAt: ride?.createdAt ?? updatedAt,
          now: updatedAt,
          stepMeters,
          maxMeters,
          stepIntervalMs,
        });

        rideSearchStateUpsert.run(
          rideId,
          "searching",
          searchWindow.currentStep,
          searchWindow.maxStep,
          searchWindow.currentRadiusMeters,
          searchWindow.maxRadiusMeters,
          0,
          null,
          null,
          null,
          searchWindow.nextExpansionAt,
          ride?.createdAt ?? updatedAt,
          updatedAt
        );

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.requeued",
          payloadJson: {
            rideId,
            driverId,
            requeuedAt: updatedAt,
          },
          dedupeKey: `ride.requeued:${rideId}:${updatedAt}`,
          availableAt: updatedAt,
          createdAt: updatedAt,
        });

        return {
          ok: true,
          rideId,
          status: "waiting",
        };
      },
      async cancelWaitingOrAcceptedRide({
        rideId,
        cancelledBy,
        updatedAt,
        cancelledAt,
      }) {
        const result = db.prepare(`
          UPDATE rides
          SET status = 'cancelled',
              rideStateVersion = rideStateVersion + 1,
              updatedAt = ?,
              cancelledAt = ?
          WHERE id = ?
            AND status IN ('waiting', 'accepted', 'scheduled_confirmed', 'scheduled_dispatching')
        `).run(updatedAt, cancelledAt, rideId);

        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_cancellable",
            rideId,
          };
        }

        const existingState = rideSearchStateByRideId.get(rideId);
        if (existingState) {
          rideSearchStateUpsert.run(
            rideId,
            "cancelled",
            existingState.currentStep,
            existingState.maxStep,
            existingState.currentRadiusMeters,
            existingState.maxRadiusMeters,
            existingState.notifiedDriversCount,
            existingState.lastNotifiedAt ?? null,
            existingState.lastNotifiedStep ?? null,
            existingState.lastExpandedAt ?? null,
            null,
            existingState.createdAt,
            updatedAt
          );
        }

        driverOfferWithdrawPendingByRide.run(updatedAt, cancelledAt, rideId);
        ridePassengersMarkActiveByRideStatus.run("cancelled", updatedAt, rideId);

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.cancelled",
          payloadJson: {
            rideId,
            cancelledBy,
            cancelledAt,
          },
          dedupeKey: `ride.cancelled:${rideId}:${cancelledAt}`,
          availableAt: updatedAt,
          createdAt: updatedAt,
        });

        return {
          ok: true,
          rideId,
          status: "cancelled",
        };
      },
      async completeActiveRide({ rideId, driverId, updatedAt, completedAt }) {
        const result = db.prepare(`
          UPDATE rides
          SET status = 'completed',
              studentStatusDetail = 'ride_completed',
              rideStateVersion = rideStateVersion + 1,
              updatedAt = ?,
              completedAt = ?
          WHERE id = ?
            AND driverId = ?
            AND status IN ('accepted', 'picked_up', 'in_progress')
        `).run(updatedAt, completedAt, rideId, driverId);

        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_completable",
            rideId,
          };
        }

        const existingState = rideSearchStateByRideId.get(rideId);
        if (existingState) {
          rideSearchStateUpsert.run(
            rideId,
            "completed",
            existingState.currentStep,
            existingState.maxStep,
            existingState.currentRadiusMeters,
            existingState.maxRadiusMeters,
            existingState.notifiedDriversCount,
            existingState.lastNotifiedAt ?? null,
            existingState.lastNotifiedStep ?? null,
            existingState.lastExpandedAt ?? null,
            null,
            existingState.createdAt,
            updatedAt
          );
        }

        driverOfferWithdrawPendingByRide.run(updatedAt, completedAt, rideId);
        ridePassengersMarkActiveByRideStatus.run("completed", updatedAt, rideId);

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.completed",
          payloadJson: {
            rideId,
            driverId,
            completedAt,
          },
          dedupeKey: `ride.completed:${rideId}:${completedAt}`,
          availableAt: updatedAt,
          createdAt: updatedAt,
        });

        return {
          ok: true,
          rideId,
          status: "completed",
        };
      },
      async updateActiveRideProgress({ rideId, driverId, status, updatedAt }) {
        if (status !== "picked_up" && status !== "in_progress") {
          return {
            ok: false,
            reason: "invalid_status",
            rideId,
            status,
          };
        }

        const result = db.prepare(`
          UPDATE rides
          SET status = ?,
              studentStatusDetail = 'ride_active',
              rideStateVersion = rideStateVersion + 1,
              updatedAt = ?
          WHERE id = ?
            AND driverId = ?
            AND status IN ('accepted', 'picked_up', 'in_progress')
        `).run(status, updatedAt, rideId, driverId);

        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_progressable",
            rideId,
          };
        }

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.status_changed",
          payloadJson: {
            rideId,
            driverId,
            status,
            updatedAt,
          },
          dedupeKey: `ride.status_changed:${rideId}:${status}:${updatedAt}`,
          availableAt: updatedAt,
          createdAt: updatedAt,
        });

        return {
          ok: true,
          rideId,
          status,
        };
      },
      async markStudentNoShow({
        rideId,
        driverId,
        updatedAt,
        graceWindowEndsAt,
      }) {
        const result = ridesOpenGraceWindow.run(
          graceWindowEndsAt,
          updatedAt,
          rideId,
          driverId,
          updatedAt
        );
        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_no_show_eligible",
            rideId,
          };
        }

        enqueueOutboxEvent({
          aggregateType: "ride",
          aggregateId: rideId,
          eventType: "ride.grace_window_started",
          payloadJson: {
            rideId,
            driverId,
            graceWindowEndsAt,
            updatedAt,
          },
          dedupeKey: `ride.grace_window_started:${rideId}:${graceWindowEndsAt}`,
          availableAt: updatedAt,
          createdAt: updatedAt,
        });

        return {
          ok: true,
          rideId,
          status: "accepted",
          studentStatusDetail: "grace_window",
          graceWindowEndsAt,
        };
      },
    },
    scheduledGraceWindows: {
      async claimExpired({ now, limit }) {
        const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
        const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;
        const dueRides = scheduledGraceWindowDueRides.all(safeNow, safeLimit);
        if (dueRides.length === 0) {
          return {
            ok: true,
            claimedCount: 0,
            missedCount: 0,
            rideIds: [],
          };
        }

        const rideIds = [];
        let missedCount = 0;
        for (const ride of dueRides) {
          const result = scheduledGraceWindowMarkMissed.run(safeNow, ride.id, safeNow);
          if (result.changes < 1) continue;

          const existingState = rideSearchStateByRideId.get(ride.id);
          if (existingState) {
            rideSearchStateUpsert.run(
              ride.id,
              "missed",
              existingState.currentStep,
              existingState.maxStep,
              existingState.currentRadiusMeters,
              existingState.maxRadiusMeters,
              existingState.notifiedDriversCount,
              existingState.lastNotifiedAt ?? null,
              existingState.lastNotifiedStep ?? null,
              existingState.lastExpandedAt ?? null,
              null,
              existingState.createdAt,
              safeNow
            );
          }

          ridePassengersMarkActiveByRideStatus.run("missed", safeNow, ride.id);
          enqueueOutboxEvent({
            aggregateType: "ride",
            aggregateId: ride.id,
            eventType: "ride.missed",
            payloadJson: {
              rideId: ride.id,
              actorId: ride.driverId ?? null,
              missedAt: safeNow,
            },
            dedupeKey: `ride.missed:${ride.id}:${safeNow}`,
            availableAt: safeNow,
            createdAt: safeNow,
          });

          rideIds.push(ride.id);
          missedCount += 1;
        }

        return {
          ok: true,
          claimedCount: dueRides.length,
          missedCount,
          rideIds,
        };
      },
    },
    outbox: {
      async enqueueEvent({
        aggregateType,
        aggregateId,
        eventType,
        payloadJson,
        dedupeKey,
        availableAt,
        createdAt,
      }) {
        return enqueueOutboxEvent({
          aggregateType,
          aggregateId,
          eventType,
          payloadJson,
          dedupeKey,
          availableAt,
          createdAt,
        });
      },
      async claimBatch({ workerId, now, limit, processingLeaseMs }) {
        return outboxClaimBatch({ workerId, now, limit, processingLeaseMs });
      },
      async completeEvent({ eventId, workerId, lockToken, processedAt }) {
        const result = outboxComplete.run(processedAt, eventId, workerId, lockToken ?? null);
        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_claimed_by_worker",
            eventId,
          };
        }
        return {
          ok: true,
          eventId,
        };
      },
      async failEvent({ eventId, workerId, lockToken, availableAt, lastError }) {
        const result = outboxFail.run(availableAt, lastError ?? null, eventId, workerId, lockToken ?? null);
        if (result.changes < 1) {
          return {
            ok: false,
            reason: "not_claimed_by_worker",
            eventId,
          };
        }
        return {
          ok: true,
          eventId,
        };
      },
    },
    notificationAttempts: {
      async enqueueAttempt(args) {
        return enqueueNotificationAttempt(args ?? {});
      },
      async claimDue({ workerId, now, limit, processingLeaseMs }) {
        return claimNotificationAttempts({ workerId, now, limit, processingLeaseMs });
      },
      async claimByDedupeKey({ dedupeKey, workerId, now, processingLeaseMs }) {
        return claimNotificationAttemptByDedupeKey({
          dedupeKey,
          workerId,
          now,
          processingLeaseMs,
        });
      },
      async markSent({ attemptId, workerId, lockToken, sentAt }) {
        const safeSentAt =
          typeof sentAt === "number" && Number.isFinite(sentAt) ? Math.trunc(sentAt) : Date.now();
        const result = notificationAttemptMarkSent.run(
          safeSentAt,
          safeSentAt,
          attemptId,
          workerId,
          lockToken ?? null
        );
        return result.changes > 0
          ? { ok: true, attemptId }
          : { ok: false, reason: "not_claimed_by_worker", attemptId };
      },
      async scheduleRetry({ attemptId, workerId, lockToken, availableAt, lastError, lastErrorCode, updatedAt }) {
        const safeUpdatedAt =
          typeof updatedAt === "number" && Number.isFinite(updatedAt)
            ? Math.trunc(updatedAt)
            : Date.now();
        const result = notificationAttemptScheduleRetry.run(
          availableAt,
          lastError ?? null,
          lastErrorCode ?? null,
          safeUpdatedAt,
          attemptId,
          workerId,
          lockToken ?? null
        );
        return result.changes > 0
          ? { ok: true, attemptId }
          : { ok: false, reason: "not_retryable_or_not_claimed", attemptId };
      },
      async markFailed({ attemptId, workerId, lockToken, lastError, lastErrorCode, updatedAt }) {
        const safeUpdatedAt =
          typeof updatedAt === "number" && Number.isFinite(updatedAt)
            ? Math.trunc(updatedAt)
            : Date.now();
        const result = notificationAttemptMarkFailed.run(
          lastError ?? null,
          lastErrorCode ?? null,
          safeUpdatedAt,
          attemptId,
          workerId,
          lockToken ?? null
        );
        return result.changes > 0
          ? { ok: true, attemptId }
          : { ok: false, reason: "not_claimed_by_worker", attemptId };
      },
      async getByDedupeKey(dedupeKey) {
        if (!dedupeKey) return null;
        return notificationAttemptFromDb(notificationAttemptByDedupeKey.get(dedupeKey) ?? null);
      },
      async markExpired({ attemptId, workerId, lockToken, expiredAt }) {
        const safeExpiredAt =
          typeof expiredAt === 'number' && Number.isFinite(expiredAt)
            ? Math.trunc(expiredAt)
            : Date.now();
        const result = notificationAttemptMarkExpired.run(
          safeExpiredAt,
          attemptId,
          workerId,
          lockToken ?? null
        );
        return result.changes > 0
          ? { ok: true, attemptId }
          : { ok: false, reason: 'not_claimed_by_worker', attemptId };
      },
      async reactivateRecipient({ recipientId, now }) {
        const safeNow =
          typeof now === 'number' && Number.isFinite(now) ? Math.trunc(now) : Date.now();
        const result = notificationAttemptReactivateRecipient.run(
          safeNow,
          safeNow,
          recipientId,
          safeNow
        );
        return { ok: true, reactivatedCount: result.changes };
      },
    },
    driverOffers: {
      async getById(offerId) {
        if (!offerId) return null;
        return driverOfferFromDb(driverOfferById.get(offerId) ?? null);
      },
      async listByRideId(rideId) {
        if (!rideId) return [];
        return driverOffersByRideId.all(rideId).map(driverOfferFromDb).filter(Boolean);
      },
      async listPendingByDriverId({ driverId, limit }) {
        const safeDriverId = (driverId ?? "").toString().trim();
        if (!safeDriverId) return [];
        const safeLimit =
          typeof limit === "number" && Number.isFinite(limit)
            ? Math.min(500, Math.max(1, Math.trunc(limit)))
            : 100;
        return pendingDriverOffersByDriverId
          .all(safeDriverId, safeLimit)
          .map(driverOfferFromDb)
          .filter(Boolean);
      },
      async enqueueMissingCreatedEvents({ now, limit } = {}) {
        return enqueueMissingDriverOfferCreatedEvents({ now, limit });
      },
    },
    rideSearchState: {
      async getByRideId(rideId) {
        if (!rideId) return null;
        return rideSearchStateFromDb(rideSearchStateByRideId.get(rideId) ?? null);
      },
      async listDue({ now, limit }) {
        const safeLimit =
          typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;
        return rideSearchStateDue.all(now, safeLimit).map(rideSearchStateFromDb).filter(Boolean);
      },
      async applyDispatch(args) {
        return applySearchDispatch(args);
      },
    },
    scheduledDispatch: {
      async claimDue(args) {
        return dispatchDueScheduledRides(args ?? {});
      },
    },
    scheduledRideLifecycle: {
      async advanceDue(args) {
        return advanceDueScheduledRideLifecycle(args ?? {});
      },
    },
  };

  logger?.info?.({ event: "storage_ready", mode: "sqlite" });

  const ridePassengers = {
    async listByRideId(rideId) {
      if (!rideId) return [];
      return ridePassengersByRide.all(rideId).map(ridePassengerFromDb).filter(Boolean);
    },
    async listActiveByRideId(rideId) {
      if (!rideId) return [];
      return ridePassengersActiveByRide.all(rideId).map(ridePassengerFromDb).filter(Boolean);
    },
    async getByRideAndId({ rideId, passengerId }) {
      if (!rideId || !passengerId) return null;
      return ridePassengerFromDb(ridePassengerByRideId.get(rideId, passengerId) ?? null);
    },
    async getByRideAndStudent({ rideId, studentId }) {
      if (!rideId || !studentId) return null;
      return ridePassengerFromDb(ridePassengerByRideStudent.get(rideId, studentId) ?? null);
    },
    async startNoShowGrace({ rideId, passengerId, updatedAt, graceWindowEndsAt }) {
      if (!rideId || !passengerId) return { ok: false, reason: "invalid_passenger" };
      const passenger = ridePassengerByRideId.get(rideId, passengerId);
      if (!passenger) return { ok: false, reason: "passenger_not_found" };
      if (passenger.status !== "active") return { ok: false, reason: "passenger_not_active" };
      if (passenger.noShowGraceEndsAt != null) {
        return {
          ok: true,
          passenger: ridePassengerFromDb(passenger),
          graceWindowEndsAt: passenger.noShowGraceEndsAt,
          alreadyStarted: true,
        };
      }

      const result = db.transaction(() => {
        const update = ridePassengerOpenNoShowGrace.run(
          updatedAt,
          graceWindowEndsAt,
          updatedAt,
          rideId,
          passengerId
        );
        if (update.changes < 1) return null;
        rideTouchStateVersion.run(updatedAt, rideId);
        return ridePassengerByRideId.get(rideId, passengerId) ?? null;
      })();

      if (!result) return { ok: false, reason: "grace_not_started" };
      return {
        ok: true,
        passenger: ridePassengerFromDb(result),
        graceWindowEndsAt: result.noShowGraceEndsAt,
        alreadyStarted: false,
      };
    },
    async markNoShow({ rideId, passengerId, updatedAt }) {
      if (!rideId || !passengerId) return { ok: false, reason: "invalid_passenger" };
      const result = db.transaction(() => {
        const update = ridePassengerMarkNoShow.run(
          updatedAt,
          rideId,
          passengerId,
          updatedAt
        );
        if (update.changes < 1) {
          const passenger = ridePassengerByRideId.get(rideId, passengerId) ?? null;
          return { passenger, terminalRide: false, updated: false };
        }

        const activeCount = Number(rideActivePassengerCount.get(rideId)?.count ?? 0);
        if (activeCount === 0) {
          ridesUpdateStatus.run(
            "missed",
            "missed",
            "missed",
            null,
            null,
            updatedAt,
            rideId
          );
        } else {
          const totals = rideActivePassengerTotals.get(rideId) ?? {};
          const primary = rideActivePassengerPrimary.get(rideId) ?? {};
          rideSharedActivePassengerSummaryUpdate.run(
            Number(totals.totalSeats ?? 0),
            Number(totals.passengerCount ?? activeCount),
            primary.studentId ?? null,
            primary.studentName ?? null,
            primary.studentPhone ?? null,
            updatedAt,
            rideId
          );
        }
        return {
          passenger: ridePassengerByRideId.get(rideId, passengerId) ?? null,
          terminalRide: activeCount === 0,
          updated: true,
        };
      })();

      if (!result?.updated) {
        return {
          ok: false,
          reason: "no_show_not_eligible",
          passenger: ridePassengerFromDb(result?.passenger ?? null),
        };
      }
      return {
        ok: true,
        passenger: ridePassengerFromDb(result.passenger),
        terminalRide: result.terminalRide,
      };
    },
  };

  const sharedScheduledMetrics = {
    async getSummary({ from, to, asOf }) {
      const metadata = db.prepare(`
        SELECT trackingCompleteFrom
        FROM shared_scheduled_metrics_metadata
        WHERE singleton = 1
      `).get();
      const trackingCompleteFrom = Number(metadata?.trackingCompleteFrom ?? asOf);
      const effectiveFrom = Math.max(from, trackingCompleteFrom);
      const row = db.prepare(`
        SELECT
          COUNT(*) AS totalRideRequests,
          SUM(CASE WHEN completedAt IS NOT NULL THEN 1 ELSE 0 END) AS servedCount,
          SUM(CASE WHEN groupedAt IS NOT NULL THEN 1 ELSE 0 END) AS groupedCount,
          SUM(CASE
            WHEN outcome = 'admitted'
              AND groupedAt IS NULL
              AND cancelledBeforeGroupingAt IS NULL
              AND (matchingFailedAt IS NOT NULL OR scheduledDepartureAt <= ?)
            THEN 1 ELSE 0
          END) AS groupingFailureCount,
          SUM(CASE WHEN outcome = 'batch_full' THEN 1 ELSE 0 END)
            AS batchFullErrorCount
        FROM shared_scheduled_booking_attempts
        WHERE attemptedAt >= ?
          AND attemptedAt < ?
      `).get(asOf, effectiveFrom, to);
      const totalRideRequests = Number(row?.totalRideRequests ?? 0);
      const groupedCount = Number(row?.groupedCount ?? 0);
      return {
        totalRideRequests,
        servedCount: Number(row?.servedCount ?? 0),
        groupedCount,
        groupingFailureCount: Number(row?.groupingFailureCount ?? 0),
        batchFullErrorCount: Number(row?.batchFullErrorCount ?? 0),
        notGroupedCount: totalRideRequests - groupedCount,
        trackingCompleteFrom,
        effectiveFrom,
        coverageComplete: from >= trackingCompleteFrom,
        calculatedAt: asOf,
      };
    },
    async getDashboard({ from, to, asOf, routeOffset, routeLimit }) {
      const summary = await this.getSummary({ from, to, asOf });
      const baseParameters = [summary.effectiveFrom, to];
      const routeTotalRow = db.prepare(`
        WITH cohort AS (
          SELECT
            CASE CAST(strftime(
              '%w', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER)
              WHEN 0 THEN 7
              ELSE CAST(strftime(
                '%w', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
              ) AS INTEGER)
            END AS weekday,
            CAST(strftime(
              '%H', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) * 60 + CAST(strftime(
              '%M', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) AS slotMinutes,
            COALESCE(attempts.pickupId, '') AS pickupId,
            COALESCE(
              NULLIF(TRIM(attempts.pickupName), ''), 'Unknown route'
            ) AS pickupName,
            COALESCE(attempts.destinationId, '') AS destinationId,
            COALESCE(
              NULLIF(TRIM(attempts.destinationName), ''), 'Unknown route'
            ) AS destinationName
          FROM shared_scheduled_booking_attempts AS attempts
          WHERE attempts.attemptedAt >= ? AND attempts.attemptedAt < ?
        ), routeGroups AS (
          SELECT 1
          FROM cohort
          GROUP BY weekday, slotMinutes, pickupId, pickupName,
            destinationId, destinationName
        )
        SELECT COUNT(*) AS totalRows FROM routeGroups
      `).get(...baseParameters);
      const demandByRoute = db.prepare(`
        WITH cohort AS (
          SELECT
            CASE CAST(strftime(
              '%w', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER)
              WHEN 0 THEN 7
              ELSE CAST(strftime(
                '%w', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
              ) AS INTEGER)
            END AS weekday,
            CAST(strftime(
              '%H', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) * 60 + CAST(strftime(
              '%M', attempts.scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) AS slotMinutes,
            COALESCE(attempts.pickupId, '') AS pickupId,
            COALESCE(
              NULLIF(TRIM(attempts.pickupName), ''), 'Unknown route'
            ) AS pickupName,
            COALESCE(attempts.destinationId, '') AS destinationId,
            COALESCE(
              NULLIF(TRIM(attempts.destinationName), ''), 'Unknown route'
            ) AS destinationName,
            attempts.groupedAt,
            rides.status AS currentRideStatus,
            rides.studentStatusDetail AS currentStudentStatusDetail,
            rides.driverId AS currentDriverId
          FROM shared_scheduled_booking_attempts AS attempts
          LEFT JOIN rides ON rides.id = attempts.rideId
          WHERE attempts.attemptedAt >= ? AND attempts.attemptedAt < ?
        )
        SELECT
          weekday, slotMinutes, pickupId, pickupName, destinationId,
          destinationName, COUNT(*) AS requested,
          SUM(CASE WHEN groupedAt IS NOT NULL THEN 1 ELSE 0 END) AS grouped,
          SUM(CASE
            WHEN groupedAt IS NOT NULL
              AND currentRideStatus IN ('scheduled_dispatching', 'waiting')
              AND currentStudentStatusDetail IS NOT 'driver_assignment_failed'
              AND NULLIF(TRIM(currentDriverId), '') IS NULL
            THEN 1 ELSE 0
          END) AS assigningDriver,
          SUM(CASE
            WHEN groupedAt IS NOT NULL
              AND currentRideStatus IN ('accepted', 'picked_up', 'in_progress')
              AND NULLIF(TRIM(currentDriverId), '') IS NOT NULL
            THEN 1 ELSE 0
          END) AS driverAssigned
        FROM cohort
        GROUP BY weekday, slotMinutes, pickupId, pickupName,
          destinationId, destinationName
        ORDER BY weekday, slotMinutes, pickupName, destinationName,
          pickupId, destinationId
        LIMIT ? OFFSET ?
      `).all(...baseParameters, routeLimit, routeOffset).map((row) => ({
        ...row,
        weekday: Number(row.weekday),
        slotMinutes: Number(row.slotMinutes),
        requested: Number(row.requested),
        grouped: Number(row.grouped),
        assigningDriver: Number(row.assigningDriver),
        driverAssigned: Number(row.driverAssigned),
        notGrouped: Number(row.requested) - Number(row.grouped),
      }));
      const demandByTime = db.prepare(`
        WITH cohort AS (
          SELECT
            CASE CAST(strftime(
              '%w', scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER)
              WHEN 0 THEN 7
              ELSE CAST(strftime(
                '%w', scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
              ) AS INTEGER)
            END AS weekday,
            CAST(strftime(
              '%H', scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) * 60 + CAST(strftime(
              '%M', scheduledDepartureAt / 1000, 'unixepoch', '+1 hours'
            ) AS INTEGER) AS slotMinutes,
            completedAt,
            outcome
          FROM shared_scheduled_booking_attempts
          WHERE attemptedAt >= ? AND attemptedAt < ?
        )
        SELECT
          weekday, slotMinutes, COUNT(*) AS requested,
          SUM(CASE WHEN completedAt IS NOT NULL THEN 1 ELSE 0 END) AS served,
          SUM(CASE WHEN outcome = 'batch_full' THEN 1 ELSE 0 END) AS batchFull
        FROM cohort
        GROUP BY weekday, slotMinutes
        ORDER BY weekday, slotMinutes
      `).all(...baseParameters).map((row) => ({
        weekday: Number(row.weekday),
        slotMinutes: Number(row.slotMinutes),
        requested: Number(row.requested),
        served: Number(row.served),
        batchFull: Number(row.batchFull),
      }));
      const unattributed = db.prepare(`
        SELECT COUNT(*) AS total
        FROM shared_scheduled_booking_attempts
        WHERE attemptedAt >= ? AND attemptedAt < ?
          AND (
            pickupName IS NULL OR TRIM(pickupName) = ''
            OR destinationName IS NULL OR TRIM(destinationName) = ''
          )
      `).get(...baseParameters);
      return {
        ...summary,
        demandByRoute,
        demandByTime,
        routeTotalRows: Number(routeTotalRow?.totalRows ?? 0),
        unattributedRequestCount: Number(unattributed?.total ?? 0),
      };
    },
  };
  const driverEfficiency = {
    async getSummary({ from, to }) {
      const row = db.prepare(`
        SELECT
          COUNT(*) AS acceptedCount,
          SUM(CASE WHEN outcome = 'completed' THEN 1 ELSE 0 END) AS completedCount,
          SUM(CASE WHEN outcome = 'driver_cancelled' THEN 1 ELSE 0 END)
            AS driverCancellationCount
        FROM driver_ride_assignments
        WHERE acceptedAt >= ?
          AND acceptedAt < ?
      `).get(from, to);
      const metadata = db.prepare(`
        SELECT trackingCompleteFrom
        FROM driver_efficiency_metadata
        WHERE singleton = 1
      `).get();
      return {
        acceptedCount: Number(row?.acceptedCount ?? 0),
        completedCount: Number(row?.completedCount ?? 0),
        driverCancellationCount: Number(row?.driverCancellationCount ?? 0),
        trackingCompleteFrom: metadata?.trackingCompleteFrom ?? null,
      };
    },
    async getMetricsForDriverIds({ driverIds, from, to }) {
      const normalizedIds = Array.isArray(driverIds)
        ? Array.from(
            new Set(
              driverIds
                .map((value) => (value ?? "").toString().trim())
                .filter(Boolean)
            )
          )
        : [];
      if (normalizedIds.length === 0) return [];

      return db.prepare(`
        SELECT
          driverId,
          COUNT(*) AS acceptedCount,
          SUM(CASE WHEN outcome = 'completed' THEN 1 ELSE 0 END) AS completedCount,
          SUM(CASE WHEN outcome = 'driver_cancelled' THEN 1 ELSE 0 END)
            AS driverCancellationCount
        FROM driver_ride_assignments
        WHERE driverId IN (SELECT value FROM json_each(?))
          AND acceptedAt >= ?
          AND acceptedAt < ?
        GROUP BY driverId
      `).all(JSON.stringify(normalizedIds), from, to).map((row) => ({
        driverId: row.driverId,
        acceptedCount: Number(row.acceptedCount ?? 0),
        completedCount: Number(row.completedCount ?? 0),
        driverCancellationCount: Number(row.driverCancellationCount ?? 0),
      }));
    },
  };

  return {
    rides,
    ridePassengers,
    pickupPoints,
    managedLocations,
    fcmTokens,
    campaignNotifications,
    entitlements,
    subscriptions,
    billingEvents,
    routeFares,
    driverLocations,
    rideNotifications,
    runtime,
    workflow,
    driverEfficiency,
    sharedScheduledMetrics,
    close: () => {
      try {
        db.close();
      } catch (_) {}
    },
  };
}

module.exports = {
  createSqliteStores,
};






