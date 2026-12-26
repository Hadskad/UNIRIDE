const crypto = require("crypto");

const NONCE_TTL_MS = 5 * 60 * 1000;
const OPERATION_LEASE_MS = 60 * 1000;
const RECOVERY_LEASE_MS = 60 * 1000;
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
        return { action: "unresolved" };
      }
      operations.set(idempotencyKey, {
        idempotencyKey,
        payloadDigest,
        withdrawalId: metadata.withdrawalId,
        attemptId: metadata.attemptId,
        providerReference: metadata.providerReference,
        state: "received",
        response: null,
        error: null,
        createdAt: nowMs,
        updatedAt: nowMs,
        leaseUntil: nowMs + OPERATION_LEASE_MS,
        recoveryCount: 0,
        recoveryClaimToken: null,
        recoveryLeaseUntil: null,
        lastRecoveryAt: null,
        nextRecoveryAt: null,
        lastErrorClass: null,
        lastProviderHttpStatus: null,
      });
      return { action: "execute", state: "received" };
    },
    claimOperationRecovery({
      idempotencyKey,
      payloadDigest,
      metadata,
      claimToken,
      nowMs,
    }) {
      const entry = operations.get(idempotencyKey);
      if (!entry) return { action: "missing" };
      if (
        entry.payloadDigest !== payloadDigest ||
        entry.withdrawalId !== metadata.withdrawalId ||
        entry.attemptId !== metadata.attemptId ||
        entry.providerReference !== metadata.providerReference
      ) {
        return { action: "conflict" };
      }
      if (entry.state === "completed") return { action: "completed", response: entry.response };
      if (entry.state === "rejected") return { action: "rejected", error: entry.error };
      if (entry.nextRecoveryAt != null && entry.nextRecoveryAt > nowMs) {
        return { action: "not_due", nextRecoveryAt: entry.nextRecoveryAt };
      }
      if (entry.recoveryLeaseUntil != null && entry.recoveryLeaseUntil > nowMs) {
        return { action: "pending", leaseUntil: entry.recoveryLeaseUntil };
      }
      entry.recoveryCount += 1;
      entry.recoveryClaimToken = claimToken;
      entry.recoveryLeaseUntil = nowMs + RECOVERY_LEASE_MS;
      entry.lastRecoveryAt = nowMs;
      entry.nextRecoveryAt = null;
      entry.updatedAt = nowMs;
      return { action: "recover", operation: { ...entry } };
    },
    completeOperation({ idempotencyKey, response, nowMs, recoveryClaimToken = null }) {
      const entry = operations.get(idempotencyKey);
      if (!entry) throw new Error("Gateway operation was not journaled.");
      if (entry.state === "completed") {
        if (JSON.stringify(entry.response) === JSON.stringify(response)) return;
        throw new Error("Gateway operation has conflicting terminal evidence.");
      }
      if (entry.state === "rejected") {
        throw new Error("Gateway operation is already terminal.");
      }
      if (
        (recoveryClaimToken != null &&
          entry.recoveryClaimToken !== recoveryClaimToken) ||
        (recoveryClaimToken == null && entry.recoveryClaimToken != null)
      ) {
        throw new Error("Gateway recovery lease was lost.");
      }
      entry.state = "completed";
      entry.response = response;
      entry.error = null;
      entry.updatedAt = nowMs;
      entry.leaseUntil = null;
      entry.recoveryClaimToken = null;
      entry.recoveryLeaseUntil = null;
      entry.nextRecoveryAt = null;
      entry.lastErrorClass = null;
      entry.lastProviderHttpStatus = null;
    },
    failOperation({
      idempotencyKey,
      error,
      rejected,
      nowMs,
      recoveryClaimToken = null,
      nextRecoveryAtMs = null,
      lastErrorClass = null,
      lastProviderHttpStatus = null,
    }) {
      const entry = operations.get(idempotencyKey);
      if (!entry) throw new Error("Gateway operation was not journaled.");
      if (["completed", "rejected"].includes(entry.state)) return;
      if (
        (recoveryClaimToken != null &&
          entry.recoveryClaimToken !== recoveryClaimToken) ||
        (recoveryClaimToken == null && entry.recoveryClaimToken != null)
      ) {
        throw new Error("Gateway recovery lease was lost.");
      }
      entry.state = rejected ? "rejected" : "unknown";
      entry.error = error;
      entry.updatedAt = nowMs;
      entry.leaseUntil = null;
      entry.recoveryClaimToken = null;
      entry.recoveryLeaseUntil = null;
      entry.nextRecoveryAt = nextRecoveryAtMs;
      entry.lastErrorClass = lastErrorClass;
      entry.lastProviderHttpStatus = lastProviderHttpStatus;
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
  const recoveryColumns = [
    ["recovery_count", "INTEGER NOT NULL DEFAULT 0"],
    ["recovery_claim_token", "TEXT"],
    ["recovery_lease_until_ms", "INTEGER"],
    ["last_recovery_at_ms", "INTEGER"],
    ["next_recovery_at_ms", "INTEGER"],
    ["last_error_class", "TEXT"],
    ["last_provider_http_status", "INTEGER"],
  ];
  const existingColumnNames = new Set(operationColumns.map((column) => column.name));
  for (const [name, definition] of recoveryColumns) {
    if (!existingColumnNames.has(name)) {
      database.exec(`ALTER TABLE payout_operations ADD COLUMN ${name} ${definition}`);
    }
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
    completeOperation: database.prepare(`
      UPDATE payout_operations
      SET state = 'completed', response_json = ?, error_json = NULL, lease_until_ms = NULL, updated_at_ms = ?
      WHERE idempotency_key = ?
        AND state IN ('received', 'unknown')
        AND recovery_claim_token IS NULL
    `),
    completeRecovery: database.prepare(`
      UPDATE payout_operations
      SET state = 'completed', response_json = ?, error_json = NULL,
          lease_until_ms = NULL, recovery_claim_token = NULL,
          recovery_lease_until_ms = NULL, next_recovery_at_ms = NULL,
          last_error_class = NULL, last_provider_http_status = NULL,
          updated_at_ms = ?
      WHERE idempotency_key = ?
        AND state IN ('received', 'unknown')
        AND recovery_claim_token = ?
    `),
    failInitialOperation: database.prepare(`
      UPDATE payout_operations
      SET state = ?, error_json = ?, lease_until_ms = NULL,
          recovery_claim_token = NULL, recovery_lease_until_ms = NULL,
          next_recovery_at_ms = ?, last_error_class = ?,
          last_provider_http_status = ?, updated_at_ms = ?
      WHERE idempotency_key = ?
        AND state IN ('received', 'unknown')
        AND recovery_claim_token IS NULL
    `),
    failRecovery: database.prepare(`
      UPDATE payout_operations
      SET state = ?, error_json = ?, lease_until_ms = NULL,
          recovery_claim_token = NULL, recovery_lease_until_ms = NULL,
          next_recovery_at_ms = ?, last_error_class = ?,
          last_provider_http_status = ?, updated_at_ms = ?
      WHERE idempotency_key = ?
        AND state IN ('received', 'unknown')
        AND recovery_claim_token = ?
    `),
    claimRecovery: database.prepare(`
      UPDATE payout_operations
      SET recovery_count = recovery_count + 1,
          recovery_claim_token = ?, recovery_lease_until_ms = ?,
          last_recovery_at_ms = ?, next_recovery_at_ms = NULL,
          updated_at_ms = ?
      WHERE idempotency_key = ?
        AND state IN ('received', 'unknown')
        AND (recovery_lease_until_ms IS NULL OR recovery_lease_until_ms <= ?)
        AND (next_recovery_at_ms IS NULL OR next_recovery_at_ms <= ?)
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
      recoveryCount: Number(row.recovery_count ?? 0),
      recoveryClaimToken: row.recovery_claim_token ?? null,
      recoveryLeaseUntil:
        row.recovery_lease_until_ms == null
          ? null
          : Number(row.recovery_lease_until_ms),
      lastRecoveryAt:
        row.last_recovery_at_ms == null ? null : Number(row.last_recovery_at_ms),
      nextRecoveryAt:
        row.next_recovery_at_ms == null ? null : Number(row.next_recovery_at_ms),
      lastErrorClass: row.last_error_class ?? null,
      lastProviderHttpStatus:
        row.last_provider_http_status == null
          ? null
          : Number(row.last_provider_http_status),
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
          // The original process may have reached Flutterwave before it exited.
          return { action: "unresolved" };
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
    claimOperationRecovery({
      idempotencyKey,
      payloadDigest,
      metadata,
      claimToken,
      nowMs,
    }) {
      return inImmediateTransaction(() => {
        const existing = rowToOperation(statements.getOperation.get(idempotencyKey));
        if (!existing) return { action: "missing" };
        if (
          existing.payloadDigest !== payloadDigest ||
          existing.withdrawalId !== metadata.withdrawalId ||
          existing.attemptId !== metadata.attemptId ||
          existing.providerReference !== metadata.providerReference
        ) {
          return { action: "conflict" };
        }
        if (existing.state === "completed") {
          return { action: "completed", response: existing.response };
        }
        if (existing.state === "rejected") {
          return { action: "rejected", error: existing.error };
        }
        if (existing.nextRecoveryAt != null && existing.nextRecoveryAt > nowMs) {
          return { action: "not_due", nextRecoveryAt: existing.nextRecoveryAt };
        }
        if (
          existing.recoveryLeaseUntil != null &&
          existing.recoveryLeaseUntil > nowMs
        ) {
          return { action: "pending", leaseUntil: existing.recoveryLeaseUntil };
        }
        const claimed = statements.claimRecovery.run(
          claimToken,
          nowMs + RECOVERY_LEASE_MS,
          nowMs,
          nowMs,
          idempotencyKey,
          nowMs,
          nowMs
        );
        if (Number(claimed.changes) !== 1) return { action: "pending" };
        return {
          action: "recover",
          operation: rowToOperation(statements.getOperation.get(idempotencyKey)),
        };
      });
    },
    completeOperation({
      idempotencyKey,
      response,
      nowMs,
      recoveryClaimToken = null,
    }) {
      const result = recoveryClaimToken == null
        ? statements.completeOperation.run(JSON.stringify(response), nowMs, idempotencyKey)
        : statements.completeRecovery.run(
            JSON.stringify(response),
            nowMs,
            idempotencyKey,
            recoveryClaimToken
          );
      if (Number(result.changes) !== 1) {
        const existing = rowToOperation(statements.getOperation.get(idempotencyKey));
        if (
          existing?.state === "completed" &&
          JSON.stringify(existing.response) === JSON.stringify(response)
        ) {
          return;
        }
        throw new Error("Gateway operation was not journaled.");
      }
    },
    failOperation({
      idempotencyKey,
      error,
      rejected,
      nowMs,
      recoveryClaimToken = null,
      nextRecoveryAtMs = null,
      lastErrorClass = null,
      lastProviderHttpStatus = null,
    }) {
      const state = rejected ? "rejected" : "unknown";
      const values = [
        state,
        JSON.stringify(error),
        nextRecoveryAtMs,
        lastErrorClass,
        lastProviderHttpStatus,
        nowMs,
        idempotencyKey,
      ];
      const result = recoveryClaimToken == null
        ? statements.failInitialOperation.run(...values)
        : statements.failRecovery.run(...values, recoveryClaimToken);
      if (Number(result.changes) !== 1) {
        const existing = rowToOperation(statements.getOperation.get(idempotencyKey));
        if (["completed", "rejected"].includes(existing?.state)) return;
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
