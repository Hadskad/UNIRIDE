const { createHash } = require("crypto");

const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldPath, getFirestore } = require("firebase-admin/firestore");

const { cancelUnprovisionedDriverSignupCore } = require("./driverPhoneAuth");

const ALIAS_PATTERN = /^driver-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const PAGE_SIZE = 500;

function readFlag(name) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length).trim() ?? null;
}

function normalizedNigeriaPhone(value) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s\-().]/g, "");
  if (/^0[789]\d{9}$/.test(compact)) return `+234${compact.slice(1)}`;
  if (/^234[789]\d{9}$/.test(compact)) return `+${compact}`;
  return /^\+234[789]\d{9}$/.test(compact) ? compact : null;
}

function reservationId(type, value) {
  return `${type}:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

async function listDocuments(firestore, collectionName) {
  const documents = [];
  let cursor = null;
  while (true) {
    let query = firestore
      .collection(collectionName)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor != null) query = query.startAfter(cursor);
    const snapshot = await query.get();
    documents.push(...snapshot.docs);
    if (snapshot.size < PAGE_SIZE) return documents;
    cursor = snapshot.docs.at(-1);
  }
}

async function mapInChunks(values, size, callback) {
  const results = [];
  for (let start = 0; start < values.length; start += size) {
    results.push(...await Promise.all(values.slice(start, start + size).map(callback)));
  }
  return results;
}

async function inspectUnprovisionedResources(firestore, uid) {
  const directCollections = [
    "users",
    "wallets",
    "driver_registration_operations",
    "driver_auth_identities",
    "driver_payment_profiles",
    "wallet_security",
    "account_deletion_requests",
  ];
  const directSnapshots = await firestore.getAll(
    ...directCollections.map((collection) => firestore.collection(collection).doc(uid)),
  );
  const queryChecks = [
    ["driver_identity_reservations", "ownerUid"],
    ["driver_bank_accounts", "userId"],
    ["withdrawals", "driverId"],
    ["withdrawal_attempts", "driverId"],
    ["wallet_ledger", "userId"],
    ["wallet_transactions", "userId"],
    ["wallet_transactions", "fromUserId"],
    ["wallet_transactions", "toUserId"],
    ["wallet_transactions", "activityOwnerId"],
    ["wallet_payment_attempts", "driverId"],
    ["wallet_payment_attempts", "studentId"],
  ];
  const querySnapshots = await Promise.all(queryChecks.map(([collection, field]) =>
    firestore.collection(collection).where(field, "==", uid).limit(1).get(),
  ));
  return {
    direct: directCollections.filter((_, index) => directSnapshots[index].exists),
    queried: queryChecks
      .filter((_, index) => !querySnapshots[index].empty)
      .map(([collection, field]) => `${collection}.${field}`),
  };
}

async function auditDriverPhoneAuth({ projectId, applyStaleAliasUsers = false } = {}) {
  if (!projectId || !/^[a-z0-9-]+$/i.test(projectId)) {
    throw new Error("Pass the exact target as --project=<firebase-project-id>.");
  }
  if (getApps().length === 0) initializeApp({ projectId });
  const auth = getAuth();
  const firestore = getFirestore();

  const [userDocuments, identityDocuments] = await Promise.all([
    listDocuments(firestore, "users"),
    listDocuments(firestore, "driver_auth_identities"),
  ]);
  const drivers = userDocuments.filter((document) => {
    const data = document.data() ?? {};
    return data.role === "rider" && data.deleted !== true;
  });
  const driversByUid = new Map(drivers.map((document) => [document.id, document]));
  const identities = new Map(identityDocuments.map((document) => [
    document.id,
    document.data() ?? {},
  ]));
  const authUsers = new Map();
  const aliasUsers = [];
  const phoneProviderUsers = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) {
      authUsers.set(user.uid, user);
      if (ALIAS_PATTERN.test(user.email ?? "")) aliasUsers.push(user);
      if (user.providerData?.some((provider) => provider.providerId === "phone")) {
        phoneProviderUsers.push(user);
      }
    }
    pageToken = page.pageToken;
  } while (pageToken);

  const issues = [];
  const seenPhones = new Map();
  const driverChecks = await mapInChunks(drivers, 40, async (document) => {
    const data = document.data() ?? {};
    const phone = normalizedNigeriaPhone(data.phone);
    if (phone == null) {
      issues.push({ uid: document.id, code: "DRIVER_PHONE_INVALID" });
      return null;
    }
    const previousUid = seenPhones.get(phone);
    if (previousUid && previousUid !== document.id) {
      issues.push({
        uid: document.id,
        code: "DUPLICATE_NORMALIZED_DRIVER_PHONE",
        conflictsWithUid: previousUid,
      });
    } else {
      seenPhones.set(phone, document.id);
    }
    const phoneReservation = firestore
      .collection("driver_identity_reservations")
      .doc(reservationId("phone", phone));
    const [wallet, reservation, paymentProfile] = await firestore.getAll(
      firestore.collection("wallets").doc(document.id),
      phoneReservation,
      firestore.collection("driver_payment_profiles").doc(document.id),
    );
    if (!authUsers.has(document.id)) {
      issues.push({ uid: document.id, code: "DRIVER_AUTH_USER_MISSING" });
    }
    if (!wallet.exists) issues.push({ uid: document.id, code: "DRIVER_WALLET_MISSING" });
    if (
      !reservation.exists ||
      reservation.data()?.ownerUid !== document.id ||
      reservation.data()?.active !== true
    ) {
      issues.push({ uid: document.id, code: "DRIVER_PHONE_RESERVATION_INVALID" });
    }
    return { uid: document.id, paymentProfileMissing: !paymentProfile.exists };
  });

  for (const document of identityDocuments) {
    const identity = document.data() ?? {};
    const authUser = authUsers.get(document.id);
    const driver = driversByUid.get(document.id);
    const isLegacyIdentity = identity.schemaVersion === 1 &&
      identity.credential?.strategy === "firebase_password_alias" &&
      identity.verification?.status === "unverified";
    const isVerifiedIdentity = identity.schemaVersion === 2 &&
      identity.credential?.strategy === "firebase_password_alias_with_linked_phone" &&
      identity.verification?.status === "verified" &&
      identity.verification?.method === "firebase_phone_auth" &&
      identity.verification?.verifiedAt != null;
    if (
      identity.uid !== document.id ||
      identity.identityType !== "phone" ||
      identity.credential?.aliasVersion !== 1 ||
      (!isLegacyIdentity && !isVerifiedIdentity)
    ) {
      issues.push({ uid: document.id, code: "PHONE_IDENTITY_SCHEMA_INVALID" });
    }
    if (!authUser) issues.push({ uid: document.id, code: "PHONE_IDENTITY_AUTH_USER_MISSING" });
    if (!driver) issues.push({ uid: document.id, code: "PHONE_IDENTITY_DRIVER_PROFILE_MISSING" });
    if (
      authUser &&
      (
        authUser.disabled === true ||
        !authUser.providerData?.some((provider) => provider.providerId === "password")
      )
    ) {
      issues.push({ uid: document.id, code: "PHONE_IDENTITY_AUTH_PROVIDER_INVALID" });
    }
    if (
      authUser &&
      (authUser.email ?? "").toLowerCase() !== `${identity.credential?.alias ?? ""}`.toLowerCase()
    ) {
      issues.push({ uid: document.id, code: "PHONE_IDENTITY_ALIAS_MISMATCH" });
    }
    const profilePhone = normalizedNigeriaPhone(driver?.data()?.phone);
    if (profilePhone != null && identity.primaryPhoneE164 !== profilePhone) {
      issues.push({ uid: document.id, code: "PHONE_IDENTITY_PROFILE_MISMATCH" });
    }
    if (authUser && isVerifiedIdentity) {
      const authPhone = normalizedNigeriaPhone(authUser.phoneNumber);
      const linkedPhone = authUser.providerData?.find(
        (provider) => provider.providerId === "phone",
      )?.uid;
      if (
        authPhone == null ||
        authPhone !== identity.primaryPhoneE164 ||
        linkedPhone !== identity.primaryPhoneE164
      ) {
        issues.push({ uid: document.id, code: "VERIFIED_IDENTITY_PHONE_PROVIDER_MISMATCH" });
      }
    }
  }

  const phoneProviderOwners = new Map();
  for (const user of phoneProviderUsers) {
    const authPhone = normalizedNigeriaPhone(user.phoneNumber);
    const providerPhones = (user.providerData ?? [])
      .filter((provider) => provider.providerId === "phone")
      .map((provider) => normalizedNigeriaPhone(provider.uid));
    if (authPhone == null || !providerPhones.includes(authPhone)) {
      issues.push({ uid: user.uid, code: "AUTH_PHONE_PROVIDER_INVALID" });
      continue;
    }
    const previousUid = phoneProviderOwners.get(authPhone);
    if (previousUid && previousUid !== user.uid) {
      issues.push({
        uid: user.uid,
        code: "DUPLICATE_AUTH_PHONE_PROVIDER",
        conflictsWithUid: previousUid,
      });
    } else {
      phoneProviderOwners.set(authPhone, user.uid);
    }
    const identity = identities.get(user.uid);
    if (!identity) {
      issues.push({ uid: user.uid, code: "LINKED_PHONE_WITHOUT_IDENTITY" });
    } else if (identity.schemaVersion !== 2) {
      issues.push({ uid: user.uid, code: "LINKED_PHONE_WITH_LEGACY_IDENTITY" });
    }
    const profileOwnerUid = seenPhones.get(authPhone);
    if (profileOwnerUid && profileOwnerUid !== user.uid) {
      issues.push({
        uid: user.uid,
        code: "AUTH_PHONE_PROFILE_UID_COLLISION",
        conflictsWithUid: profileOwnerUid,
      });
    }
  }

  const staleAliasUsers = [];
  for (const user of aliasUsers) {
    if (identities.has(user.uid)) continue;
    if (
      user.disabled === true ||
      !user.providerData?.some((provider) => provider.providerId === "password")
    ) {
      issues.push({ uid: user.uid, code: "RESERVED_ALIAS_AUTH_PROVIDER_INVALID" });
      continue;
    }
    const resources = await inspectUnprovisionedResources(firestore, user.uid);
    if (resources.direct.length === 0 && resources.queried.length === 0) {
      staleAliasUsers.push(user.uid);
      issues.push({ uid: user.uid, code: "STALE_ALIAS_ONLY_AUTH_USER" });
    } else {
      issues.push({
        uid: user.uid,
        code: "ALIAS_AUTH_USER_WITHOUT_IDENTITY_HAS_RESOURCES",
        resourceTypes: [...resources.direct, ...resources.queried],
      });
    }
  }

  const deletedStaleAliasUsers = [];
  if (applyStaleAliasUsers) {
    for (const uid of staleAliasUsers) {
      await cancelUnprovisionedDriverSignupCore({ uid, auth, firestore });
      deletedStaleAliasUsers.push(uid);
    }
  }

  return {
    projectId,
    mode: applyStaleAliasUsers ? "apply-stale-alias-users" : "dry-run",
    authUsersScanned: authUsers.size,
    activeDriverProfilesScanned: drivers.length,
    phoneAuthIdentitiesScanned: identities.size,
    linkedPhoneAuthUsersScanned: phoneProviderUsers.length,
    reservedAliasUsers: aliasUsers.length,
    driversMissingPaymentProfile: driverChecks.filter((value) => value?.paymentProfileMissing).length,
    staleAliasUsers,
    deletedStaleAliasUsers,
    issues,
  };
}

if (require.main === module) {
  const projectId = readFlag("project");
  const applyStaleAliasUsers = process.argv.includes("--apply-stale-alias-users");
  const confirmation = readFlag("confirm-project");
  if (applyStaleAliasUsers && confirmation !== projectId) {
    console.error(JSON.stringify({
      code: "PROJECT_CONFIRMATION_REQUIRED",
      message: "Apply mode requires --confirm-project=<the same project ID>.",
    }));
    process.exitCode = 1;
  } else {
    auditDriverPhoneAuth({ projectId, applyStaleAliasUsers })
      .then((result) => {
        console.log(JSON.stringify(result, null, 2));
        if (!applyStaleAliasUsers && result.issues.length > 0) process.exitCode = 2;
      })
      .catch((error) => {
        console.error(JSON.stringify({
          code: error.code ?? "DRIVER_PHONE_AUTH_AUDIT_FAILED",
          message: error.message,
        }));
        process.exitCode = 1;
      });
  }
}

module.exports = {
  ALIAS_PATTERN,
  auditDriverPhoneAuth,
  inspectUnprovisionedResources,
  normalizedNigeriaPhone,
  reservationId,
};
