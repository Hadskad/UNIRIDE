const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const {
  CLAIMS_SYNC_STATES,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");
const { assertNoDriverRequest } = require("./driverAccountCreationRequests");

if (getApps().length === 0) {
  initializeApp();
}

async function handleSyncUserClaims(request) {
  const authContext = request.auth;
  if (!authContext?.uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }

  const auth = getAuth();
  const firestore = getFirestore();
  let claimsSyncStarted = false;
  try {
    await assertNoDriverRequest({ uid: authContext.uid, firestore });
    claimsSyncStarted = true;
    const result = await syncClaimsForExistingProfile({
      uid: authContext.uid,
      auth,
      firestore,
    });

    return {
      ok: true,
      appRole: result.appRole,
      claimsUpdated: result.claimsUpdated,
    };
  } catch (error) {
    if (claimsSyncStarted) {
      try {
        await persistClaimsSyncState({
          uid: authContext.uid,
          state: CLAIMS_SYNC_STATES.failed,
          errorMessage: error instanceof Error ? error.message : String(error),
          firestore,
        });
      } catch (persistError) {
        logger.error("sync_user_claims_state_failed", {
          uid: authContext.uid,
          message:
            persistError instanceof Error
              ? persistError.message
              : String(persistError),
        });
      }
    }
    logger.error("sync_user_claims_failed", {
      uid: authContext.uid,
      message: error instanceof Error ? error.message : String(error),
    });
    if (error instanceof HttpsError) {
      throw error;
    }
    throw new HttpsError("internal", "Could not sync user claims.");
  }
}

const syncUserClaims = onCall(handleSyncUserClaims);

module.exports = {
  syncUserClaims,
  handleSyncUserClaims,
};
