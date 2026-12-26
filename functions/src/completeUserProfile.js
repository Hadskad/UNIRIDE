const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { requireUsableAppSession } = require("./authSession");
const {
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  assertContactPhoneNotLinkedToAnotherAccount,
} = require("./accountPhoneReservations");
const { assertVerifiedEmailSignup, openingMillis } = require("./emailSignupAdmission");

const { normalizeCompleteUserProfileInput } = require("./profileInput");
const { completeProfileAndClaimsForUid } = require("./profileCompletion");
const {
  CLAIMS_SYNC_STATES,
  persistClaimsSyncState,
} = require("./userProfileClaims");

if (getApps().length === 0) {
  initializeApp();
}

function configuredCutoverMillis() {
  const raw = process.env.USER_PHONE_AUTH_CUTOVER_AT?.trim();
  if (!raw) {
    if (process.env.USER_PHONE_SIGNUP_ENABLED === "true") {
      throw new Error(
        "USER_PHONE_AUTH_CUTOVER_AT is required when User phone signup is enabled.",
      );
    }
    return null;
  }
  const value = Date.parse(raw);
  if (!Number.isFinite(value)) {
    throw new Error("USER_PHONE_AUTH_CUTOVER_AT must be an ISO-8601 timestamp.");
  }
  return value;
}

async function hasQueryResult(query) {
  const snapshot = await query.limit(1).get();
  return !snapshot.empty;
}

async function safelyDeletePostCutoverOrphan({ uid, auth, firestore }) {
  const directCollections = [
    "users",
    "wallets",
    "wallet_provisioning",
    "wallet_security",
    "account_deletion_requests",
    "driver_account_creation_requests",
    "driver_registration_operations",
    "driver_auth_identities",
    "driver_auth_cancellations",
    "driver_payment_profiles",
    "driver_bank_accounts",
    "student_registration_operations",
    "student_auth_identities",
    "student_auth_cancellations",
    "permanent_funding_accounts",
    "permanent_funding_remainders",
  ];
  const directSnapshots = await Promise.all(
    directCollections.map((collection) => firestore.collection(collection).doc(uid).get()),
  );
  if (directSnapshots.some((snapshot) => snapshot.exists)) return false;
  const queryChecks = [
    ["wallet_ledger", "userId"],
    ["wallet_transactions", "userId"],
    ["wallet_transactions", "fromUserId"],
    ["wallet_transactions", "toUserId"],
    ["wallet_transactions", "activityOwnerId"],
    ["wallet_payment_attempts", "studentId"],
    ["wallet_payment_attempts", "driverId"],
    ["driver_identity_reservations", "ownerUid"],
    ["account_phone_reservations", "ownerUid"],
    ["funding_intents", "userId"],
    ["funding_notification_outbox", "userId"],
    ["funding_review_audit", "userId"],
    ["permanent_funding_deposits", "uid"],
    ["permanent_funding_audit", "uid"],
  ];
  const hasResources = (await Promise.all(queryChecks.map(([collection, field]) =>
    hasQueryResult(firestore.collection(collection).where(field, "==", uid)),
  ))).some(Boolean);
  if (hasResources) return false;
  await auth.deleteUser(uid);
  return true;
}

async function handleCompleteUserProfile(request) {
  const authContext = request.auth;
  requireUsableAppSession(request);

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
  let emailSignup = false;

  try {
    if (profile.appRole === "rider") {
      throw new HttpsError(
        "failed-precondition",
        "Update the app to create a Driver account.",
        { reason: "DRIVER_APP_UPDATE_REQUIRED", minimumVersion: "1.0.7+126" },
      );
    }

    const existingProfile = await firestore.collection("users").doc(authContext.uid).get();
    if (existingProfile.data()?.deleted === true) {
      throw new HttpsError("failed-precondition", "This account was deleted.");
    }
    if (existingProfile.data()?.signupMethod === "email_password" &&
        existingProfile.data()?.phone !== profile.phone) {
      throw new HttpsError("failed-precondition", "Contact phone changes require support.");
    }
    if (!existingProfile.exists) {
      const cutoverMillis = configuredCutoverMillis();
      const emailOpenedAt = openingMillis();
      if (cutoverMillis != null || emailOpenedAt != null) {
        const authUser = await auth.getUser(authContext.uid);
        const creationMillis = Date.parse(authUser.metadata?.creationTime ?? "");
        if (!Number.isFinite(creationMillis)) {
          logger.error("legacy_user_creation_time_unavailable", { uid: authContext.uid });
          throw new HttpsError(
            "failed-precondition",
            "We could not verify when this account was created. Contact support.",
            { reason: "USER_ACCOUNT_REVIEW_REQUIRED" },
          );
        }
        if (emailOpenedAt != null && creationMillis >= emailOpenedAt) {
          assertVerifiedEmailSignup({
            request, authUser, expectedUid: authContext.uid, openedAt: emailOpenedAt,
          });
          emailSignup = true;
        } else if (cutoverMillis != null && creationMillis >= cutoverMillis) {
          const deleted = await safelyDeletePostCutoverOrphan({
            uid: authContext.uid, auth, firestore,
          });
          logger.warn("post_cutover_legacy_user_profile_rejected", {
            uid: authContext.uid, orphanDeleted: deleted,
          });
          throw new HttpsError(
            "failed-precondition",
            "Update DigiCamp and create your account with phone verification.",
            { reason: "USER_PHONE_SIGNUP_REQUIRED", minimumBuildNumber: 127 },
          );
        }
      }
    }

    if (emailSignup) {
      await assertContactPhoneNotLinkedToAnotherAccount(auth, profile.phone, authContext.uid);
    }
    profileCompletionStarted = true;
    result = await completeProfileAndClaimsForUid({
      uid: authContext.uid,
      profile,
      emailSignup,
      reservationSecretValue: emailSignup ? ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value() : null,
      auth,
      firestore,
    });
  } catch (error) {
    if (error instanceof HttpsError) {
      logger.warn("complete_user_profile_rejected", {
        uid: authContext.uid,
        code: error.code,
        message: error.message,
        reason:
          error.provisioningReason ?? error.details?.reason ?? null,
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

const completeUserProfile = onCall({ secrets: [
  defineSecret("WALLET_INTEGRITY_KEYRING"), ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
] }, handleCompleteUserProfile);

module.exports = {
  configuredCutoverMillis,
  completeUserProfile,
  handleCompleteUserProfile,
  safelyDeletePostCutoverOrphan,
};
