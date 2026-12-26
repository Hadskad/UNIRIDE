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

function buildUniRideClaims({ existingClaims, appRole }) {
  const normalizedAppRole = normalizeAppRole(appRole);
  if (normalizedAppRole == null) {
    throw new Error("Invalid app role.");
  }

  const currentClaims =
    existingClaims && typeof existingClaims === "object" ? { ...existingClaims } : {};

  return {
    ...currentClaims,
    role: "authenticated",
    app_role: normalizedAppRole,
  };
}

module.exports = {
  VALID_APP_ROLES,
  asNonEmptyString,
  normalizeAppRole,
  buildUniRideClaims,
};
