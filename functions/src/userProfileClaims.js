const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const { buildUniRideClaims, normalizeAppRole } = require("./claimModel");

const CLAIMS_SYNC_STATES = {
  pending: "profile_saved_claims_pending",
  synced: "synced",
  failed: "failed",
};

function normalizeUserProfileForClaims(uid, data) {
  const profile = data && typeof data === "object" ? data : {};
  if (profile.deleted === true) {
    throw new HttpsError("failed-precondition", "User profile is deleted.");
  }

  const appRole = normalizeAppRole(profile.role);
  if (appRole == null) {
    throw new HttpsError("failed-precondition", "User profile role is invalid.");
  }

  const name = typeof profile.name === "string" ? profile.name.trim() : "";
  const phone = typeof profile.phone === "string" ? profile.phone.trim() : "";
  if (name.length === 0 || phone.length === 0) {
    throw new HttpsError("failed-precondition", "User profile is incomplete.");
  }

  const plateNumber =
    typeof profile.plateNumber === "string" ? profile.plateNumber.trim() : "";
  if (appRole === "rider" && plateNumber.length === 0) {
    throw new HttpsError("failed-precondition", "Rider profile is incomplete.");
  }

  return { appRole };
}

async function persistClaimsSyncState({
  uid,
  state,
  errorMessage = null,
  firestore = getFirestore(),
}) {
  const userRef = firestore.collection("users").doc(uid);
  await userRef.set(
    {
      claimsSync: {
        state,
        errorMessage,
        updatedAt: FieldValue.serverTimestamp(),
      },
    },
    { merge: true },
  );
}

async function syncClaimsForExistingProfile({
  uid,
  auth,
  firestore = getFirestore(),
}) {
  const userRef = firestore.collection("users").doc(uid);
  const snapshot = await userRef.get();

  if (!snapshot.exists) {
    throw new HttpsError("failed-precondition", "User profile is missing.");
  }

  const { appRole } = normalizeUserProfileForClaims(uid, snapshot.data());
  await persistClaimsSyncState({
    uid,
    state: CLAIMS_SYNC_STATES.pending,
    firestore,
  });

  const userRecord = await auth.getUser(uid);
  const claims = buildUniRideClaims({
    existingClaims: userRecord.customClaims ?? {},
    appRole,
  });

  await auth.setCustomUserClaims(uid, claims);
  await persistClaimsSyncState({
    uid,
    state: CLAIMS_SYNC_STATES.synced,
    firestore,
  });

  return { appRole, claimsUpdated: true };
}

module.exports = {
  CLAIMS_SYNC_STATES,
  normalizeUserProfileForClaims,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
};
