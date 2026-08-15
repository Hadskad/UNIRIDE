const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");

const { buildUserProfileUpdate } = require("./profileUpdate");
const { syncClaimsForExistingProfile } = require("./userProfileClaims");

async function persistUserProfile({ uid, profile, firestore = getFirestore() }) {
  const userRef = firestore.collection("users").doc(uid);

  await firestore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(userRef);
    const update = buildUserProfileUpdate({
      existing: snapshot.data() ?? {},
      profile,
      serverTimestamp: FieldValue.serverTimestamp(),
    });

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
