const VALID_APP_ROLES = new Set(["student", "rider"]);
const INTERNAL_PHONE_ALIAS_PATTERN =
  /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function normalizeAppRole(value) {
  const normalized = asNonEmptyString(value)?.toLowerCase() ?? null;
  return normalized != null && VALID_APP_ROLES.has(normalized) ? normalized : null;
}

function normalizeAuthContext(decodedToken) {
  const token = decodedToken && typeof decodedToken === "object" ? decodedToken : {};
  const email = asNonEmptyString(token.email);
  return {
    uid: asNonEmptyString(token.uid),
    firebaseRole: asNonEmptyString(token.role) ?? null,
    appRole: normalizeAppRole(token.app_role),
    isAdmin: token.is_admin === true,
    emailVerified: token.email_verified === true,
    authTime: Number.isFinite(token.auth_time) ? token.auth_time : null,
    issuedAtTime: Number.isFinite(token.iat) ? token.iat : null,
    signInProvider: asNonEmptyString(token.firebase?.sign_in_provider) ?? null,
    email,
    isInternalPhoneAlias: email != null && INTERNAL_PHONE_ALIAS_PATTERN.test(email),
  };
}

function hasUsableAppSession(authContext) {
  if (!authContext?.uid) return false;
  return authContext.isInternalPhoneAlias !== true ||
    authContext.signInProvider === "password";
}

function reject(res, statusCode, error) {
  return res.status(statusCode).json({ error });
}

function requireAuthenticated(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  if (!hasUsableAppSession(req.auth)) {
    return reject(res, 403, "Sign in with your phone number and password to continue.");
  }
  return next();
}

function requireStudent(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  if (!hasUsableAppSession(req.auth)) {
    return reject(res, 403, "Sign in with your phone number and password to continue.");
  }
  if (req.auth.appRole !== "student") {
    return reject(res, 403, "Student role required.");
  }
  return next();
}

function requireRider(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  if (!hasUsableAppSession(req.auth)) {
    return reject(res, 403, "Sign in with your phone number and password to continue.");
  }
  if (req.auth.appRole !== "rider") {
    return reject(res, 403, "Rider role required.");
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  if (!hasUsableAppSession(req.auth)) {
    return reject(res, 403, "Sign in with your phone number and password to continue.");
  }
  if (req.auth.isAdmin !== true) {
    return reject(res, 403, "Admin role required.");
  }
  return next();
}

module.exports = {
  normalizeAuthContext,
  hasUsableAppSession,
  requireAuthenticated,
  requireStudent,
  requireRider,
  requireAdmin,
};
