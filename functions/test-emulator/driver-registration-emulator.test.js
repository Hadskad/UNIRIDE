const test = require("node:test");
const assert = require("node:assert/strict");

const { getApps, initializeApp } = require("firebase-admin/app");
const { getAuth: getAdminAuth } = require("firebase-admin/auth");
const { Timestamp, getFirestore } = require("firebase-admin/firestore");

const projectId = "demo-uniride-phone-auth";
const phone = "+2348012345678";
const secretValue = Buffer.alloc(32, 21).toString("base64");
const reservationSecretValue = Buffer.alloc(32, 23).toString("base64");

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

test("emulators link SMS to the alias UID before atomically provisioning Driver resources", async () => {
  requireEmulators();
  process.env.DRIVER_PHONE_SIGNUP_ENABLED = "true";

  const {
    buildSignupCredentialContext,
    prepareDriverPhoneAuthCore,
  } = require("../src/driverPhoneAuth");
  const { completeDriverRegistrationCore } = require("../src/driverRegistration");
  if (getApps().length === 0) initializeApp({ projectId });
  assert.equal(getApps().length > 0, true);

  const adminAuth = getAdminAuth();
  const firestore = getFirestore();
  const prepared = await prepareDriverPhoneAuthCore({
    data: { phone, mode: "sign_up", appBuildNumber: 126 },
    request: { rawRequest: { ip: "203.0.113.50", headers: {} }, app: null },
    secretValue,
    reservationSecretValue,
    auth: adminAuth,
    firestore,
    projectId,
  });

  const created = await authPost("accounts:signUp", {
    email: prepared.internalAlias,
    password: "correct-horse-battery-staple",
    returnSecureToken: true,
  });
  const originalUid = created.localId;
  const verification = await authPost("accounts:sendVerificationCode", {
    phoneNumber: phone,
    recaptchaToken: "auth-emulator-token",
  });
  const smsCode = await verificationCode();
  const linked = await authPost("accounts:signInWithPhoneNumber", {
    idToken: created.idToken,
    sessionInfo: verification.sessionInfo,
    code: smsCode,
  });
  assert.equal(linked.localId, originalUid);

  const authUser = await adminAuth.getUser(originalUid);
  const signupCredential = buildSignupCredentialContext({
    data: {
      phone,
      signupAttemptId: prepared.signupAttemptId,
      signupAttemptToken: prepared.signupAttemptToken,
    },
    authUser,
    secretValue,
    projectId,
  });
  const result = await completeDriverRegistrationCore({
    uid: originalUid,
    profile: {
      appRole: "rider",
      name: "Emulator Driver",
      phone,
      plateNumber: "EMU-126",
    },
    signupCredential,
    requirePhoneCredential: true,
    auth: adminAuth,
    firestore,
  });

  assert.equal(result.status, "active");
  const [profile, wallet, payment, identity, operation] = await firestore.getAll(
    firestore.collection("users").doc(originalUid),
    firestore.collection("wallets").doc(originalUid),
    firestore.collection("driver_payment_profiles").doc(originalUid),
    firestore.collection("driver_auth_identities").doc(originalUid),
    firestore.collection("driver_registration_operations").doc(originalUid),
  );
  assert.equal(profile.data().role, "rider");
  assert.equal(wallet.data().availableBalance, 0);
  assert.equal(payment.data().isActive, true);
  assert.equal(identity.data().schemaVersion, 2);
  assert.equal(identity.data().verification.status, "verified");
  assert.ok(identity.data().verification.verifiedAt instanceof Timestamp);
  assert.equal(operation.data().status, "active");
  assert.equal((await adminAuth.getUser(originalUid)).customClaims.app_role, "rider");
});
