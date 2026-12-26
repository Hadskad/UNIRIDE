const INLINE_JSON_ENV_KEYS = [
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "GOOGLE_APPLICATION_CREDENTIALS_JSON",
];

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function detectInlineJsonFromGoogleApplicationCredentials(env) {
  const raw = asNonEmptyString(env?.GOOGLE_APPLICATION_CREDENTIALS);
  if (!raw) return null;
  return raw.startsWith("{") ? raw : null;
}

function readInlineServiceAccountJson(env = process.env) {
  for (const key of INLINE_JSON_ENV_KEYS) {
    const raw = asNonEmptyString(env?.[key]);
    if (raw) return { raw, source: key };
  }

  const inlineFromGoogleApplicationCredentials =
    detectInlineJsonFromGoogleApplicationCredentials(env);
  if (inlineFromGoogleApplicationCredentials) {
    return {
      raw: inlineFromGoogleApplicationCredentials,
      source: "GOOGLE_APPLICATION_CREDENTIALS",
    };
  }

  return null;
}

function parseInlineServiceAccountJson(raw, source) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("service account JSON must be an object");
    }
    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid Firebase service account JSON in ${source}: ${message}`);
  }
}

function resolveFirebaseAdminCredential({
  env = process.env,
  applicationDefault,
  cert,
} = {}) {
  if (typeof applicationDefault !== "function") {
    throw new Error("resolveFirebaseAdminCredential requires applicationDefault().");
  }
  if (typeof cert !== "function") {
    throw new Error("resolveFirebaseAdminCredential requires cert().");
  }

  const inlineJson = readInlineServiceAccountJson(env);
  if (!inlineJson) {
    return applicationDefault();
  }

  return cert(parseInlineServiceAccountJson(inlineJson.raw, inlineJson.source));
}

module.exports = {
  parseInlineServiceAccountJson,
  readInlineServiceAccountJson,
  resolveFirebaseAdminCredential,
};
