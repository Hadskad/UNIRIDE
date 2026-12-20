const { HttpsError } = require("firebase-functions/v2/https");
const { onCall } = require("firebase-functions/v2/https");

const INTERNAL_ALIAS = /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;

function openingMillis() {
  const raw = process.env.EMAIL_SIGNUP_OPENED_AT?.trim();
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(raw)) {
    throw new Error("EMAIL_SIGNUP_OPENED_AT must be a UTC ISO-8601 timestamp.");
  }
  const value = Date.parse(raw);
  if (!Number.isFinite(value)) throw new Error("EMAIL_SIGNUP_OPENED_AT is invalid.");
  return value;
}

function assertVerifiedEmailSignup({ request, authUser, expectedUid, openedAt = openingMillis() }) {
  if (openedAt == null) {
    throw new HttpsError("unavailable", "Email registration is temporarily unavailable.");
  }
  const token = request.auth?.token ?? {};
  const email = authUser?.email?.trim().toLowerCase();
  const tokenEmail = typeof token.email === "string" ? token.email.trim().toLowerCase() : null;
  if (!expectedUid || authUser?.uid !== expectedUid || authUser.disabled || !email ||
      email !== tokenEmail || INTERNAL_ALIAS.test(email) ||
    !authUser.providerData?.some((provider) => provider.providerId === "password") ||
    authUser.phoneNumber != null ||
    authUser.providerData?.some((provider) => provider.providerId === "phone") ||
      token.firebase?.sign_in_provider !== "password" ||
      !authUser.emailVerified || token.email_verified !== true) {
    throw new HttpsError("permission-denied", "Verify your email and sign in again to finish setup.");
  }
  const createdAt = Date.parse(authUser.metadata?.creationTime ?? "");
  if (!Number.isFinite(createdAt)) {
    throw new HttpsError("failed-precondition", "Account creation time is unavailable. Contact support.");
  }
  if (createdAt < openedAt) {
    throw new HttpsError("failed-precondition", "This account needs support to finish setup.");
  }
  return { email, createdAt };
}

const emailSignupStatus = onCall(() => {
  const openedAt = openingMillis();
  return { enabled: openedAt != null && Date.now() >= openedAt };
});

module.exports = { INTERNAL_ALIAS, assertVerifiedEmailSignup, emailSignupStatus, openingMillis };
