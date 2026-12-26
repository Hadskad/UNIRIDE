const crypto = require("node:crypto");

const IDENTITY_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const RELEASE_ENV_PATTERN = /^[a-z0-9_-]{2,32}$/;
const RELEASE_ENVS = new Set(["development", "production", "staging", "test"]);
const IDENTITY_NUMBER_PATTERN = /^[0-9]{11}$/;
const IDENTITY_TYPES = new Set(["bvn", "nin"]);

function requireIdentityNumber(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!IDENTITY_NUMBER_PATTERN.test(normalized)) {
    const error = new Error("A valid 11-digit identity number is required.");
    error.code = "PFA_IDENTITY_INVALID";
    throw error;
  }
  return normalized;
}

function requireIdentityType(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!IDENTITY_TYPES.has(normalized)) {
    const error = new Error("A supported identity type is required.");
    error.code = "PFA_IDENTITY_INVALID";
    throw error;
  }
  return normalized;
}

function requireReleaseEnv(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!RELEASE_ENV_PATTERN.test(normalized) || !RELEASE_ENVS.has(normalized)) {
    const error = new Error("A valid release environment is required.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  return normalized;
}

function decodeKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.trim())) {
    throw new Error("Identity HMAC keys must be base64 strings.");
  }
  const normalized = value.trim();
  const key = Buffer.from(normalized, "base64");
  if (key.length < 32) {
    throw new Error("Identity HMAC keys must decode to at least 32 bytes.");
  }
  if (key.every((byte) => byte === 0)) {
    throw new Error("Identity HMAC keys must be generated from secure random bytes.");
  }
  return key;
}

function parseIdentityKeyring(value) {
  if (typeof value !== "string" || value.trim().length === 0) {
    const error = new Error("Permanent funding identity keyring is missing.");
    error.code = "PFA_IDENTITY_CONFIG_MISSING";
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (_) {
    const error = new Error("Permanent funding identity keyring is invalid JSON.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    const error = new Error("Permanent funding identity keyring must be an object.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  const current = typeof parsed.current === "string" ? parsed.current.trim() : "";
  if (!IDENTITY_KEY_ID_PATTERN.test(current)) {
    const error = new Error("Permanent funding identity current key id is invalid.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  const rawKeys = parsed.keys;
  if (rawKeys == null || typeof rawKeys !== "object" || Array.isArray(rawKeys)) {
    const error = new Error("Permanent funding identity keys are missing.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  if (Object.keys(rawKeys).length === 0 || Object.keys(rawKeys).length > 10) {
    const error = new Error(
      "Permanent funding identity keyring must contain between 1 and 10 keys."
    );
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  const keys = new Map();
  try {
    for (const [keyId, encoded] of Object.entries(rawKeys)) {
      if (!IDENTITY_KEY_ID_PATTERN.test(keyId)) {
        throw new Error("Identity HMAC key ids are invalid.");
      }
      keys.set(keyId, decodeKey(encoded));
    }
  } catch (cause) {
    const error = new Error("Permanent funding identity keyring contains an invalid key.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    error.cause = cause;
    throw error;
  }
  if (!keys.has(current)) {
    const error = new Error("Permanent funding identity current key is unavailable.");
    error.code = "PFA_IDENTITY_CONFIG_INVALID";
    throw error;
  }
  return Object.freeze({ current, keys });
}

function createIdentityClaimCandidates({
  keyring,
  releaseEnv,
  identityType,
  identityNumber,
} = {}) {
  if (!(keyring?.keys instanceof Map) || !keyring.keys.has(keyring.current)) {
    const error = new Error("Permanent funding identity security is unavailable.");
    error.code = "PFA_IDENTITY_SECURITY_UNAVAILABLE";
    throw error;
  }
  const environment = requireReleaseEnv(releaseEnv);
  const type = requireIdentityType(identityType);
  const number = requireIdentityNumber(identityNumber);
  const orderedKeys = [
    [keyring.current, keyring.keys.get(keyring.current)],
    ...[...keyring.keys.entries()].filter(([keyId]) => keyId !== keyring.current),
  ];
  return orderedKeys.map(([keyVersion, key]) => ({
    claimId: crypto
      .createHmac("sha256", key)
      .update(`digicamp:pfa-identity:v1|${environment}|${type}|${number}`, "utf8")
      .digest("hex"),
    keyVersion,
    namespace: environment,
    identityType: type,
    current: keyVersion === keyring.current,
  }));
}

module.exports = {
  createIdentityClaimCandidates,
  parseIdentityKeyring,
  requireIdentityNumber,
  requireIdentityType,
  requireReleaseEnv,
};
