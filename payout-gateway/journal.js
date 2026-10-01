const crypto = require("crypto");

const NONCE_TTL_MS = 5 * 60 * 1000;
const OPERATION_LEASE_MS = 60 * 1000;
const HEALTH_WRITE_INTERVAL_MS = 10 * 1000;

function decodeJournalSecret(value) {
  const normalized = value?.toString().trim();
  if (!normalized) throw new Error("PAYOUT_JOURNAL_HMAC_SECRET is required.");
  const secret = Buffer.from(normalized, "base64");
  if (secret.length < 32 || secret.toString("base64").replace(/=+$/, "") !== normalized.replace(/=+$/, "")) {
    throw new Error("PAYOUT_JOURNAL_HMAC_SECRET must be a base64-encoded secret of at least 32 bytes.");
  }
  return secret;
}

function canonicalPayload(value) {
  if (Array.isArray(value)) return value.map(canonicalPayload);
  if (value == null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalPayload(value[key])])
  );
}

function createPayloadDigest(secret, payload) {
  return crypto
    .createHmac("sha256", secret)
    .update(JSON.stringify(canonicalPayload(payload)), "utf8")
    .digest("hex");
}

function parseJson(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  return JSON.parse(value);
}

function createMemoryGatewayJournal({ hmacSecret = Buffer.alloc(32, 7) } = {}) {
  const secret = Buffer.isBuffer(hmacSecret) ? hmacSecret : decodeJournalSecret(hmacSecret);
  const operations = new Map();
  const nonces = new Map();
  return {
    payloadDigest: (payload) => createPayloadDigest(secret, payload),
    claimNonce(key, nowMs, ttlMs = NONCE_TTL_MS) {
      for (const [nonce, expiresAt] of nonces) if (expiresAt <= nowMs) nonces.delete(nonce);
      if (nonces.has(key)) return false;
      nonces.set(key, nowMs + ttlMs);
      return true;
    },
    beginOperation({ idempotencyKey, payloadDigest, metadata, nowMs }) {
      const existing = operations.get(idempotencyKey);
      if (existing) {
        if (existing.payloadDigest !== payloadDigest) return { action: "conflict" };
        if (existing.state === "completed") return { action: "completed", response: existing.response };
        if (existing.state === "rejected") return { action: "rejected", error: existing.error };
        if (existing.leaseUntil > nowMs) return { action: "pending" };
        existing.updatedAt = nowMs;
        existing.leaseUntil = nowMs + OPERATION_LEASE_MS;
        return { action: "execute", state: existing.state };
      }
      operations.set(idempotencyKey, {
        payloadDigest,
        metadata,
        state: "received",
        response: null,
        error: null,
        createdAt: nowMs,
        updatedAt: nowMs,
        leaseUntil: nowMs + OPERATION_LEASE_MS,
      });
      return { action: "execute", state: "received" };
    },
    completeOperation({ idempotencyKey, response, nowMs }) {
      const entry = operations.get(idempotencyKey);
      if (!entry) throw new Error("Gateway operation was not journaled.");
      entry.state = "completed";
      entry.response = response;
      entry.error = null;
      entry.updatedAt = nowMs;
      entry.leaseUntil = null;
    },
    failOperation({ idempotencyKey, error, rejected, nowMs }) {
      const entry = operations.get(idempotencyKey);
      if (!entry) throw new Error("Gateway operation was not journaled.");
      entry.state = rejected ? "rejected" : "unknown";
      entry.error = error;
      entry.updatedAt = nowMs;
      entry.leaseUntil = null;
    },
    getOperation(idempotencyKey) {
      return operations.get(idempotencyKey) ?? null;
    },
    healthCheck() {
      return true;
    },
    close() {},
  };
}

function createSqliteGatewayJournal({ path, hmacSecret } = {}) {
  const databasePath = path?.toString().trim();
  if (!databasePath) throw new Error("PAYOUT_JOURNAL_PATH is required.");
  const secret = decodeJournalSecret(hmacSecret);
  // Loaded lazily so the main repository test runtime can remain on Node 20.
  const { DatabaseSync } = require("node:sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS payout_operations (
      idempotency_key TEXT PRIMARY KEY,
      payload_digest TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('received','unknown','completed','rejected')),
      withdrawal_id TEXT NOT NULL,
      attempt_id TEXT NOT NULL,
      provider_reference TEXT NOT NULL,
      response_json TEXT,
      error_json TEXT,
      lease_until_ms INTEGER,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS request_nonces (
      nonce_key TEXT PRIMARY KEY,
      expires_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS request_nonces_expiry ON request_nonces(expires_at_ms);
    CREATE TABLE IF NOT EXISTS journal_health (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      checked_at_ms INTEGER NOT NULL
    );
  `);
  const operationColumns = database.prepare("PRAGMA table_info(payout_operations)").all();
  if (!operationColumns.some((column) => column.name === "lease_until_ms")) {
    database.exec("ALTER TABLE payout_operations ADD COLUMN lease_until_ms INTEGER");
  }
  const statements = {
    deleteExpiredNonces: database.prepare("DELETE FROM request_nonces WHERE expires_at_ms <= ?"),
    insertNonce: database.prepare("INSERT OR IGNORE INTO request_nonces(nonce_key, expires_at_ms) VALUES (?, ?)"),
    getOperation: database.prepare("SELECT * FROM payout_operations WHERE idempotency_key = ?"),
    insertOperation: database.prepare(`
      INSERT INTO payout_operations(
        idempotency_key, payload_digest, state, withdrawal_id, attempt_id,
        provider_reference, lease_until_ms, created_at_ms, updated_at_ms
      ) VALUES (?, ?, 'received', ?, ?, ?, ?, ?, ?)
    `),
    touchOperation: database.prepare("UPDATE payout_operations SET lease_until_ms = ?, updated_at_ms = ? WHERE idempotency_key = ?"),
    completeOperation: database.prepare(`
      UPDATE payout_operations
      SET state = 'completed', response_json = ?, error_json = NULL, lease_until_ms = NULL, updated_at_ms = ?
      WHERE idempotency_key = ?
    `),
    failOperation: database.prepare(`
      UPDATE payout_operations
      SET state = ?, error_json = ?, lease_until_ms = NULL, updated_at_ms = ?
      WHERE idempotency_key = ?
    `),
    health: database.prepare(`
      INSERT INTO journal_health(singleton, checked_at_ms) VALUES (1, ?)
      ON CONFLICT(singleton) DO UPDATE SET checked_at_ms = excluded.checked_at_ms
    `),
  };

  function inImmediateTransaction(fn) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      database.exec("COMMIT");
      return value;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  function rowToOperation(row) {
    if (!row) return null;
    return {
      idempotencyKey: row.idempotency_key,
      payloadDigest: row.payload_digest,
      state: row.state,
      withdrawalId: row.withdrawal_id,
      attemptId: row.attempt_id,
      providerReference: row.provider_reference,
      response: parseJson(row.response_json),
      error: parseJson(row.error_json),
      createdAt: Number(row.created_at_ms),
      updatedAt: Number(row.updated_at_ms),
      leaseUntil: row.lease_until_ms == null ? null : Number(row.lease_until_ms),
    };
  }

  let lastHealthWriteAtMs = 0;

  return {
    payloadDigest: (payload) => createPayloadDigest(secret, payload),
    claimNonce(key, nowMs, ttlMs = NONCE_TTL_MS) {
      return inImmediateTransaction(() => {
        statements.deleteExpiredNonces.run(nowMs);
        return Number(statements.insertNonce.run(key, nowMs + ttlMs).changes) === 1;
      });
    },
    beginOperation({ idempotencyKey, payloadDigest, metadata, nowMs }) {
      return inImmediateTransaction(() => {
        const existing = rowToOperation(statements.getOperation.get(idempotencyKey));
        if (existing) {
          if (existing.payloadDigest !== payloadDigest) return { action: "conflict" };
          if (existing.state === "completed") return { action: "completed", response: existing.response };
          if (existing.state === "rejected") return { action: "rejected", error: existing.error };
          if (existing.leaseUntil != null && existing.leaseUntil > nowMs) {
            return { action: "pending" };
          }
          statements.touchOperation.run(nowMs + OPERATION_LEASE_MS, nowMs, idempotencyKey);
          return { action: "execute", state: existing.state };
        }
        statements.insertOperation.run(
          idempotencyKey,
          payloadDigest,
          metadata.withdrawalId,
          metadata.attemptId,
          metadata.providerReference,
          nowMs + OPERATION_LEASE_MS,
          nowMs,
          nowMs
        );
        return { action: "execute", state: "received" };
      });
    },
    completeOperation({ idempotencyKey, response, nowMs }) {
      if (Number(statements.completeOperation.run(JSON.stringify(response), nowMs, idempotencyKey).changes) !== 1) {
        throw new Error("Gateway operation was not journaled.");
      }
    },
    failOperation({ idempotencyKey, error, rejected, nowMs }) {
      if (
        Number(
          statements.failOperation.run(
            rejected ? "rejected" : "unknown",
            JSON.stringify(error),
            nowMs,
            idempotencyKey
          ).changes
        ) !== 1
      ) {
        throw new Error("Gateway operation was not journaled.");
      }
    },
    getOperation(idempotencyKey) {
      return rowToOperation(statements.getOperation.get(idempotencyKey));
    },
    healthCheck(nowMs = Date.now()) {
      if (
        lastHealthWriteAtMs > 0 &&
        nowMs >= lastHealthWriteAtMs &&
        nowMs - lastHealthWriteAtMs < HEALTH_WRITE_INTERVAL_MS
      ) {
        return true;
      }
      statements.health.run(nowMs);
      lastHealthWriteAtMs = nowMs;
      return true;
    },
    close() {
      database.close();
    },
  };
}

module.exports = {
  canonicalPayload,
  createMemoryGatewayJournal,
  createPayloadDigest,
  createSqliteGatewayJournal,
  decodeJournalSecret,
};
