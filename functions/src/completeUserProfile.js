const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const { buildUniRideClaims } = require("./claimModel");
const { normalizeCompleteUserProfileInput } = require("./profileInput");

if (getApps().length === 0) {
  initializeApp();
}

async function persistUserProfile({ uid, profile }) {
  const firestore = getFirestore();
  const userRef = firestore.collection("users").doc(uid);

  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const existing = snapshot.data() ?? {};
    const update = {
      name: profile.name,
      phone: profile.phone,
      role: profile.appRole,
      plateNumber: profile.plateNumber,
      deleted: false,
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (existing.createdAt == null) {
      update.createdAt = FieldValue.serverTimestamp();
    }

    transaction.set(userRef, update, { merge: true });
  });
}

async function persistClaimsSyncState({ uid, state, errorMessage = null }) {
  const firestore = getFirestore();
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

async function handleCompleteUserProfile(request) {
  const authContext = request.auth;
  if (!authContext?.uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  let profile;
  try {
    profile = normalizeCompleteUserProfileInput(request.data, authContext.token ?? {});
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }

  const auth = getAuth();

  try {
    const userRecord = await auth.getUser(authContext.uid);
    const claims = buildUniRideClaims({
      existingClaims: userRecord.customClaims ?? {},
      appRole: profile.appRole,
    });

    await persistUserProfile({
      uid: authContext.uid,
      profile,
    });
    await persistClaimsSyncState({
      uid: authContext.uid,
      state: "profile_saved_claims_pending",
    });
    await auth.setCustomUserClaims(authContext.uid, claims);
    await persistClaimsSyncState({
      uid: authContext.uid,
      state: "synced",
    });
  } catch (error) {
    try {
      await persistClaimsSyncState({
        uid: authContext.uid,
        state: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    } catch (persistError) {
      logger.error("complete_user_profile_claims_sync_state_failed", {
        uid: authContext.uid,
        message: persistError instanceof Error ? persistError.message : String(persistError),
      });
    }
    logger.error("complete_user_profile_failed", {
      uid: authContext.uid,
      message: error instanceof Error ? error.message : String(error),
    });
    throw new HttpsError("internal", "Could not complete the user profile.");
  }

  return {
    ok: true,
    appRole: profile.appRole,
    claimsUpdated: true,
  };
}

const completeUserProfile = onCall(handleCompleteUserProfile);

module.exports = {
  completeUserProfile,
  handleCompleteUserProfile,
};
