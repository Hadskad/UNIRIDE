const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldPath, FieldValue, getFirestore } = require("firebase-admin/firestore");

const {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  decodeReservationSecret,
} = require("./accountPhoneReservations");

const PAGE_SIZE = 500;

function flag(name) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length).trim() ?? null;
}

function normalizeNigeriaPhone(value) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s\-().]/g, "");
  if (/^0[789]\d{9}$/.test(compact)) return `+234${compact.slice(1)}`;
  if (/^234[789]\d{9}$/.test(compact)) return `+${compact}`;
  return /^\+234[789]\d{9}$/.test(compact) ? compact : null;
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

async function loadAuthUsers(auth) {
  const users = new Map();
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) users.set(user.uid, user);
    pageToken = page.pageToken;
  } while (pageToken != null);
  return users;
}

async function backfillCandidate({ firestore, candidate, secretValue }) {
  const ref = firestore
    .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
    .doc(candidate.reservationId);
  await firestore.runTransaction(async (transaction) => {
    const [snapshot, profileSnapshot, walletSnapshot] = await Promise.all([
      transaction.get(ref),
      transaction.get(firestore.collection("users").doc(candidate.uid)),
      transaction.get(firestore.collection("wallets").doc(candidate.uid)),
    ]);
    const profile = profileSnapshot.data() ?? {};
    const currentPhone = normalizeNigeriaPhone(profile.phone);
    if (!profileSnapshot.exists || profile.deleted === true ||
        profile.role !== candidate.role ||
        currentPhone == null ||
        accountPhoneReservationId(currentPhone, secretValue) !== candidate.reservationId) {
      throw new Error(`Profile changed for uid ${candidate.uid}; rerun the dry-run audit.`);
    }
    if (walletSnapshot.data()?.accountDeletionPending === true) {
      throw new Error(`Account deletion is pending for uid ${candidate.uid}; rerun the dry-run audit.`);
    }
    assertAccountPhoneReservationAvailable(snapshot, candidate.uid);
    const existing = snapshot.data() ?? {};
    if (snapshot.exists && existing.active === true &&
        existing.ownerUid === candidate.uid && existing.role !== candidate.role) {
      throw new Error(
        `Reservation role conflict for uid ${candidate.uid}; rerun the dry-run audit.`,
      );
    }
    const now = FieldValue.serverTimestamp();
    transaction.set(ref, {
      schemaVersion: 1,
      ownerUid: candidate.uid,
      role: candidate.role,
      active: true,
      createdAt: existing.createdAt ?? now,
      updatedAt: now,
    }, { merge: false });
  });
}

async function auditAccountPhoneReservations({
  projectId,
  secretValue,
  apply = false,
} = {}) {
  if (!projectId || !/^[a-z0-9-]+$/i.test(projectId)) {
    throw new Error("Pass the exact target as --project=<firebase-project-id>.");
  }
  decodeReservationSecret(secretValue);
  if (getApps().length === 0) initializeApp({ projectId });
  const firestore = getFirestore();
  const auth = getAuth();
  const [profiles, reservationDocuments, authUsers] = await Promise.all([
    listDocuments(firestore, "users"),
    listDocuments(firestore, ACCOUNT_PHONE_RESERVATIONS_COLLECTION),
    loadAuthUsers(auth),
  ]);
  const reservations = new Map(
    reservationDocuments.map((document) => [document.id, document.data() ?? {}]),
  );
  const candidates = [];
  const ownersByPhone = new Map();
  const expectedReservationIds = new Set();
  const authOwnersByPhone = new Map();
  const issues = [];

  for (const authUser of authUsers.values()) {
    const phone = normalizeNigeriaPhone(authUser.phoneNumber);
    if (phone != null) authOwnersByPhone.set(phone, authUser.uid);
  }

  for (const profileDocument of profiles) {
    const profile = profileDocument.data() ?? {};
    if (profile.deleted === true) continue;
    if (profile.role !== "student" && profile.role !== "rider") continue;
    const phone = normalizeNigeriaPhone(profile.phone);
    if (phone == null) {
      issues.push({ code: "INVALID_PROFILE_PHONE", uid: profileDocument.id });
      continue;
    }
    const priorOwner = ownersByPhone.get(phone);
    if (priorOwner != null && priorOwner !== profileDocument.id) {
      issues.push({
        code: "DUPLICATE_PROFILE_PHONE",
        uids: [priorOwner, profileDocument.id].sort(),
      });
      continue;
    }
    ownersByPhone.set(phone, profileDocument.id);
    const reservationId = accountPhoneReservationId(phone, secretValue);
    expectedReservationIds.add(reservationId);
    const authPhoneOwner = authOwnersByPhone.get(phone);
    if (authPhoneOwner != null && authPhoneOwner !== profileDocument.id) {
      issues.push({ code: "AUTH_PHONE_OWNER_CONFLICT", uid: profileDocument.id,
        authOwnerUid: authPhoneOwner, reservationId });
      continue;
    }
    const existing = reservations.get(reservationId);
    if (
      existing != null &&
      existing.active === true &&
      existing.ownerUid !== profileDocument.id
    ) {
      issues.push({
        code: "RESERVATION_OWNER_CONFLICT",
        uid: profileDocument.id,
        reservationId,
        existingOwnerUid: existing.ownerUid ?? null,
      });
      continue;
    }
    if (
      existing != null &&
      existing.active === true &&
      existing.ownerUid === profileDocument.id &&
      existing.role !== profile.role
    ) {
      issues.push({
        code: "RESERVATION_ROLE_CONFLICT",
        uid: profileDocument.id,
        reservationId,
        profileRole: profile.role,
        reservationRole: existing.role ?? null,
      });
      continue;
    }
    const authUser = authUsers.get(profileDocument.id);
    if (authUser == null) {
      issues.push({ code: "AUTH_USER_MISSING", uid: profileDocument.id });
      continue;
    }
    if (
      authUser.phoneNumber != null &&
      normalizeNigeriaPhone(authUser.phoneNumber) !== phone
    ) {
      issues.push({ code: "AUTH_PHONE_MISMATCH", uid: profileDocument.id });
      continue;
    }
    candidates.push({
      uid: profileDocument.id,
      role: profile.role,
      reservationId,
      existing,
    });
  }

  for (const reservationDocument of reservationDocuments) {
    const reservation = reservationDocument.data() ?? {};
    if (reservation.active === true && !expectedReservationIds.has(reservationDocument.id)) {
      issues.push({ code: "ACTIVE_RESERVATION_WITHOUT_PROFILE",
        reservationId: reservationDocument.id, ownerUid: reservation.ownerUid ?? null });
    }
  }

  if (issues.length > 0) {
    return {
      ok: false,
      applied: false,
      profilesScanned: profiles.length,
      eligibleReservations: candidates.length,
      issues,
    };
  }

  if (apply) {
    for (let offset = 0; offset < candidates.length; offset += 25) {
      await Promise.all(candidates.slice(offset, offset + 25).map((candidate) =>
        backfillCandidate({ firestore, candidate, secretValue })));
    }
  }
  return {
    ok: true,
    applied: apply,
    profilesScanned: profiles.length,
    eligibleReservations: candidates.length,
    existingReservations: candidates.filter((candidate) => candidate.existing != null).length,
  };
}

if (require.main === module) {
  const projectId = flag("project");
  const apply = process.argv.includes("--apply");
  if (apply && flag("confirm") !== projectId) {
    process.stderr.write("Applying the backfill requires --confirm=<exact-project-id>.\n");
    process.exitCode = 1;
  } else {
    const secretValue = process.env.ACCOUNT_PHONE_RESERVATION_HMAC_KEY;
    auditAccountPhoneReservations({ projectId, secretValue, apply })
      .then((result) => {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (!result.ok) process.exitCode = 2;
      })
      .catch((error) => {
        process.stderr.write(`${error?.message ?? error}\n`);
        process.exitCode = 1;
      });
  }
}

module.exports = { auditAccountPhoneReservations, backfillCandidate, normalizeNigeriaPhone };
