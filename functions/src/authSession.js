const { HttpsError } = require("firebase-functions/v2/https");

const INTERNAL_PHONE_ALIAS_PATTERN =
  /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function requireUsableAppSession(request) {
  const uid = asNonEmptyString(request.auth?.uid);
  if (uid == null) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }
  const token = request.auth?.token ?? {};
  const email = asNonEmptyString(token.email);
  const provider = asNonEmptyString(token.firebase?.sign_in_provider);
  if (
    email != null &&
    INTERNAL_PHONE_ALIAS_PATTERN.test(email) &&
    provider !== "password"
  ) {
    throw new HttpsError(
      "permission-denied",
      "Sign in with your phone number and password to continue.",
      { reason: "PASSWORD_SESSION_REQUIRED" },
    );
  }
  return uid;
}

module.exports = {
  INTERNAL_PHONE_ALIAS_PATTERN,
  requireUsableAppSession,
};
