const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");

const {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  assertContactPhoneNotLinkedToAnotherAccount,
} = require("./accountPhoneReservations");
const { identityReservationId } = require("./driverRegistration");

function normalizeNigeriaPhone(value) {
  if (typeof value !== "string") return null;
  const compact = value.trim().replace(/[\s\-().]/g, "");
  const normalized = /^0[789]\d{9}$/.test(compact)
    ? `+234${compact.slice(1)}` : /^234[789]\d{9}$/.test(compact) ? `+${compact}` : compact;
  return /^\+234[789]\d{9}$/.test(normalized) ? normalized : null;
}

async function moveEmailContactPhone({ uid, newPhone, caseId, secretValue, firestore, auth }) {
  const phone = normalizeNigeriaPhone(newPhone);
  if (!uid || !phone || !/^[A-Za-z0-9_-]{6,80}$/.test(caseId ?? "")) {
    throw new Error("UID, Nigerian mobile number, and support case ID are required.");
  }
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection("wallets").doc(uid);
  const original = await userRef.get();
  const user = original.data() ?? {};
  if (user.signupMethod !== "email_password" || user.contactPhoneVerified !== false ||
      user.deleted === true || !["student", "rider"].includes(user.role)) {
    throw new Error("Only active email-created accounts can use this correction.");
  }
  const oldPhone = normalizeNigeriaPhone(user.phone);
  if (!oldPhone || oldPhone === phone) throw new Error("Choose a different valid contact number.");
  await assertContactPhoneNotLinkedToAnotherAccount(auth, phone, uid);
  const oldGlobalId = accountPhoneReservationId(oldPhone, secretValue);
  const nextGlobalId = accountPhoneReservationId(phone, secretValue);
  const oldGlobalRef = firestore.collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION).doc(oldGlobalId);
  const nextGlobalRef = firestore.collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION).doc(nextGlobalId);
  const operationRef = user.role === "rider"
    ? firestore.collection("driver_registration_operations").doc(uid) : null;
  const oldDriverId = user.role === "rider" ? identityReservationId("phone", oldPhone) : null;
  const nextDriverId = user.role === "rider" ? identityReservationId("phone", phone) : null;
  const oldDriverRef = oldDriverId == null ? null : firestore.collection("driver_identity_reservations").doc(oldDriverId);
  const nextDriverRef = nextDriverId == null ? null : firestore.collection("driver_identity_reservations").doc(nextDriverId);
  const auditRef = firestore.collection("email_contact_phone_corrections").doc(caseId);

  await firestore.runTransaction(async (transaction) => {
    const [current, wallet, oldGlobal, nextGlobal, operation, oldDriver, nextDriver, audit] = await Promise.all([
      transaction.get(userRef), transaction.get(walletRef),
      transaction.get(oldGlobalRef), transaction.get(nextGlobalRef),
      operationRef ? transaction.get(operationRef) : Promise.resolve(null),
      oldDriverRef ? transaction.get(oldDriverRef) : Promise.resolve(null),
      nextDriverRef ? transaction.get(nextDriverRef) : Promise.resolve(null),
      transaction.get(auditRef),
    ]);
    const profile = current.data() ?? {};
    if (audit.exists || profile.phone !== oldPhone || profile.signupMethod !== "email_password" ||
        profile.contactPhoneVerified !== false || profile.deleted === true || profile.role !== user.role) {
      throw new Error("Account changed during correction; review it again.");
    }
    // Account deletion fences the wallet before it enumerates owned reservations.
    // Reading that fence here prevents a correction from moving a reservation
    // after deletion has taken its reservation snapshot.
    if (!wallet.exists || wallet.data()?.accountDeletionPending === true) {
      throw new Error("Account deletion is pending or the wallet is missing.");
    }
    if (!oldGlobal.exists || oldGlobal.data()?.ownerUid !== uid ||
        oldGlobal.data()?.role !== user.role || oldGlobal.data()?.active !== true) {
      throw new Error("Original contact reservation is missing or not owned by this account.");
    }
    assertAccountPhoneReservationAvailable(nextGlobal, uid);
    if (operationRef) {
      if (!operation.exists || operation.data()?.source !== "email_password_verified_mobile" ||
          operation.data()?.phoneReservationId !== oldDriverId ||
          operation.data()?.accountPhoneReservationId !== oldGlobalId ||
          !oldDriver.exists || oldDriver.data()?.ownerUid !== uid ||
          oldDriver.data()?.type !== "phone" || oldDriver.data()?.active !== true ||
          (nextDriver.exists && nextDriver.data()?.active === true && nextDriver.data()?.ownerUid !== uid)) {
        throw new Error("Driver identity reservations are inconsistent.");
      }
    }
    const now = FieldValue.serverTimestamp();
    transaction.update(userRef, { phone, updatedAt: now });
    transaction.delete(oldGlobalRef);
    transaction.set(nextGlobalRef, {
      schemaVersion: 1, ownerUid: uid, role: user.role, active: true,
      createdAt: nextGlobal.data()?.createdAt ?? now, updatedAt: now,
    }, { merge: false });
    if (operationRef) {
      transaction.delete(oldDriverRef);
      transaction.set(nextDriverRef, {
        type: "phone", ownerUid: uid, active: true,
        createdAt: nextDriver.data()?.createdAt ?? now, updatedAt: now,
      }, { merge: false });
      transaction.update(operationRef, {
        phoneReservationId: nextDriverId, accountPhoneReservationId: nextGlobalId,
        updatedAt: now,
      });
    }
    transaction.create(auditRef, {
      uid, oldReservationId: oldGlobalId, newReservationId: nextGlobalId,
      role: user.role, createdAt: now,
    });
  });
}

async function main() {
  const flags = Object.fromEntries(process.argv.slice(2).map((arg) => {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    return match ? [match[1], match[2]] : [arg.replace(/^--/, ""), "true"];
  }));
  const projectId = flags.project;
  if (!/^[a-z0-9-]+$/i.test(projectId ?? "")) throw new Error("Pass --project=<exact-project-id>.");
  const secretValue = process.env.ACCOUNT_PHONE_RESERVATION_HMAC_KEY;
  if (!secretValue) throw new Error("Set ACCOUNT_PHONE_RESERVATION_HMAC_KEY securely for this environment.");
  const phone = normalizeNigeriaPhone(flags["new-phone"]);
  if (!flags.uid || !phone || !flags["case-id"]) throw new Error("Pass --uid, --new-phone, and --case-id.");
  if (getApps().length === 0) initializeApp({ projectId });
  const firestore = getFirestore();
  const auth = getAuth();
  if (flags.apply === "true" && flags.confirm !== projectId) {
    throw new Error("Applying a correction requires --confirm=<exact-project-id>.");
  }
  if (flags.apply !== "true") {
    const [snapshot, wallet] = await Promise.all([
      firestore.collection("users").doc(flags.uid).get(),
      firestore.collection("wallets").doc(flags.uid).get(),
    ]);
    const profile = snapshot.data() ?? {};
    const targetReservation = await firestore.collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
      .doc(accountPhoneReservationId(phone, secretValue)).get();
    let authPhoneAvailable = true;
    try {
      await assertContactPhoneNotLinkedToAnotherAccount(auth, phone, flags.uid);
    } catch (_) {
      authPhoneAvailable = false;
    }
    console.log(JSON.stringify({ dryRun: true, projectId, uid: flags.uid,
      role: profile.role ?? null, emailSignup: profile.signupMethod === "email_password",
      deletionPending: wallet.data()?.accountDeletionPending === true,
      currentPhonePresent: Boolean(profile.phone), targetPhoneValid: Boolean(phone),
      targetAvailable: authPhoneAvailable && (!targetReservation.exists ||
        targetReservation.data()?.active !== true || targetReservation.data()?.ownerUid === flags.uid) }));
    return;
  }
  await moveEmailContactPhone({ uid: flags.uid, newPhone: phone, caseId: flags["case-id"],
    secretValue, firestore, auth });
  console.log(JSON.stringify({ applied: true, projectId, uid: flags.uid, caseId: flags["case-id"] }));
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { moveEmailContactPhone, normalizeNigeriaPhone };
