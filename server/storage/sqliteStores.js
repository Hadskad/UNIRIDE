const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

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
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
    processedAt: row.processedAt ?? null,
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
    CREATE UNIQUE INDEX IF NOT EXISTS rides_active_student_unique_idx
      ON rides(studentId)
      WHERE studentId IS NOT NULL
        AND status IN ('waiting', 'accepted', 'picked_up', 'in_progress');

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
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS user_fcm_tokens_uid_idx ON user_fcm_tokens(uid);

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
      lastError TEXT,
      createdAt INTEGER NOT NULL,
      processedAt INTEGER
    );

    CREATE INDEX IF NOT EXISTS outbox_events_status_available_created_idx
      ON outbox_events(status, availableAt, createdAt);
    CREATE INDEX IF NOT EXISTS outbox_events_aggregate_idx
      ON outbox_events(aggregateType, aggregateId, createdAt DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS outbox_events_dedupe_key_unique_idx
      ON outbox_events(dedupeKey)
      WHERE dedupeKey IS NOT NULL;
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
  alterIfMissing("ALTER TABLE driver_locations ADD COLUMN sampledAt INTEGER;");

  db.prepare(`
    INSERT INTO app_config (key, valueInt, updatedAt)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO NOTHING
  `).run("free_completed_rides_limit", 10, Date.now());
  db.prepare(`
    INSERT INTO app_config (key, valueInt, updatedAt)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO NOTHING
  `).run("billing_monthly_amount_naira", 1000, Date.now());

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
      studentId,
      studentName,
      studentPhone,
      scheduledTimeLabel,
      completedAt,
      cancelledAt,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ridesById = db.prepare("SELECT * FROM rides WHERE id = ?");
  const ridesWaiting = db.prepare(`
    SELECT id, pickupId, pickupName, pickupLat, pickupLng, destinationId, destLat, destLng, destinationName, status, scheduledTimeLabel, createdAt
    FROM rides
    WHERE status = 'waiting'
  `);
  const ridesAccept = db.prepare(`
    UPDATE rides
    SET status = 'accepted',
        driverId = ?,
        driverName = ?,
        driverPhone = ?,
        vehicleInfo = ?,
        updatedAt = ?
    WHERE id = ? AND status = 'waiting'
  `);
  const ridesUpdateStatus = db.prepare(`
    UPDATE rides
    SET status = ?,
        completedAt = COALESCE(?, completedAt),
        cancelledAt = COALESCE(?, cancelledAt),
        updatedAt = ?
    WHERE id = ?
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
        updatedAt = ?
    WHERE id = ?
  `);
  const ridesRevertToWaiting = db.prepare(`
    UPDATE rides
    SET status = 'waiting',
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
      AND status IN (?, ?, ?, ?)
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT 1
  `);
  const ridesLatestActiveByDriver = db.prepare(`
    SELECT *
    FROM rides
    WHERE driverId = ?
      AND status IN (?, ?, ?, ?)
    ORDER BY updatedAt DESC, createdAt DESC
    LIMIT 1
  `);
  const ridesByStatuses = db.prepare(`
    SELECT *
    FROM rides
    WHERE status IN (${["?", "?", "?", "?"].join(", ")})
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
    INSERT INTO user_fcm_tokens (uid, token, platform, updatedAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET
      uid = excluded.uid,
      platform = excluded.platform,
      updatedAt = excluded.updatedAt
  `);
  const fcmTokensForUid = db.prepare(
    "SELECT token FROM user_fcm_tokens WHERE uid = ? ORDER BY updatedAt DESC LIMIT 50"
  );
  const fcmDeleteToken = db.prepare("DELETE FROM user_fcm_tokens WHERE token = ?");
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
  const outboxClaimBatch = ({ workerId, now, limit }) => {
    const safeWorkerId = (workerId ?? "").toString().trim();
    const safeLimit = typeof limit === "number" && Number.isFinite(limit) ? Math.trunc(limit) : 0;
    if (!safeWorkerId || safeLimit <= 0) return [];

    const safeNow = typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();

    db.exec("BEGIN IMMEDIATE");
    try {
      const candidates = outboxClaimCandidates.all(safeNow, safeLimit);
      const claimed = [];

      for (const candidate of candidates) {
        const result = outboxClaimById.run(safeNow, safeWorkerId, candidate.id);
        if (result.changes > 0) {
          const row = outboxById.get(candidate.id);
          if (row) claimed.push(outboxEventFromDb(row));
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
      lastError,
      createdAt,
      processedAt
    FROM outbox_events
    WHERE id = ?
  `);
  const outboxClaimCandidates = db.prepare(`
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
        attemptCount = attemptCount + 1,
        lastError = NULL
    WHERE id = ?
      AND status IN ('pending', 'failed')
  `);
  const outboxComplete = db.prepare(`
    UPDATE outbox_events
    SET status = 'processed',
        processedAt = ?,
        lockedAt = NULL,
        lockedBy = NULL
    WHERE id = ?
      AND lockedBy = ?
  `);
  const outboxFail = db.prepare(`
    UPDATE outbox_events
    SET status = 'failed',
        availableAt = ?,
        lastError = ?,
        lockedAt = NULL,
        lockedBy = NULL,
        processedAt = NULL
    WHERE id = ?
      AND lockedBy = ?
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
        ride.studentId,
        ride.studentName,
        ride.studentPhone,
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
      ridesUpdateStatus.run(status, completedAt ?? null, cancelledAt ?? null, updatedAt, rideId);
      return true;
    },
    async countCompletedRidesByStudent(studentId) {
      if (!studentId) return 0;
      return ridesCompletedCountByStudent.get(studentId)?.c ?? 0;
    },
    async getLatestActiveRideByStudent(studentId, statuses) {
      if (!studentId || !Array.isArray(statuses) || statuses.length !== 4) return null;
      return (
        ridesLatestActiveByStudent.get(
          studentId,
          statuses[0],
          statuses[1],
          statuses[2],
          statuses[3]
        ) ?? null
      );
    },
    async getLatestActiveRideByDriver(driverId, statuses) {
      if (!driverId || !Array.isArray(statuses) || statuses.length !== 4) return null;
      return (
        ridesLatestActiveByDriver.get(
          driverId,
          statuses[0],
          statuses[1],
          statuses[2],
          statuses[3]
        ) ?? null
      );
    },
    async listRidesByStatuses({ statuses, limit }) {
      const safeStatuses = Array.isArray(statuses)
        ? statuses.filter((status) => typeof status === "string" && status.trim().length > 0)
        : [];
      if (safeStatuses.length === 0 || safeStatuses.length > 4) return [];

      const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;

      const params = [...safeStatuses];
      while (params.length < 4) {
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
      ridesSetFareDetails.run(
        driverToPickupMeters,
        routeBaseFareNaira ?? null,
        driverPickupSurchargeNaira ?? null,
        fareNaira,
        fareMessage ?? null,
        fareCalculatedAt,
        now,
        rideId
      );
      return true;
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
    async upsertToken({ uid, token, platform, updatedAt }) {
      fcmUpsert.run(uid, token, platform, updatedAt);
      return true;
    },
    async tokensForUid(uid) {
      const rows = fcmTokensForUid.all(uid);
      return rows.map((r) => (r.token ?? "").toString()).filter((t) => t.trim().length > 0);
    },
    async deleteToken(token) {
      fcmDeleteToken.run(token);
      return true;
    },
  };

  const entitlements = {
    async getConfig(key) {
      if (!key) return null;
      return appConfigByKey.get(key) ?? null;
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

  const workflow = {
    outbox: {
      async claimBatch({ workerId, now, limit }) {
        return outboxClaimBatch({ workerId, now, limit });
      },
      async completeEvent({ eventId, workerId, processedAt }) {
        const result = outboxComplete.run(processedAt, eventId, workerId);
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
      async failEvent({ eventId, workerId, availableAt, lastError }) {
        const result = outboxFail.run(availableAt, lastError ?? null, eventId, workerId);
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
  };

  logger?.info?.({ event: "storage_ready", mode: "sqlite" });

  return {
    rides,
    pickupPoints,
    managedLocations,
    fcmTokens,
    entitlements,
    subscriptions,
    billingEvents,
    routeFares,
    driverLocations,
    rideNotifications,
    workflow,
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
