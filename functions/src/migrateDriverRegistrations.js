const { initializeApp, getApps } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");

const { buildUniRideClaims } = require("./claimModel");
const { assertValidExistingDriverWallet } = require("./driverWalletProvisioning");
const { normalizePhone, normalizePlateNumber } = require("./profileInput");
const {
  OPERATIONS_COLLECTION,
  RESERVATIONS_COLLECTION,
  identityReservationId,
} = require("./driverRegistration");

if (getApps().length === 0) initializeApp();

const applyChanges = process.argv.includes("--apply");

async function mapInChunks(values, chunkSize, callback) {
  const results = [];
  for (let start = 0; start < values.length; start += chunkSize) {
    results.push(...(await Promise.all(values.slice(start, start + chunkSize).map(callback))));
  }
  return results;
}

async function main() {
  const firestore = getFirestore();
  const auth = getAuth();
  const [driversSnapshot, pendingRequestsSnapshot] = await Promise.all([
    firestore.collection("users").where("role", "==", "rider").get(),
    firestore.collection("driver_account_creation_requests").where("status", "==", "pending").get(),
  ]);
  const issues = [];
  const identities = new Map();
  const drivers = [];

  for (const document of driversSnapshot.docs) {
    const data = document.data() ?? {};
    if (data.deleted === true) continue;
    const phone = normalizePhone(data.phone);
    const plateNumber = normalizePlateNumber(data.plateNumber);
    if (phone == null || plateNumber == null) {
      issues.push({ uid: document.id, code: "PROFILE_IDENTITY_INVALID" });
      continue;
    }
    const phoneReservationId = identityReservationId("phone", phone);
    const plateReservationId = identityReservationId("plate", plateNumber);
    for (const [type, id] of [["phone", phoneReservationId], ["plate", plateReservationId]]) {
      const existingOwner = identities.get(id);
      if (existingOwner && existingOwner !== document.id) {
        issues.push({ uid: document.id, code: `${type.toUpperCase()}_DUPLICATE`, conflictsWithUid: existingOwner });
      } else {
        identities.set(id, document.id);
      }
    }
    drivers.push({
      uid: document.id,
      phoneReservationId,
      plateReservationId,
      profileCreatedAt: data.createdAt ?? null,
    });
  }

  const reservationChecks = await mapInChunks(drivers, 50, async (driver) => {
    const [phoneSnapshot, plateSnapshot] = await firestore.getAll(
      firestore.collection(RESERVATIONS_COLLECTION).doc(driver.phoneReservationId),
      firestore.collection(RESERVATIONS_COLLECTION).doc(driver.plateReservationId),
    );
    return [
      { uid: driver.uid, type: "PHONE", snapshot: phoneSnapshot },
      { uid: driver.uid, type: "PLATE", snapshot: plateSnapshot },
    ];
  });
  for (const check of reservationChecks.flat()) {
    const reservation = check.snapshot.data() ?? {};
    if (
      check.snapshot.exists &&
      reservation.active === true &&
      reservation.ownerUid !== check.uid
    ) {
      issues.push({
        uid: check.uid,
        code: `${check.type}_RESERVATION_CONFLICT`,
        conflictsWithUid: reservation.ownerUid ?? null,
      });
    }
  }

  const audits = await mapInChunks(drivers, 25, async (driver) => {
    const [walletSnapshot, authResult, legacyRequestSnapshot] = await Promise.all([
      firestore.collection("wallets").doc(driver.uid).get(),
      auth.getUser(driver.uid).then(
        (user) => ({ user, error: null }),
        (error) => ({ user: null, error }),
      ),
      firestore.collection("driver_account_creation_requests").doc(driver.uid).get(),
    ]);
    if (!walletSnapshot.exists) {
      issues.push({ uid: driver.uid, code: "WALLET_MISSING" });
    } else {
      try {
        assertValidExistingDriverWallet({ uid: driver.uid, data: walletSnapshot.data() });
      } catch (error) {
        issues.push({ uid: driver.uid, code: "WALLET_INVALID", reason: error.approvalReason ?? null });
      }
    }
    if (authResult.error || authResult.user == null) {
      issues.push({ uid: driver.uid, code: "AUTH_USER_MISSING" });
    }
    const authUser = authResult.user;
    const claims = authUser?.customClaims ?? {};
    const claimsValid = claims.role === "authenticated" && claims.app_role === "rider";
    return {
      ...driver,
      authUser,
      claimsValid,
      legacyRequest: legacyRequestSnapshot.data() ?? null,
    };
  });

  if (pendingRequestsSnapshot.size > 0) {
    issues.push({ code: "PENDING_LEGACY_REQUESTS", count: pendingRequestsSnapshot.size });
  }

  const summary = {
    mode: applyChanges ? "apply" : "dry-run",
    scannedDrivers: driversSnapshot.size,
    eligibleDrivers: audits.length,
    pendingLegacyRequests: pendingRequestsSnapshot.size,
    claimsNeedingSync: audits.filter((driver) => !driver.claimsValid).length,
    issues,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!applyChanges) return;
  if (issues.length > 0) {
    throw new Error("Migration aborted because the audit found blocking issues.");
  }

  await mapInChunks(audits, 10, async (driver) => {
    await firestore.runTransaction(async (transaction) => {
      const phoneRef = firestore.collection(RESERVATIONS_COLLECTION).doc(driver.phoneReservationId);
      const plateRef = firestore.collection(RESERVATIONS_COLLECTION).doc(driver.plateReservationId);
      const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(driver.uid);
      const [phoneSnapshot, plateSnapshot, operationSnapshot] = await Promise.all([
        transaction.get(phoneRef),
        transaction.get(plateRef),
        transaction.get(operationRef),
      ]);
      for (const snapshot of [phoneSnapshot, plateSnapshot]) {
        const reservation = snapshot.data() ?? {};
        if (snapshot.exists && reservation.active === true && reservation.ownerUid !== driver.uid) {
          throw new Error(`Reservation ownership changed during migration for ${driver.uid}.`);
        }
      }
      const now = FieldValue.serverTimestamp();
      const historicalCreatedAt =
        driver.legacyRequest?.createdAt ?? driver.profileCreatedAt ?? now;
      const historicalCompletedAt =
        driver.legacyRequest?.approvedAt ?? historicalCreatedAt;
      transaction.set(phoneRef, {
        type: "phone",
        ownerUid: driver.uid,
        active: true,
        createdAt: phoneSnapshot.data()?.createdAt ?? now,
        updatedAt: now,
      }, { merge: false });
      transaction.set(plateRef, {
        type: "plate",
        ownerUid: driver.uid,
        active: true,
        createdAt: plateSnapshot.data()?.createdAt ?? now,
        updatedAt: now,
      }, { merge: false });
      transaction.set(
        operationRef,
        {
          uid: driver.uid,
          status: "active",
          source: "legacy_admin_approval",
          attemptCount:
            operationSnapshot.data()?.attemptCount ??
            driver.legacyRequest?.approvalAttemptCount ??
            1,
          phoneReservationId: driver.phoneReservationId,
          plateReservationId: driver.plateReservationId,
          createdAt: operationSnapshot.data()?.createdAt ?? historicalCreatedAt,
          updatedAt: now,
          completedAt:
            operationSnapshot.data()?.completedAt ?? historicalCompletedAt,
          lastFailureCode: null,
          lastFailureStage: null,
        },
        { merge: true },
      );
    });
  });

  await mapInChunks(
    audits.filter((driver) => !driver.claimsValid),
    10,
    (driver) => auth.setCustomUserClaims(
      driver.uid,
      buildUniRideClaims({
        existingClaims: driver.authUser?.customClaims ?? {},
        appRole: "rider",
      }),
    ),
  );
  const [activeOperations, activeReservations] = await Promise.all([
    firestore
      .collection(OPERATIONS_COLLECTION)
      .where("status", "==", "active")
      .count()
      .get(),
    firestore
      .collection(RESERVATIONS_COLLECTION)
      .where("active", "==", true)
      .count()
      .get(),
  ]);
  const verification = {
    activeOperations: activeOperations.data().count,
    activeReservations: activeReservations.data().count,
    expectedMinimumOperations: audits.length,
    expectedMinimumReservations: audits.length * 2,
  };
  if (
    verification.activeOperations < verification.expectedMinimumOperations ||
    verification.activeReservations < verification.expectedMinimumReservations
  ) {
    throw new Error("Migration verification counts are lower than expected.");
  }
  console.log(
    JSON.stringify({
      migratedDrivers: audits.length,
      status: "complete",
      verification,
    }),
  );
}

main().catch((error) => {
  console.error(JSON.stringify({ code: error.code ?? "MIGRATION_FAILED", message: error.message }));
  process.exitCode = 1;
});
