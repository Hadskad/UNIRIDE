const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const { normalizeUserProfileForClaims } = require("./userProfileClaims");

if (getApps().length === 0) initializeApp();

function isCompleteRiderProfile(uid, profile) {
  if (profile?.role !== "rider") return false;
  try {
    return normalizeUserProfileForClaims(uid, profile).appRole === "rider";
  } catch (_) {
    return false;
  }
}

async function auditLegacyRiders({
  auth = getAuth(),
  firestore = getFirestore(),
} = {}) {
  const snapshot = await firestore
    .collection("users")
    .where("role", "==", "rider")
    .get();
  const riderProfiles = new Map(
    snapshot.docs.map((document) => [document.id, document.data() ?? {}]),
  );
  const seenAuthUsers = new Set();
  const issues = [];
  let pageToken;
  let authUsersScanned = 0;

  do {
    const page = await auth.listUsers(1000, pageToken);
    authUsersScanned += page.users.length;
    for (const user of page.users) {
      const profile = riderProfiles.get(user.uid);
      const hasRiderClaim = user.customClaims?.app_role === "rider";
      if (profile == null) {
        if (hasRiderClaim) {
          issues.push({ uid: user.uid, issue: "rider_claim_without_profile" });
        }
        continue;
      }

      seenAuthUsers.add(user.uid);
      if (!isCompleteRiderProfile(user.uid, profile)) {
        issues.push({ uid: user.uid, issue: "incomplete_rider_profile" });
      } else if (!hasRiderClaim) {
        issues.push({ uid: user.uid, issue: "missing_rider_claim" });
      }
    }
    pageToken = page.pageToken;
  } while (pageToken);

  for (const uid of riderProfiles.keys()) {
    if (!seenAuthUsers.has(uid)) {
      issues.push({ uid, issue: "rider_profile_without_auth_user" });
    }
  }

  return {
    authUsersScanned,
    riderProfilesScanned: riderProfiles.size,
    healthyRiders: riderProfiles.size - issues.filter((item) =>
      riderProfiles.has(item.uid),
    ).length,
    issues,
  };
}

if (require.main === module) {
  auditLegacyRiders()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (result.issues.length > 0) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}

module.exports = { auditLegacyRiders };
