const path = require("path");
const Database = require("better-sqlite3");

function createDb() {
  const dbPath =
    process.env.UNIRIDE_DB_PATH || path.join(__dirname, "..", "uniride.db");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS rides (
      id TEXT PRIMARY KEY,
      pickupName TEXT NOT NULL,
      pickupLat REAL NOT NULL,
      pickupLng REAL NOT NULL,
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
      driverToPickupMeters REAL,
      pickupToDestinationMeters REAL,
      totalMeters REAL,
      fareNaira INTEGER,
      fareCalculatedAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS rides_status_idx ON rides(status);
    CREATE INDEX IF NOT EXISTS rides_createdAt_idx ON rides(createdAt);

    CREATE TABLE IF NOT EXISTS pickup_points (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      createdAt INTEGER NOT NULL,
      createdBy TEXT
    );

    CREATE INDEX IF NOT EXISTS pickup_points_createdAt_idx ON pickup_points(createdAt);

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
      updatedAt INTEGER NOT NULL,
      available INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS driver_locations_updatedAt_idx ON driver_locations(updatedAt);
    CREATE INDEX IF NOT EXISTS driver_locations_available_idx ON driver_locations(available);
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
  alterIfMissing("ALTER TABLE rides ADD COLUMN fareNaira INTEGER;");
  alterIfMissing("ALTER TABLE rides ADD COLUMN fareCalculatedAt INTEGER;");

  return db;
}

function createSqliteStores({ logger } = {}) {
  const db = createDb();

  const ridesInsert = db.prepare(`
    INSERT INTO rides (
      id,
      pickupName,
      pickupLat,
      pickupLng,
      destLat,
      destLng,
      destinationName,
      status,
      studentId,
      studentName,
      studentPhone,
      createdAt,
      updatedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ridesById = db.prepare("SELECT * FROM rides WHERE id = ?");
  const ridesWaiting = db.prepare(`
    SELECT id, pickupName, pickupLat, pickupLng, destLat, destLng, destinationName, status, createdAt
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
  const ridesUpdateStatus = db.prepare("UPDATE rides SET status = ?, updatedAt = ? WHERE id = ?");
  const ridesSetFareDetails = db.prepare(`
    UPDATE rides
    SET driverToPickupMeters = ?,
        pickupToDestinationMeters = ?,
        totalMeters = ?,
        fareNaira = ?,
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
        fareNaira = NULL,
        fareCalculatedAt = NULL,
        updatedAt = ?
    WHERE id = ? AND status = 'accepted' AND driverId = ?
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

  const driverUpsert = db.prepare(`
    INSERT INTO driver_locations (driverId, lat, lng, updatedAt, available)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(driverId) DO UPDATE SET
      lat = excluded.lat,
      lng = excluded.lng,
      updatedAt = excluded.updatedAt,
      available = excluded.available
  `);
  const driversSinceInBounds = db.prepare(`
    SELECT driverId, lat, lng, updatedAt
    FROM driver_locations
    WHERE available = 1
      AND updatedAt >= ?
      AND lat BETWEEN ? AND ?
      AND lng BETWEEN ? AND ?
    LIMIT ?
  `);
  const driverById = db.prepare(`
    SELECT driverId, lat, lng, updatedAt
    FROM driver_locations
    WHERE driverId = ?
    LIMIT 1
  `);

  const rides = {
    async insertRide(ride) {
      ridesInsert.run(
        ride.id,
        ride.pickupName,
        ride.pickupLat,
        ride.pickupLng,
        ride.destLat,
        ride.destLng,
        ride.destinationName,
        ride.status,
        ride.studentId,
        ride.studentName,
        ride.studentPhone,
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
    async updateRideStatus({ rideId, status, updatedAt }) {
      ridesUpdateStatus.run(status, updatedAt, rideId);
      return true;
    },
    async setFareDetails({
      rideId,
      driverToPickupMeters,
      pickupToDestinationMeters,
      totalMeters,
      fareNaira,
      fareCalculatedAt,
    }) {
      const now = Date.now();
      ridesSetFareDetails.run(
        driverToPickupMeters,
        pickupToDestinationMeters,
        totalMeters,
        fareNaira,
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

  const driverLocations = {
    async upsertLocation({ driverId, lat, lng, updatedAt, available }) {
      driverUpsert.run(driverId, lat, lng, updatedAt, available ? 1 : 0);
      return true;
    },
    async getByDriverId(driverId) {
      if (!driverId) return null;
      return driverById.get(driverId) ?? null;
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

  logger?.info?.({ event: "storage_ready", mode: "sqlite" });

  return {
    rides,
    pickupPoints,
    fcmTokens,
    driverLocations,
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
