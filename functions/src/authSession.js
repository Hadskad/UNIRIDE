const { HttpsError } = require("firebase-functions/v2/https");

const INTERNAL_PHONE_ALIAS_PATTERN =
  /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const DRIVER_PHONE_ALIAS_PATTERN =
  /^driver-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const USER_PHONE_ALIAS_PATTERN =
  /^student-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const PHONE_SIGNUP_PROVIDERS = new Set(["password", "phone"]);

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

function requirePhoneSignupSession(request, { aliasPattern, accountLabel }) {
  const uid = asNonEmptyString(request.auth?.uid);
  if (uid == null) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }
  const token = request.auth?.token ?? {};
  const email = asNonEmptyString(token.email);
  const provider = asNonEmptyString(token.firebase?.sign_in_provider);
  if (
    email == null ||
    !aliasPattern.test(email) ||
    !PHONE_SIGNUP_PROVIDERS.has(provider)
  ) {
    throw new HttpsError(
      "permission-denied",
      `Unable to continue ${accountLabel} account setup.`,
      { reason: `${accountLabel.toUpperCase()}_SIGNUP_SESSION_REQUIRED` },
    );
  }
  return uid;
}

function requireDriverPhoneSignupSession(request) {
  return requirePhoneSignupSession(request, {
    aliasPattern: DRIVER_PHONE_ALIAS_PATTERN,
    accountLabel: "Driver",
  });
}

function requireUserPhoneSignupSession(request) {
  return requirePhoneSignupSession(request, {
    aliasPattern: USER_PHONE_ALIAS_PATTERN,
    accountLabel: "User",
  });
}

module.exports = {
  DRIVER_PHONE_ALIAS_PATTERN,
  INTERNAL_PHONE_ALIAS_PATTERN,
  USER_PHONE_ALIAS_PATTERN,
  requireDriverPhoneSignupSession,
  requireUserPhoneSignupSession,
  requireUsableAppSession,
};
