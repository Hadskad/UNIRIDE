const { HttpsError } = require("firebase-functions/v2/https");

const { normalizeAppRole } = require("./claimModel");

function buildUserProfileUpdate({ existing, profile, serverTimestamp }) {
  const currentProfile = existing && typeof existing === "object" ? existing : {};
  const existingRoleRaw = currentProfile.role;
  const existingRole = normalizeAppRole(existingRoleRaw);

  if (existingRoleRaw != null && existingRole == null) {
    throw new HttpsError(
      "failed-precondition",
      "Existing user profile role is invalid.",
    );
  }

  if (existingRole != null && existingRole !== profile.appRole) {
    throw new HttpsError("failed-precondition", "User role cannot be changed.");
  }

  const update = {
    name: profile.name,
    phone: profile.phone,
    role: existingRole ?? profile.appRole,
    plateNumber: profile.plateNumber,
    deleted: false,
    updatedAt: serverTimestamp,
  };

  if (currentProfile.createdAt == null) {
    update.createdAt = serverTimestamp;
  }

  return update;
}

module.exports = {
  buildUserProfileUpdate,
};
