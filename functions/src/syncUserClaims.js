const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { requireUsableAppSession } = require("./authSession");

const {
  CLAIMS_SYNC_STATES,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");
const {
  finalizeDriverRegistrationAfterClaims,
  recordRegistrationFailure,
} = require("./driverRegistration");
const { finalizeUserRegistration } = require("./userPhoneAuth");

if (getApps().length === 0) {
  initializeApp();
}

async function handleSyncUserClaims(request) {
  const authContext = request.auth;
  requireUsableAppSession(request);

  const auth = getAuth();
  const firestore = getFirestore();
  let claimsSyncStarted = false;
  let driverRegistrationFinalizationStarted = false;
  try {
    claimsSyncStarted = true;
    const result = await syncClaimsForExistingProfile({
      uid: authContext.uid,
      auth,
      firestore,
    });
    if (result.appRole === "rider") {
      driverRegistrationFinalizationStarted = true;
      await finalizeDriverRegistrationAfterClaims({
        uid: authContext.uid,
        firestore,
      });
    } else if (result.appRole === "student") {
      await finalizeUserRegistration({
        uid: authContext.uid,
        firestore,
        requireOperation: false,
      });
    }

    return {
      ok: true,
      appRole: result.appRole,
      claimsUpdated: result.claimsUpdated,
    };
  } catch (error) {
    if (driverRegistrationFinalizationStarted) {
      await recordRegistrationFailure({
        uid: authContext.uid,
        stage: "recovery_finalize",
        error,
        firestore,
      });
    }
    if (claimsSyncStarted) {
      try {
        await persistClaimsSyncState({
          uid: authContext.uid,
          state: CLAIMS_SYNC_STATES.failed,
          errorMessage: "Role synchronization failed.",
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
      code: typeof error?.code === "string" ? error.code : "internal",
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
