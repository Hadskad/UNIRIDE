const test = require("node:test");
const assert = require("node:assert/strict");

const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth: getAdminAuth } = require("firebase-admin/auth");
const { Timestamp, getFirestore } = require("firebase-admin/firestore");

const projectId = "demo-uniride-phone-auth";
const phone = "+2348023456789";
const aliasSecretValue = Buffer.alloc(32, 31).toString("base64");
const reservationSecretValue = Buffer.alloc(32, 37).toString("base64");

function requireEmulators() {
  assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, "Auth emulator is required.");
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "Firestore emulator is required.");
  assert.equal(process.env.GCLOUD_PROJECT, projectId);
}

async function verificationCode() {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}` +
      `/emulator/v1/projects/${projectId}/verificationCodes`,
  );
  assert.equal(response.ok, true);
  const payload = await response.json();
  const entry = payload.verificationCodes.find((value) => value.phoneNumber === phone);
  const code = entry?.sessionCode ?? entry?.code;
  assert.ok(code, "Auth emulator did not expose an SMS code.");
  return code;
}

async function authPost(endpoint, body) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}` +
      `/identitytoolkit.googleapis.com/v1/${endpoint}?key=demo-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const payload = await response.json();
  assert.equal(response.ok, true, JSON.stringify(payload));
  return payload;
}

test("emulators link SMS to one User UID and atomically provision the complete account", async () => {
  requireEmulators();
  process.env.USER_PHONE_SIGNUP_ENABLED = "true";

  const {
    completeUserPhoneRegistrationCore,
    prepareUserPhoneAuthCore,
  } = require("../src/userPhoneAuth");
  const {
    accountPhoneReservationId,
  } = require("../src/accountPhoneReservations");
  if (getApps().length === 0) initializeApp({ projectId });

  const auth = getAdminAuth();
  const firestore = getFirestore();
  const prepared = await prepareUserPhoneAuthCore({
    data: { phone, mode: "sign_up", appBuildNumber: 127 },
    request: { rawRequest: { ip: "203.0.113.60", headers: {} }, app: null },
    secretValue: aliasSecretValue,
    reservationSecretValue,
    auth,
    firestore,
    projectId,
  });

  const created = await authPost("accounts:signUp", {
    email: prepared.internalAlias,
    password: "correct-horse-battery-staple",
    returnSecureToken: true,
  });
  const uid = created.localId;
  const verification = await authPost("accounts:sendVerificationCode", {
    phoneNumber: phone,
    recaptchaToken: "auth-emulator-token",
  });
  const linked = await authPost("accounts:signInWithPhoneNumber", {
    idToken: created.idToken,
    sessionInfo: verification.sessionInfo,
    code: await verificationCode(),
  });
  assert.equal(linked.localId, uid);

  const registration = {
    uid,
    data: {
      name: "Emulator User",
      phone,
      signupAttemptId: prepared.signupAttemptId,
      signupAttemptToken: prepared.signupAttemptToken,
    },
    aliasSecretValue,
    reservationSecretValue,
    auth,
    firestore,
    projectId,
  };
  const result = await completeUserPhoneRegistrationCore(registration);
  assert.equal(result.status, "active");
  assert.equal(result.idempotent, false);

  const reservationId = accountPhoneReservationId(
    phone,
    reservationSecretValue,
  );
  const [profile, wallet, provisioning, identity, reservation, operation, attempt] =
    await firestore.getAll(
      firestore.collection("users").doc(uid),
      firestore.collection("wallets").doc(uid),
      firestore.collection("wallet_provisioning").doc(uid),
      firestore.collection("student_auth_identities").doc(uid),
      firestore.collection("account_phone_reservations").doc(reservationId),
      firestore.collection("student_registration_operations").doc(uid),
      firestore.collection("student_auth_signup_attempts").doc(
        prepared.signupAttemptId,
      ),
    );

  assert.equal(profile.data().role, "student");
  assert.equal(profile.data().claimsSync.state, "synced");
  assert.equal(wallet.data().role, "student");
  assert.equal(wallet.data().availableBalance, 0);
  assert.equal(provisioning.data().userId, uid);
  assert.equal(identity.data().schemaVersion, 2);
  assert.equal(identity.data().verification.status, "verified");
  assert.ok(identity.data().verification.verifiedAt instanceof Timestamp);
  assert.equal(reservation.data().ownerUid, uid);
  assert.equal(reservation.data().role, "student");
  assert.equal(operation.data().status, "active");
  assert.equal(attempt.data().state, "consumed");
  assert.equal((await auth.getUser(uid)).customClaims.app_role, "student");

  const replay = await completeUserPhoneRegistrationCore(registration);
  assert.equal(replay.status, "active");
  assert.equal(replay.idempotent, true);
  assert.equal((await firestore.collection("wallets").doc(uid).get()).exists, true);
});
