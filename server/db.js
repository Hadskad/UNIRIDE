const path = require("path");

const Database = require("better-sqlite3");

const dbPath =
  process.env.UNIRIDE_DB_PATH || path.join(__dirname, "uniride.db");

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
`);

module.exports = db;
