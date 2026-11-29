const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const { Timestamp } = require("firebase-admin/firestore");

const {
  cancelUnprovisionedUserSignupCore,
  completeUserPhoneRegistrationCore,
  deriveUserAlias,
  prepareUserPasswordRecoveryCore,
  prepareUserPhoneAuthCore,
  resumeUserPhoneSignupCore,
} = require("../src/userPhoneAuth");
const {
  accountPhoneReservationId,
} = require("../src/accountPhoneReservations");
const {
  decodeHmacSecret,
  fingerprint,
  hashAttemptToken,
} = require("../src/driverPhoneAuth");

const aliasSecret = Buffer.alloc(32, 11);
const reservationSecret = Buffer.alloc(32, 19).toString("base64");
const phone = "+2348012345678";
const projectId = "uniride-staging";

function materialize(value) {
  if (value?.constructor?.name === "ServerTimestampTransform") return Timestamp.now();
  if (Array.isArray(value)) return value.map(materialize);
  if (value && typeof value === "object" && !(value instanceof Timestamp)) {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, materialize(nested)]));
  }
  return value;
}

class FakeDocument {
  constructor(store, collection, id) {
    this.store = store;
    this.collection = collection;
    this.id = id;
    this.key = `${collection}/${id}`;
  }

  async get() {
    const value = this.store.documents.get(this.key);
    return { exists: value != null, data: () => value };
  }

  async set(value, options) {
    const current = options?.merge ? this.store.documents.get(this.key) ?? {} : {};
    this.store.documents.set(this.key, { ...current, ...materialize(value) });
  }

  async create(value) {
    if (this.store.documents.has(this.key)) {
      throw new Error(`already exists: ${this.key}`);
    }
    this.store.documents.set(this.key, materialize(value));
  }
}

class FakeFirestore {
  constructor(seed = {}) {
    this.documents = new Map(Object.entries(seed));
  }

  collection(name) {
    return {
      doc: (id) => new FakeDocument(this, name, id),
      where: (field, operator, value) => {
        assert.equal(operator, "==");
        return {
          limit: () => ({
            get: async () => ({
              empty: ![...this.documents.entries()].some(
                ([key, document]) =>
                  key.startsWith(`${name}/`) && document?.[field] === value,
              ),
            }),
          }),
        };
      },
    };
  }

  async runTransaction(callback) {
    const working = new Map(this.documents);
    const transaction = {
      get: async (ref) => {
        const value = working.get(ref.key);
        return { exists: value != null, data: () => value };
      },
      create: (ref, value) => {
        if (working.has(ref.key)) throw new Error(`already exists: ${ref.key}`);
        working.set(ref.key, materialize(value));
      },
      set: (ref, value, options) => {
        const current = options?.merge ? working.get(ref.key) ?? {} : {};
        working.set(ref.key, { ...current, ...materialize(value) });
      },
      update: (ref, value) => {
        if (!working.has(ref.key)) throw new Error(`missing: ${ref.key}`);
        working.set(ref.key, { ...working.get(ref.key), ...materialize(value) });
      },
    };
    const result = await callback(transaction);
    this.documents = working;
    return result;
  }
}

test("User aliases are deterministic, opaque, and separate from Driver aliases", () => {
  const first = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const repeated = deriveUserAlias({
    phone: "0801 234 5678",
    secret: aliasSecret,
    projectId,
  });
  assert.equal(first, repeated);
  assert.match(first, /^student-v1-[A-Za-z0-9_-]{43}@uniride-staging\.firebaseapp\.com$/);
  assert.equal(first.includes("2348012345678"), false);
  assert.equal(first.startsWith("driver-"), false);
});

test("User signup rejects an existing Driver phone before creating an SMS attempt", async () => {
  const previous = process.env.USER_PHONE_SIGNUP_ENABLED;
  const firestore = new FakeFirestore();
  try {
    process.env.USER_PHONE_SIGNUP_ENABLED = "true";
    await assert.rejects(
      prepareUserPhoneAuthCore({
        data: { phone, mode: "sign_up", appBuildNumber: 127 },
        request: { rawRequest: { ip: "203.0.113.2", headers: {} }, app: null },
        secretValue: aliasSecret.toString("base64"),
        reservationSecretValue: reservationSecret,
        auth: {
          async getUserByPhoneNumber() {
            return {
              uid: "driver_1",
              email: "driver@example.com",
              disabled: false,
              providerData: [{ providerId: "password" }, { providerId: "phone" }],
            };
          },
        },
        firestore,
        now: () => 1_770_000_000_000,
        projectId,
      }),
      (error) =>
        error?.code === "already-exists" &&
        error.details?.reason === "PHONE_ACCOUNT_CONFLICT",
    );
    assert.equal(
      [...firestore.documents.keys()].some((key) =>
        key.startsWith("student_auth_signup_attempts/"),
      ),
      false,
    );
  } finally {
    if (previous == null) delete process.env.USER_PHONE_SIGNUP_ENABLED;
    else process.env.USER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("only User setup handlers use the narrow phone-session capability", () => {
  const source = readFileSync(require.resolve("../src/userPhoneAuth"), "utf8");
  assert.equal(source.includes("requireUsableAppSession"), false);
  assert.equal(
    source.match(/requireUserPhoneSignupSession\(request\)/g)?.length,
    3,
  );
  assert.match(
    source,
    /handleResumeUserPhoneSignup[\s\S]*?uid: requireUserPhoneSignupSession\(request\)/,
  );
  assert.match(
    source,
    /handleCompleteUserPhoneRegistration[\s\S]*?const uid = requireUserPhoneSignupSession\(request\)/,
  );
  assert.match(
    source,
    /handleCancelUnprovisionedUserSignup[\s\S]*?uid: requireUserPhoneSignupSession\(request\)/,
  );
});

test("User phone registration creates every account resource and fails closed on a corrupt retry", async () => {
  const uid = "student_phone_1";
  const attemptId = "attempt-1";
  const attemptToken = "signed-attempt-token";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const aliasSecretValue = aliasSecret.toString("base64");
  const secret = decodeHmacSecret(aliasSecretValue);
  const firestore = new FakeFirestore({
    [`student_auth_signup_attempts/${attemptId}`]: {
      schemaVersion: 1,
      mode: "sign_up",
      state: "prepared",
      ownerUid: null,
      aliasVersion: 1,
      phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
      aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
      tokenHash: hashAttemptToken(attemptToken),
      expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
    },
  });
  const claims = [];
  const authUser = {
    uid,
    email: alias,
    phoneNumber: phone,
    disabled: false,
    customClaims: {},
    providerData: [
      { providerId: "password", uid: alias },
      { providerId: "phone", uid: phone },
    ],
  };
  const auth = {
    async getUser(requestedUid) {
      assert.equal(requestedUid, uid);
      return authUser;
    },
    async setCustomUserClaims(requestedUid, value) {
      claims.push({ uid: requestedUid, value });
      authUser.customClaims = value;
    },
  };

  const result = await completeUserPhoneRegistrationCore({
    uid,
    data: {
      name: "Ada Student",
      phone,
      signupAttemptId: attemptId,
      signupAttemptToken: attemptToken,
    },
    aliasSecretValue,
    reservationSecretValue: reservationSecret,
    auth,
    firestore,
    projectId,
  });

  assert.equal(result.ok, true);
  assert.equal(result.appRole, "student");
  assert.equal(firestore.documents.get(`users/${uid}`).role, "student");
  assert.equal(firestore.documents.get(`wallets/${uid}`).role, "student");
  assert.equal(firestore.documents.get(`wallets/${uid}`).availableBalance, 0);
  assert.equal(
    firestore.documents.get(`wallet_provisioning/${uid}`).userId,
    uid,
  );
  assert.equal(
    firestore.documents.get(`student_auth_identities/${uid}`).credential.alias,
    alias,
  );
  assert.equal(
    firestore.documents.get(`student_registration_operations/${uid}`).status,
    "active",
  );
  assert.equal(
    firestore.documents.get(`student_registration_operations/${uid}`).alias,
    alias,
  );
  assert.equal(
    firestore.documents.get(`student_auth_signup_attempts/${attemptId}`).state,
    "consumed",
  );
  const reservationId = accountPhoneReservationId(phone, reservationSecret);
  assert.deepEqual(
    {
      ownerUid: firestore.documents.get(`account_phone_reservations/${reservationId}`).ownerUid,
      role: firestore.documents.get(`account_phone_reservations/${reservationId}`).role,
    },
    { ownerUid: uid, role: "student" },
  );
  assert.equal(claims.length, 1);
  assert.equal(claims[0].value.app_role, "student");

  firestore.documents.delete(`wallets/${uid}`);
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid,
      data: {
        name: "Ada Student",
        phone,
        signupAttemptId: attemptId,
        signupAttemptToken: attemptToken,
      },
      aliasSecretValue,
      reservationSecretValue: reservationSecret,
      auth,
      firestore,
      projectId,
    }),
    (error) => error.code === "failed-precondition",
  );
  assert.equal(claims.length, 1);
});

test("User phone registration rejects an account whose phone provider is not linked", async () => {
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const auth = {
    async getUser() {
      return {
        uid: "student_2",
        email: alias,
        phoneNumber: null,
        disabled: false,
        providerData: [{ providerId: "password", uid: alias }],
      };
    },
  };
  const firestore = new FakeFirestore();
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid: "student_2",
      data: {
        name: "Student Two",
        phone,
        signupAttemptId: "attempt",
        signupAttemptToken: "token",
      },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore,
      projectId,
    }),
    (error) => error.code === "permission-denied",
  );
  assert.equal(firestore.documents.size, 0);
});

test("User signup cancellation refuses an orphaned wallet provisioning marker", async () => {
  const uid = "student_cancel_marker";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const firestore = new FakeFirestore({
    [`wallet_provisioning/${uid}`]: { userId: uid, createdAt: Timestamp.now() },
  });
  let deleted = false;
  const auth = {
    async getUser() {
      return {
        uid,
        email: alias,
        disabled: false,
        providerData: [{ providerId: "password", uid: alias }],
      };
    },
    async deleteUser() {
      deleted = true;
    },
  };

  await assert.rejects(
    cancelUnprovisionedUserSignupCore({ uid, auth, firestore }),
    (error) => error.code === "failed-precondition",
  );
  assert.equal(deleted, false);
  assert.equal(
    firestore.documents.has(`student_auth_cancellations/${uid}`),
    false,
  );
});

test("User signup cancellation refuses custom claims and owned reservations", async () => {
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const authUser = (uid, customClaims = {}) => ({
    uid,
    email: alias,
    disabled: false,
    customClaims,
    providerData: [{ providerId: "password", uid: alias }],
  });

  let deleted = false;
  await assert.rejects(
    cancelUnprovisionedUserSignupCore({
      uid: "student_cancel_claims",
      auth: {
        async getUser() {
          return authUser("student_cancel_claims", {
            role: "authenticated",
            app_role: "student",
          });
        },
        async deleteUser() {
          deleted = true;
        },
      },
      firestore: new FakeFirestore(),
    }),
    (error) => error.code === "failed-precondition",
  );
  assert.equal(deleted, false);

  const uid = "student_cancel_reservation";
  const firestore = new FakeFirestore({
    "account_phone_reservations/reservation": {
      ownerUid: uid,
      role: "student",
      active: true,
    },
  });
  await assert.rejects(
    cancelUnprovisionedUserSignupCore({
      uid,
      auth: {
        async getUser() {
          return authUser(uid);
        },
        async deleteUser() {
          deleted = true;
        },
      },
      firestore,
    }),
    (error) => error.code === "failed-precondition",
  );
  assert.equal(deleted, false);
  assert.equal(
    firestore.documents.get(`student_auth_cancellations/${uid}`).state,
    "blocked_financial_resources",
  );
});

test("disabled signup blocks only new preparation while an existing alias can recover", async () => {
  const previous = process.env.USER_PHONE_SIGNUP_ENABLED;
  process.env.USER_PHONE_SIGNUP_ENABLED = "false";
  try {
    await assert.rejects(
      prepareUserPhoneAuthCore({
        data: { phone, mode: "sign_up", appBuildNumber: 127 },
        request: { rawRequest: { ip: "203.0.113.1", headers: {} } },
        secretValue: aliasSecret.toString("base64"),
        firestore: new FakeFirestore(),
        projectId,
      }),
      (error) => error.code === "unavailable" &&
        error.details?.reason === "USER_PHONE_SIGNUP_DISABLED",
    );

    const uid = "student_recovery_disabled";
    const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
    const authUser = {
      uid,
      email: alias,
      phoneNumber: phone,
      disabled: false,
      customClaims: {},
      providerData: [
        { providerId: "password", uid: alias },
        { providerId: "phone", uid: phone },
      ],
    };
    const auth = {
      async getUser(requestedUid) {
        assert.equal(requestedUid, uid);
        return authUser;
      },
      async setCustomUserClaims(requestedUid, claims) {
        assert.equal(requestedUid, uid);
        authUser.customClaims = claims;
      },
    };
    const firestore = new FakeFirestore();
    const resumed = await resumeUserPhoneSignupCore({
      uid,
      phone,
      secretValue: aliasSecret.toString("base64"),
      auth,
      firestore,
      projectId,
    });
    assert.equal(resumed.alreadyProvisioned, false);
    assert.ok(resumed.signupAttemptId);
    assert.ok(resumed.signupAttemptToken);

    const completed = await completeUserPhoneRegistrationCore({
      uid,
      data: {
        name: "Recovery Student",
        phone,
        signupAttemptId: resumed.signupAttemptId,
        signupAttemptToken: resumed.signupAttemptToken,
      },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore,
      projectId,
    });
    assert.equal(completed.status, "active");
    assert.equal(firestore.documents.get(`wallets/${uid}`).userId, uid);
  } finally {
    if (previous == null) delete process.env.USER_PHONE_SIGNUP_ENABLED;
    else process.env.USER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("registration retries a claims failure without duplicating account resources", async () => {
  const uid = "student_claim_retry";
  const attemptId = "attempt-claim-retry";
  const attemptToken = "claim-retry-token";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const secret = decodeHmacSecret(aliasSecret.toString("base64"));
  const firestore = new FakeFirestore({
    [`student_auth_signup_attempts/${attemptId}`]: {
      schemaVersion: 1,
      mode: "sign_up",
      state: "prepared",
      ownerUid: uid,
      aliasVersion: 1,
      phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
      aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
      tokenHash: hashAttemptToken(attemptToken),
      expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
    },
  });
  const authUser = {
    uid,
    email: alias,
    phoneNumber: phone,
    disabled: false,
    customClaims: {},
    providerData: [
      { providerId: "password", uid: alias },
      { providerId: "phone", uid: phone },
    ],
  };
  let claimsAttempts = 0;
  const auth = {
    async getUser() {
      return authUser;
    },
    async setCustomUserClaims(_uid, claims) {
      claimsAttempts += 1;
      if (claimsAttempts === 1) throw Object.assign(new Error("transient"), {
        code: "auth/internal-error",
      });
      authUser.customClaims = claims;
    },
  };
  const data = {
    name: "Retry Student",
    phone,
    signupAttemptId: attemptId,
    signupAttemptToken: attemptToken,
  };

  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid,
      data,
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore,
      projectId,
    }),
    (error) => error.code === "internal",
  );
  const walletAfterFailure = firestore.documents.get(`wallets/${uid}`);
  assert.equal(
    firestore.documents.get(`student_registration_operations/${uid}`).status,
    "failed",
  );
  assert.equal(firestore.documents.get(`users/${uid}`).claimsSync.state, "failed");

  const result = await completeUserPhoneRegistrationCore({
    uid,
    data,
    aliasSecretValue: aliasSecret.toString("base64"),
    reservationSecretValue: reservationSecret,
    auth,
    firestore,
    projectId,
  });
  assert.equal(result.status, "active");
  assert.equal(firestore.documents.get(`wallets/${uid}`), walletAfterFailure);
  assert.equal(firestore.documents.get(`users/${uid}`).claimsSync.state, "synced");
  assert.equal(claimsAttempts, 2);
});

test("registration rejects incompatible claims, cancellation state, and reservation role", async () => {
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const baseAuthUser = {
    uid: "student_conflict",
    email: alias,
    phoneNumber: phone,
    disabled: false,
    customClaims: {},
    providerData: [
      { providerId: "password", uid: alias },
      { providerId: "phone", uid: phone },
    ],
  };
  const auth = {
    async getUser() {
      return baseAuthUser;
    },
  };

  baseAuthUser.customClaims = { role: "authenticated", app_role: "rider" };
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid: baseAuthUser.uid,
      data: { name: "Conflict Student", phone, signupAttemptId: "x", signupAttemptToken: "y" },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore: new FakeFirestore(),
      projectId,
    }),
    (error) => error.code === "failed-precondition",
  );

  baseAuthUser.customClaims = {};
  const operation = {
    schemaVersion: 1,
    uid: baseAuthUser.uid,
    status: "claims_pending",
    source: "phone_password_sms_verified_mobile",
    alias,
    name: "Conflict Student",
    phone,
    phoneReservationId: accountPhoneReservationId(phone, reservationSecret),
  };
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid: baseAuthUser.uid,
      data: { name: operation.name, phone },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore: new FakeFirestore({
        [`student_registration_operations/${baseAuthUser.uid}`]: operation,
        [`student_auth_cancellations/${baseAuthUser.uid}`]: { state: "deleted" },
      }),
      projectId,
    }),
    (error) => error.code === "failed-precondition" &&
      /cancelled/i.test(error.message),
  );

  const secret = decodeHmacSecret(aliasSecret.toString("base64"));
  const attemptId = "attempt-role-conflict";
  const attemptToken = "role-conflict-token";
  const reservationId = accountPhoneReservationId(phone, reservationSecret);
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid: baseAuthUser.uid,
      data: {
        name: "Conflict Student",
        phone,
        signupAttemptId: attemptId,
        signupAttemptToken: attemptToken,
      },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth,
      firestore: new FakeFirestore({
        [`student_auth_signup_attempts/${attemptId}`]: {
          schemaVersion: 1,
          mode: "sign_up",
          state: "prepared",
          ownerUid: baseAuthUser.uid,
          aliasVersion: 1,
          phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
          aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
          tokenHash: hashAttemptToken(attemptToken),
          expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
        },
        [`account_phone_reservations/${reservationId}`]: {
          schemaVersion: 1,
          ownerUid: baseAuthUser.uid,
          role: "rider",
          active: true,
        },
      }),
      projectId,
    }),
    (error) => error.code === "failed-precondition",
  );
});

test("attempt schema and mode are validated before any User resource is created", async () => {
  const uid = "student_bad_attempt";
  const attemptId = "attempt-bad-schema";
  const attemptToken = "bad-schema-token";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const secret = decodeHmacSecret(aliasSecret.toString("base64"));
  const firestore = new FakeFirestore({
    [`student_auth_signup_attempts/${attemptId}`]: {
      schemaVersion: 99,
      mode: "password_recovery",
      state: "prepared",
      ownerUid: uid,
      aliasVersion: 1,
      phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
      aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
      tokenHash: hashAttemptToken(attemptToken),
      expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
    },
  });
  await assert.rejects(
    completeUserPhoneRegistrationCore({
      uid,
      data: {
        name: "Bad Attempt",
        phone,
        signupAttemptId: attemptId,
        signupAttemptToken: attemptToken,
      },
      aliasSecretValue: aliasSecret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth: {
        async getUser() {
          return {
            uid,
            email: alias,
            phoneNumber: phone,
            disabled: false,
            customClaims: {},
            providerData: [
              { providerId: "password", uid: alias },
              { providerId: "phone", uid: phone },
            ],
          };
        },
      },
      firestore,
      projectId,
    }),
    (error) => error.code === "failed-precondition",
  );
  assert.deepEqual([...firestore.documents.keys()], [
    `student_auth_signup_attempts/${attemptId}`,
  ]);
});

test("password recovery eligibility requires the complete verified User identity", async () => {
  const uid = "student_recovery_eligible";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const reservationId = accountPhoneReservationId(phone, reservationSecret);
  const firestore = new FakeFirestore({
    [`student_auth_identities/${uid}`]: {
      schemaVersion: 2,
      uid,
      identityType: "phone",
      primaryPhoneE164: phone,
      phoneReservationId: reservationId,
      verification: {
        status: "verified",
        method: "firebase_phone_auth",
        verifiedAt: Timestamp.fromMillis(Date.now() - 1_000),
      },
      credential: {
        strategy: "firebase_password_alias_with_linked_phone",
        alias,
        aliasVersion: 1,
      },
    },
    [`users/${uid}`]: { name: "Recovery User", phone, role: "student", deleted: false },
    [`student_registration_operations/${uid}`]: {
      schemaVersion: 1,
      uid,
      status: "active",
      source: "phone_password_sms_verified_mobile",
      alias,
      phone,
      phoneReservationId: reservationId,
    },
    [`account_phone_reservations/${reservationId}`]: {
      schemaVersion: 1,
      ownerUid: uid,
      role: "student",
      active: true,
    },
  });
  const authUser = {
    uid,
    email: alias,
    phoneNumber: phone,
    disabled: false,
    providerData: [
      { providerId: "password", uid: alias },
      { providerId: "phone", uid: phone },
    ],
  };
  const auth = {
    async getUserByEmail(requestedAlias) {
      assert.equal(requestedAlias, alias);
      return authUser;
    },
  };
  const request = { rawRequest: { ip: "203.0.113.9", headers: {} } };
  const result = await prepareUserPasswordRecoveryCore({
    data: { phone },
    request,
    secretValue: aliasSecret.toString("base64"),
    auth,
    firestore,
    projectId,
  });
  assert.deepEqual(result, { eligible: true });

  firestore.documents.get(`student_auth_identities/${uid}`).primaryPhoneE164 =
    "+2348099999999";
  await assert.rejects(
    prepareUserPasswordRecoveryCore({
      data: { phone },
      request,
      secretValue: aliasSecret.toString("base64"),
      auth,
      firestore,
      projectId,
    }),
    (error) => error.code === "failed-precondition" &&
      error.details?.reason === "USER_PHONE_RECOVERY_UNAVAILABLE",
  );

  firestore.documents.get(`student_auth_identities/${uid}`).primaryPhoneE164 =
    phone;
  firestore.documents.get(
    `account_phone_reservations/${reservationId}`,
  ).role = "rider";
  await assert.rejects(
    prepareUserPasswordRecoveryCore({
      data: { phone },
      request,
      secretValue: aliasSecret.toString("base64"),
      auth,
      firestore,
      projectId,
    }),
    (error) => error.code === "failed-precondition" &&
      error.details?.reason === "USER_PHONE_RECOVERY_UNAVAILABLE",
  );
});
