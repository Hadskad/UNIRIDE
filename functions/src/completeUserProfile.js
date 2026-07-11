const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const { normalizeCompleteUserProfileInput } = require("./profileInput");
const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  CLAIMS_SYNC_STATES,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");

if (getApps().length === 0) {
  initializeApp();
}

async function persistUserProfile({ uid, profile }) {
  const firestore = getFirestore();
  const userRef = firestore.collection("users").doc(uid);

  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const serverTimestamp = FieldValue.serverTimestamp();
    const update = buildUserProfileUpdate({
      existing: snapshot.data() ?? {},
      profile,
      serverTimestamp,
    });

    transaction.set(userRef, update, { merge: true });
  });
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
  let result;

  try {
    await persistUserProfile({
      uid: authContext.uid,
      profile,
    });
    result = await syncClaimsForExistingProfile({
      uid: authContext.uid,
      auth,
    });
  } catch (error) {
    if (error instanceof HttpsError) {
      logger.warn("complete_user_profile_rejected", {
        uid: authContext.uid,
        code: error.code,
        message: error.message,
      });
      throw error;
    }

    try {
      await persistClaimsSyncState({
        uid: authContext.uid,
        state: CLAIMS_SYNC_STATES.failed,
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
    appRole: result.appRole,
    claimsUpdated: result.claimsUpdated,
  };
}

const completeUserProfile = onCall(handleCompleteUserProfile);

module.exports = {
  completeUserProfile,
  handleCompleteUserProfile,
};
