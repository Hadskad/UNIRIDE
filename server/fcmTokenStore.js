const crypto = require("node:crypto");

const DEFAULT_MAX_DEVICES_PER_USER = 10;
const MAX_TOKEN_DOCUMENTS_READ = 100;
const MAX_FCM_TOKEN_LENGTH = 8_192;
const MAX_FCM_METADATA_LENGTH = 32;

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

function optionalString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function boundedRegistrationString(value, field, maxLength, { optional = false } = {}) {
  const normalized = optional ? optionalString(value) : requireNonEmptyString(value, field);
  if (normalized == null) return null;
  if (normalized.length > maxLength) {
    const error = new Error(`${field} exceeds the allowed length.`);
    error.code = "INVALID_FCM_TOKEN_INPUT";
    throw error;
  }
  return normalized;
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function timestampMillis(value) {
  if (value == null) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeDeviceLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
    return DEFAULT_MAX_DEVICES_PER_USER;
  }
  return parsed;
}

function createFcmTokenStore({ firestore, maxDevicesPerUser } = {}) {
  if (!firestore) throw new Error("firestore is required.");
  const deviceLimit = normalizeDeviceLimit(maxDevicesPerUser);
  const deletionRequests = firestore.collection("account_deletion_requests");

  function tokensCollection(uid) {
    return firestore
      .collection("users")
      .doc(requireNonEmptyString(uid, "uid"))
      .collection("notification_tokens");
  }

  async function upsertToken({
    uid,
    token,
    previousToken = null,
    platform = null,
    audience = null,
    updatedAt = Date.now(),
  } = {}) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const normalizedToken = boundedRegistrationString(
      token,
      "token",
      MAX_FCM_TOKEN_LENGTH
    );
    const normalizedPreviousToken = boundedRegistrationString(
      previousToken,
      "previousToken",
      MAX_FCM_TOKEN_LENGTH,
      { optional: true }
    );
    const normalizedPlatform = boundedRegistrationString(
      platform,
      "platform",
      MAX_FCM_METADATA_LENGTH,
      { optional: true }
    );
    const normalizedAudience = boundedRegistrationString(
      audience,
      "audience",
      MAX_FCM_METADATA_LENGTH,
      { optional: true }
    );
    const nowMs = Number(updatedAt);
    if (!Number.isFinite(nowMs) || nowMs <= 0) {
      throw new Error("updatedAt must be a valid timestamp.");
    }

    const collection = tokensCollection(normalizedUid);
    const currentHash = tokenHash(normalizedToken);
    const currentRef = collection.doc(currentHash);
    const previousHash = normalizedPreviousToken == null
      ? null
      : tokenHash(normalizedPreviousToken);
    const previousRef =
      previousHash == null || previousHash === currentHash
        ? null
        : collection.doc(previousHash);
    const deletionRequestRef = deletionRequests.doc(normalizedUid);

    return firestore.runTransaction(async (transaction) => {
      // The collection is intentionally bounded. Reading the bounded set in the
      // transaction makes concurrent registrations respect the same device cap.
      const [deletionRequestSnapshot, snapshots] = await Promise.all([
        transaction.get(deletionRequestRef),
        transaction.get(
          collection.orderBy("updatedAt", "asc").limit(MAX_TOKEN_DOCUMENTS_READ)
        ),
      ]);
      if (deletionRequestSnapshot.exists) {
        const error = new Error("Account deletion is in progress.");
        error.code = "ACCOUNT_DELETION_PENDING";
        throw error;
      }
      const currentSnapshot = snapshots.docs.find((doc) => doc.id === currentHash);
      const now = new Date(nowMs);
      const records = snapshots.docs
        .filter((doc) => doc.id !== previousHash && doc.id !== currentHash)
        .map((doc) => ({
          id: doc.id,
          ref: doc.ref,
          updatedAtMs: timestampMillis(doc.data()?.updatedAt),
        }));

      records.push({ id: currentHash, ref: currentRef, updatedAtMs: nowMs });
      records.sort((left, right) => {
        const byTime = left.updatedAtMs - right.updatedAtMs;
        return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
      });

      const excess = Math.max(0, records.length - deviceLimit);
      for (const record of records.slice(0, excess)) {
        transaction.delete(record.ref);
      }
      if (previousRef != null) transaction.delete(previousRef);

      transaction.set(
        currentRef,
        {
          token: normalizedToken,
          tokenHash: currentHash,
          platform: normalizedPlatform,
          audience: normalizedAudience,
          createdAt: currentSnapshot?.data()?.createdAt ?? now,
          updatedAt: now,
        },
        { merge: false }
      );

      return {
        tokenHash: currentHash,
        replacedPreviousToken: previousRef != null,
        prunedCount: excess,
      };
    });
  }

  async function deleteTokenForUid({ uid, token } = {}) {
    const normalizedToken = boundedRegistrationString(
      token,
      "token",
      MAX_FCM_TOKEN_LENGTH
    );
    await tokensCollection(uid).doc(tokenHash(normalizedToken)).delete();
  }

  async function deleteAllForUid(uid, { batchSize = 100 } = {}) {
    const collection = tokensCollection(uid);
    const safeBatchSize = Math.max(1, Math.min(500, Number(batchSize) || 100));
    let deletedCount = 0;

    while (true) {
      const snapshot = await collection.limit(safeBatchSize).get();
      if (snapshot.empty) break;
      const batch = firestore.batch();
      for (const doc of snapshot.docs) batch.delete(doc.ref);
      await batch.commit();
      deletedCount += snapshot.size;
      if (snapshot.size < safeBatchSize) break;
    }
    return { deletedCount };
  }

  async function listTokensForUid(uid) {
    const snapshot = await tokensCollection(uid)
      .orderBy("updatedAt", "desc")
      .limit(deviceLimit)
      .get();
    return snapshot.docs
      .map((document) => ({
        tokenHash: document.id,
        token: optionalString(document.data()?.token),
      }))
      .filter((entry) => entry.token != null);
  }

  async function deleteTokenHashesForUid({ uid, tokenHashes = [] } = {}) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const hashes = [...new Set(tokenHashes.map(optionalString).filter(Boolean))];
    if (hashes.length === 0) return { deletedCount: 0 };
    const batch = firestore.batch();
    for (const hash of hashes.slice(0, deviceLimit)) {
      batch.delete(tokensCollection(normalizedUid).doc(hash));
    }
    await batch.commit();
    return { deletedCount: Math.min(hashes.length, deviceLimit) };
  }

  return {
    deviceLimit,
    upsertToken,
    deleteTokenForUid,
    deleteAllForUid,
    listTokensForUid,
    deleteTokenHashesForUid,
  };
}

module.exports = {
  DEFAULT_MAX_DEVICES_PER_USER,
  MAX_FCM_TOKEN_LENGTH,
  createFcmTokenStore,
  normalizeDeviceLimit,
  tokenHash,
};
