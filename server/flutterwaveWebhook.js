const crypto = require("crypto");

const { asNonEmptyString } = require("./flutterwaveClient");

function constantTimeEquals(left, right) {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getFlutterwaveWebhookSecretHash() {
  return (
    asNonEmptyString(process.env.FLW_WEBHOOK_SECRET_HASH) ??
    asNonEmptyString(process.env.FLW_SECRET_HASH)
  );
}

function verifyFlutterwaveWebhookSignature(req, { secretHash } = {}) {
  const configuredSecretHash = asNonEmptyString(secretHash) ?? getFlutterwaveWebhookSecretHash();
  if (configuredSecretHash == null) {
    throw new Error("Missing Flutterwave webhook secret hash.");
  }

  const rawBody = typeof req.rawBody === "string" ? req.rawBody : "";
  const signatureHeader = asNonEmptyString(req.headers?.["flutterwave-signature"]);
  if (signatureHeader != null) {
    const digest = crypto
      .createHmac("sha256", configuredSecretHash)
      .update(rawBody)
      .digest("base64");
    return constantTimeEquals(digest, signatureHeader);
  }

  const legacyHeader = asNonEmptyString(req.headers?.["verif-hash"]);
  if (legacyHeader != null) {
    return constantTimeEquals(legacyHeader, configuredSecretHash);
  }

  return false;
}

module.exports = {
  getFlutterwaveWebhookSecretHash,
  verifyFlutterwaveWebhookSignature,
};
