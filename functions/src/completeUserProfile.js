const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const { normalizeCompleteUserProfileInput } = require("./profileInput");
const {
  assertNoDriverRequest,
  createDriverAccountCreationRequest,
  isCompleteRiderProfile,
} = require("./driverAccountCreationRequests");
const { completeProfileAndClaimsForUid } = require("./profileCompletion");
const {
  CLAIMS_SYNC_STATES,
  persistClaimsSyncState,
} = require("./userProfileClaims");

if (getApps().length === 0) {
  initializeApp();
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
  const firestore = getFirestore();
  let result;
  let profileCompletionStarted = false;

  try {
    if (profile.appRole === "rider") {
      const existingSnapshot = await firestore
        .collection("users")
        .doc(authContext.uid)
        .get();
      const existingRiderIsComplete =
        existingSnapshot.exists &&
        isCompleteRiderProfile(authContext.uid, existingSnapshot.data());

      if (!existingRiderIsComplete) {
        const pending = await createDriverAccountCreationRequest({
          uid: authContext.uid,
          profile,
          auth,
          firestore,
        });
        return {
          ok: true,
          status: "pending",
          appRole: null,
          claimsUpdated: false,
          request: pending.request,
          idempotent: pending.idempotent,
        };
      }
    } else {
      await assertNoDriverRequest({ uid: authContext.uid, firestore });
    }

    profileCompletionStarted = true;
    result = await completeProfileAndClaimsForUid({
      uid: authContext.uid,
      profile,
      auth,
      firestore,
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

    if (profileCompletionStarted) {
      try {
        await persistClaimsSyncState({
          uid: authContext.uid,
          state: CLAIMS_SYNC_STATES.failed,
          errorMessage: error instanceof Error ? error.message : String(error),
          firestore,
        });
      } catch (persistError) {
        logger.error("complete_user_profile_claims_sync_state_failed", {
          uid: authContext.uid,
          message:
            persistError instanceof Error
              ? persistError.message
              : String(persistError),
        });
      }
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
