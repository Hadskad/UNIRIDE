const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");

const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  STUDENT_WALLET_ROLE,
  WALLET_COLLECTION,
  assertValidExistingStudentWallet,
  buildStudentWalletDocument,
} = require("./studentWalletProvisioning");
const { syncClaimsForExistingProfile } = require("./userProfileClaims");
const {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
} = require("./accountPhoneReservations");

async function persistUserProfile({ uid, profile, emailSignup = false, reservationSecretValue = null, firestore = getFirestore() }) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const reservationRef = emailSignup
    ? firestore.collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION).doc(
        accountPhoneReservationId(profile.phone, reservationSecretValue))
    : null;

  await firestore.runTransaction(async (transaction) => {
    const [snapshot, walletSnapshot, reservationSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
      reservationRef ? transaction.get(reservationRef) : Promise.resolve(null),
    ]);
    if (emailSignup && snapshot.exists && snapshot.data()?.signupMethod !== "email_password") {
      throw new Error("A different signup method already owns this profile.");
    }
    if (emailSignup && snapshot.exists && snapshot.data()?.phone !== profile.phone) {
      throw new Error("The reserved contact phone cannot change during setup.");
    }
    if (reservationSnapshot) assertAccountPhoneReservationAvailable(reservationSnapshot, uid);
    if (snapshot.data()?.deleted === true) throw new Error("This account was deleted.");
    const update = buildUserProfileUpdate({
      existing: snapshot.data() ?? {},
      profile,
      serverTimestamp: FieldValue.serverTimestamp(),
    });

    if (update.role !== STUDENT_WALLET_ROLE) {
      throw new TypeError("Student profile completion requires the student role.");
    }
    if (walletSnapshot.exists) {
      assertValidExistingStudentWallet({ uid, data: walletSnapshot.data() });
    } else {
      transaction.create(firestore.collection("wallet_provisioning").doc(uid), {
        userId: uid, createdAt: FieldValue.serverTimestamp(),
      });
      transaction.create(
        walletRef,
        buildStudentWalletDocument({
          uid,
          timestamp: FieldValue.serverTimestamp(),
        }),
      );
    }
    transaction.set(userRef, emailSignup
      ? { ...update, signupMethod: "email_password", contactPhoneVerified: false }
      : update, { merge: true });
    if (reservationRef) {
      const now = FieldValue.serverTimestamp();
      transaction.set(reservationRef, {
        schemaVersion: 1,
        ownerUid: uid,
        role: "student",
        active: true,
        createdAt: reservationSnapshot.data()?.createdAt ?? now,
        updatedAt: now,
      }, { merge: false });
    }
  });
}

async function completeProfileAndClaimsForUid({
  uid,
  profile,
  emailSignup = false,
  reservationSecretValue = null,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  await persistUserProfile({ uid, profile, emailSignup, reservationSecretValue, firestore });
  return syncClaimsForExistingProfile({ uid, auth, firestore });
}

module.exports = {
  completeProfileAndClaimsForUid,
  persistUserProfile,
};
