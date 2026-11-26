const test = require("node:test");
const assert = require("node:assert/strict");

const { Timestamp } = require("firebase-admin/firestore");

const {
  cancelUnprovisionedUserSignupCore,
  completeUserPhoneRegistrationCore,
  deriveUserAlias,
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

test("User phone registration creates every account resource and fails closed on a corrupt retry", async () => {
  const uid = "student_phone_1";
  const attemptId = "attempt-1";
  const attemptToken = "signed-attempt-token";
  const alias = deriveUserAlias({ phone, secret: aliasSecret, projectId });
  const aliasSecretValue = aliasSecret.toString("base64");
  const secret = decodeHmacSecret(aliasSecretValue);
  const firestore = new FakeFirestore({
    [`student_auth_signup_attempts/${attemptId}`]: {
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
