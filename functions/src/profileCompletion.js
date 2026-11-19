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

async function persistUserProfile({ uid, profile, firestore = getFirestore() }) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);

  await firestore.runTransaction(async (transaction) => {
    const [snapshot, walletSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
    ]);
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
    transaction.set(userRef, update, { merge: true });
  });
}

async function completeProfileAndClaimsForUid({
  uid,
  profile,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  await persistUserProfile({ uid, profile, firestore });
  return syncClaimsForExistingProfile({ uid, auth, firestore });
}

module.exports = {
  completeProfileAndClaimsForUid,
  persistUserProfile,
};
