const test = require("node:test");
const assert = require("node:assert/strict");

const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");

const projectId = "demo-uniride-phone-auth";
const secret = Buffer.alloc(32, 23).toString("base64");

test("verified email accounts provision User and Driver resources in real emulators", async () => {
  assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST);
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
  if (getApps().length === 0) initializeApp({ projectId });
  const auth = getAuth();
  const firestore = getFirestore();
  const { assertVerifiedEmailSignup } = require("../src/emailSignupAdmission");
  const { handleCompleteUserProfile } = require("../src/completeUserProfile");
  const { handleCompleteEmailDriverRegistration } = require("../src/driverRegistration");
  const { moveEmailContactPhone } = require("../src/supportMoveEmailContactPhone");
  const { auditAccountPhoneReservations, backfillCandidate } = require("../src/auditAccountPhoneReservations");
  const { accountPhoneReservationId } = require("../src/accountPhoneReservations");
  process.env.EMAIL_SIGNUP_OPENED_AT = "1970-01-01T00:00:00Z";
  process.env.ACCOUNT_PHONE_RESERVATION_HMAC_KEY = secret;

  const unverified = await auth.createUser({ uid: "email_unverified",
    email: "email_unverified@example.test", password: "correct-horse-battery-staple" });
  await assert.rejects(handleCompleteUserProfile({
    auth: { uid: unverified.uid, token: {
      email: unverified.email, email_verified: false,
      firebase: { sign_in_provider: "password" },
    } },
    data: { appRole: "student", name: "Unverified", phone: "+2348066666666" },
  }), /Verify your email/);
  assert.equal((await firestore.collection("users").doc(unverified.uid).get()).exists, false);
  assert.equal((await firestore.collection("wallets").doc(unverified.uid).get()).exists, false);

  for (const role of ["student", "rider"]) {
    const uid = `email_${role}`;
    const email = `${uid}@example.test`;
    const phone = role === "student" ? "+2348022222222" : "+2348033333333";
    const user = await auth.createUser({ uid, email, password: "correct-horse-battery-staple", emailVerified: true });
    const request = { auth: { uid, token: {
      email, email_verified: true, firebase: { sign_in_provider: "password" },
    } }, data: { appRole: role, name: `Email ${role}`, phone,
      plateNumber: role === "rider" ? "EMAIL-333" : null } };
    assertVerifiedEmailSignup({ request, authUser: user, expectedUid: uid, openedAt: 0 });
    if (role === "student") {
      await handleCompleteUserProfile(request);
    } else {
      await handleCompleteEmailDriverRegistration(request);
    }
    const [savedProfile, wallet] = await firestore.getAll(
      firestore.collection("users").doc(uid), firestore.collection("wallets").doc(uid),
    );
    assert.equal(savedProfile.data().signupMethod, "email_password");
    assert.equal(savedProfile.data().contactPhoneVerified, false);
    assert.equal(savedProfile.data().role, role);
    assert.equal(wallet.data().availableBalance, 0);
    assert.equal((await auth.getUser(uid)).customClaims.app_role, role);
    if (role === "rider") {
      const payment = await firestore.collection("driver_payment_profiles").doc(uid).get();
      assert.equal(payment.data().canReceivePayment, true);
      await moveEmailContactPhone({
        uid, newPhone: "+2348044444444", caseId: "case_email_driver_01",
        secretValue: secret, firestore, auth,
      });
      const corrected = await firestore.collection("users").doc(uid).get();
      assert.equal(corrected.data().phone, "+2348044444444");
      const operation = await firestore.collection("driver_registration_operations").doc(uid).get();
      const { identityReservationId } = require("../src/driverRegistration");
      assert.equal(operation.data().phoneReservationId,
        identityReservationId("phone", "+2348044444444"));
      await firestore.collection("wallets").doc(uid).update({ accountDeletionPending: true });
      await assert.rejects(moveEmailContactPhone({
        uid, newPhone: "+2348055555555", caseId: "case_email_driver_02",
        secretValue: secret, firestore, auth,
      }), /Account deletion is pending/);
    }
  }

  const orphanRef = firestore.collection("account_phone_reservations").doc("orphan_email_audit");
  await orphanRef.set({ schemaVersion: 1, ownerUid: "missing_owner", role: "student", active: true });
  try {
    const audit = await auditAccountPhoneReservations({ projectId, secretValue: secret });
    assert.equal(audit.ok, false);
    assert.ok(audit.issues.some((issue) =>
      issue.code === "ACTIVE_RESERVATION_WITHOUT_PROFILE" &&
      issue.reservationId === orphanRef.id));
  } finally {
    await orphanRef.delete();
  }

  await auth.createUser({ uid: "conflicting_phone_auth", phoneNumber: "+2348022222222" });
  try {
    const audit = await auditAccountPhoneReservations({ projectId, secretValue: secret });
    assert.equal(audit.ok, false);
    assert.ok(audit.issues.some((issue) =>
      issue.code === "AUTH_PHONE_OWNER_CONFLICT" && issue.uid === "email_student"));
  } finally {
    await auth.deleteUser("conflicting_phone_auth");
  }

  const studentWalletRef = firestore.collection("wallets").doc("email_student");
  await studentWalletRef.update({ accountDeletionPending: true });
  try {
    await assert.rejects(backfillCandidate({ firestore, secretValue: secret,
      candidate: { uid: "email_student", role: "student",
        reservationId: accountPhoneReservationId("+2348022222222", secret) },
    }), /Account deletion is pending/);
  } finally {
    await studentWalletRef.update({ accountDeletionPending: false });
  }
});
