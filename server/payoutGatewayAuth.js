const crypto = require("crypto");

const PAYOUT_GATEWAY_PROTOCOL_VERSION = "1";
const PAYOUT_GATEWAY_HEADERS = Object.freeze({
  protocol: "x-digicamp-protocol",
  keyId: "x-digicamp-key-id",
  timestamp: "x-digicamp-timestamp",
  nonce: "x-digicamp-nonce",
  contentSha256: "x-digicamp-content-sha256",
  signature: "x-digicamp-signature",
});

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeHmacSecret(value) {
  const encoded = asNonEmptyString(value);
  if (encoded == null || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("Payout gateway HMAC secrets must be base64 encoded.");
  }
  const secret = Buffer.from(encoded, "base64");
  if (secret.length < 32 || secret.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error("Payout gateway HMAC secrets must contain at least 32 bytes.");
  }
  return secret;
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function canonicalGatewayRequest({ keyId, timestamp, nonce, method, path, contentSha256 }) {
  return [
    PAYOUT_GATEWAY_PROTOCOL_VERSION,
    keyId,
    timestamp,
    nonce,
    method.toUpperCase(),
    path,
    contentSha256,
  ].join("\n");
}

function signGatewayRequest({ keyId, secret, timestamp, nonce, method, path, rawBody }) {
  const normalizedKeyId = asNonEmptyString(keyId);
  const normalizedTimestamp = asNonEmptyString(timestamp?.toString());
  const normalizedNonce = asNonEmptyString(nonce);
  if (normalizedKeyId == null || !/^[A-Za-z0-9]{1,32}$/.test(normalizedKeyId)) {
    throw new Error("Invalid payout gateway HMAC key ID.");
  }
  if (normalizedTimestamp == null || !/^\d{10,16}$/.test(normalizedTimestamp)) {
    throw new Error("Invalid payout gateway timestamp.");
  }
  if (normalizedNonce == null || !/^[A-Fa-f0-9]{32}$/.test(normalizedNonce)) {
    throw new Error("Invalid payout gateway nonce.");
  }
  const secretBytes = Buffer.isBuffer(secret) ? secret : decodeHmacSecret(secret);
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody ?? "", "utf8");
  const contentSha256 = sha256Hex(body);
  const canonical = canonicalGatewayRequest({
    keyId: normalizedKeyId,
    timestamp: normalizedTimestamp,
    nonce: normalizedNonce.toLowerCase(),
    method,
    path,
    contentSha256,
  });
  const signature = crypto.createHmac("sha256", secretBytes).update(canonical).digest("base64");
  return {
    [PAYOUT_GATEWAY_HEADERS.protocol]: PAYOUT_GATEWAY_PROTOCOL_VERSION,
    [PAYOUT_GATEWAY_HEADERS.keyId]: normalizedKeyId,
    [PAYOUT_GATEWAY_HEADERS.timestamp]: normalizedTimestamp,
    [PAYOUT_GATEWAY_HEADERS.nonce]: normalizedNonce.toLowerCase(),
    [PAYOUT_GATEWAY_HEADERS.contentSha256]: contentSha256,
    [PAYOUT_GATEWAY_HEADERS.signature]: signature,
  };
}

function timingSafeTextEqual(left, right) {
  const leftBuffer = Buffer.from(left ?? "", "utf8");
  const rightBuffer = Buffer.from(right ?? "", "utf8");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function verifyGatewayRequest({ headers, method, path, rawBody, keys, nowMs = Date.now(), maxSkewMs = 60_000 }) {
  const read = (name) => asNonEmptyString(headers?.[name] ?? headers?.[name.toLowerCase()]);
  const protocol = read(PAYOUT_GATEWAY_HEADERS.protocol);
  const keyId = read(PAYOUT_GATEWAY_HEADERS.keyId);
  const timestamp = read(PAYOUT_GATEWAY_HEADERS.timestamp);
  const nonce = read(PAYOUT_GATEWAY_HEADERS.nonce);
  const suppliedDigest = read(PAYOUT_GATEWAY_HEADERS.contentSha256);
  const suppliedSignature = read(PAYOUT_GATEWAY_HEADERS.signature);
  if (protocol !== PAYOUT_GATEWAY_PROTOCOL_VERSION) return { ok: false, reason: "protocol" };
  if (keyId == null || timestamp == null || nonce == null || suppliedDigest == null || suppliedSignature == null) {
    return { ok: false, reason: "missing_headers" };
  }
  if (!/^[A-Fa-f0-9]{32}$/.test(nonce) || !/^\d{10,16}$/.test(timestamp)) {
    return { ok: false, reason: "invalid_headers" };
  }
  const timestampMs = Number(timestamp);
  if (!Number.isSafeInteger(timestampMs) || Math.abs(nowMs - timestampMs) > maxSkewMs) {
    return { ok: false, reason: "timestamp" };
  }
  const secret = keys?.get?.(keyId) ?? keys?.[keyId];
  if (!Buffer.isBuffer(secret)) return { ok: false, reason: "unknown_key" };
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody ?? "", "utf8");
  const actualDigest = sha256Hex(body);
  if (!timingSafeTextEqual(actualDigest, suppliedDigest)) return { ok: false, reason: "body_digest" };
  const canonical = canonicalGatewayRequest({
    keyId,
    timestamp,
    nonce: nonce.toLowerCase(),
    method,
    path,
    contentSha256: actualDigest,
  });
  const expectedSignature = crypto.createHmac("sha256", secret).update(canonical).digest("base64");
  if (!timingSafeTextEqual(expectedSignature, suppliedSignature)) {
    return { ok: false, reason: "signature" };
  }
  return { ok: true, keyId, nonce: nonce.toLowerCase(), timestampMs };
}

module.exports = {
  PAYOUT_GATEWAY_HEADERS,
  PAYOUT_GATEWAY_PROTOCOL_VERSION,
  canonicalGatewayRequest,
  decodeHmacSecret,
  sha256Hex,
  signGatewayRequest,
  timingSafeTextEqual,
  verifyGatewayRequest,
};
