const VALID_APP_ROLES = new Set(["student", "rider"]);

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
  return {
    uid: asNonEmptyString(token.uid),
    firebaseRole: asNonEmptyString(token.role) ?? null,
    appRole: normalizeAppRole(token.app_role),
    isAdmin: token.is_admin === true,
    emailVerified: token.email_verified === true,
    authTime: Number.isFinite(token.auth_time) ? token.auth_time : null,
    issuedAtTime: Number.isFinite(token.iat) ? token.iat : null,
    signInProvider: asNonEmptyString(token.firebase?.sign_in_provider) ?? null,
  };
}

function reject(res, statusCode, error) {
  return res.status(statusCode).json({ error });
}

function requireAuthenticated(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  return next();
}

function requireStudent(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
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
  if (req.auth.appRole !== "rider") {
    return reject(res, 403, "Rider role required.");
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.auth?.uid) {
    return reject(res, 401, "Authentication required.");
  }
  if (req.auth.isAdmin !== true) {
    return reject(res, 403, "Admin role required.");
  }
  return next();
}

module.exports = {
  normalizeAuthContext,
  requireAuthenticated,
  requireStudent,
  requireRider,
  requireAdmin,
};
