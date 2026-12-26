const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

const { Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { accountPhoneReservationId } = require("../src/accountPhoneReservations");

const {
  assertValidSignupAttempt,
  cancelUnprovisionedDriverSignupCore,
  decodeHmacSecret,
  deriveDriverAlias,
  hashAttemptToken,
  isPasswordAliasUser,
  normalizeNigeriaPhoneNumber,
  prepareDriverPhoneAuthCore,
  prepareDriverPasswordRecoveryCore,
  resumeDriverPhoneSignupCore,
} = require("../src/driverPhoneAuth");

const secret = Buffer.alloc(32, 7);
const reservationSecret = Buffer.alloc(32, 17).toString("base64");

function authWithoutPhoneUser() {
  return {
    async getUserByPhoneNumber() {
      throw Object.assign(new Error("not found"), { code: "auth/user-not-found" });
    },
  };
}

test("only Driver setup recovery handlers accept the narrow phone session", () => {
  const source = readFileSync(require.resolve("../src/driverPhoneAuth"), "utf8");
  assert.equal(
    source.match(/requireDriverPhoneSignupSession\(request\)/g)?.length,
    2,
  );
  assert.match(
    source,
    /handleResumeDriverPhoneSignup[\s\S]*?const uid = requireDriverPhoneSignupSession\(request\)/,
  );
  assert.match(
    source,
    /handleCancelUnprovisionedDriverSignup[\s\S]*?const uid = requireDriverPhoneSignupSession\(request\)/,
  );
});

test("Nigerian driver phones normalize to one E.164 identity", () => {
  for (const value of [
    "0801 234 5678",
    "0801-234-5678",
    "2348012345678",
    "+2348012345678",
  ]) {
    assert.equal(normalizeNigeriaPhoneNumber(value), "+2348012345678");
  }
});

test("phone normalization rejects non-Nigerian and malformed values", () => {
  for (const value of ["", "+15551234567", "+2346012345678", "0801234567", "text"] ) {
    assert.throws(
      () => normalizeNigeriaPhoneNumber(value),
      (error) => error instanceof HttpsError && error.code === "invalid-argument",
    );
  }
});

test("opaque aliases are deterministic, environment-bound, and do not contain the phone", () => {
  const first = deriveDriverAlias({
    phone: "08012345678",
    secret,
    projectId: "uniride-staging",
  });
  const repeated = deriveDriverAlias({
    phone: "+2348012345678",
    secret,
    projectId: "uniride-staging",
  });
  const production = deriveDriverAlias({
    phone: "+2348012345678",
    secret,
    projectId: "uniride-production",
  });

  assert.equal(first, repeated);
  assert.notEqual(first, production);
  assert.match(first, /^driver-v1-[A-Za-z0-9_-]{43}@uniride-staging\.firebaseapp\.com$/);
  assert.equal(first.includes("2348012345678"), false);
});

test("alias HMAC secret requires strict base64 with at least 256 bits", () => {
  assert.deepEqual(decodeHmacSecret(secret.toString("base64")), secret);
  assert.throws(() => decodeHmacSecret("not base64 !!!"), /standard base64/);
  assert.throws(() => decodeHmacSecret(Buffer.alloc(16).toString("base64")), /at least 32 bytes/);
});

test("password alias validation requires the exact active Firebase account", () => {
  const alias = deriveDriverAlias({
    phone: "+2348012345678",
    secret,
    projectId: "uniride-staging",
  });
  assert.equal(isPasswordAliasUser({
    email: alias.toUpperCase(),
    disabled: false,
    providerData: [{ providerId: "password" }],
  }, alias), true);
  assert.equal(isPasswordAliasUser({
    email: alias,
    disabled: true,
    providerData: [{ providerId: "password" }],
  }, alias), false);
  assert.equal(isPasswordAliasUser({
    email: alias,
    disabled: false,
    providerData: [{ providerId: "phone" }],
  }, alias), false);
});

test("signup attempts are bound to owner, token, fingerprints, version, state, and expiry", () => {
  const nowMs = Date.now();
  const credential = {
    aliasVersion: 1,
    phoneFingerprint: "phone-fingerprint",
    aliasFingerprint: "alias-fingerprint",
    signupAttemptTokenHash: hashAttemptToken("token"),
  };
  const valid = {
    state: "prepared",
    ownerUid: "driver_1",
    aliasVersion: 1,
    phoneFingerprint: credential.phoneFingerprint,
    aliasFingerprint: credential.aliasFingerprint,
    tokenHash: credential.signupAttemptTokenHash,
    expiresAt: Timestamp.fromMillis(nowMs + 60_000),
  };
  const snapshot = (value) => ({ exists: true, data: () => value });

  assert.equal(
    assertValidSignupAttempt({ snapshot: snapshot(valid), credential, uid: "driver_1", nowMs }),
    valid,
  );
  for (const invalid of [
    { ...valid, ownerUid: "driver_2" },
    { ...valid, tokenHash: hashAttemptToken("wrong") },
    { ...valid, phoneFingerprint: "wrong" },
    { ...valid, aliasVersion: 2 },
    { ...valid, state: "consumed" },
    { ...valid, expiresAt: Timestamp.fromMillis(nowMs) },
  ]) {
    assert.throws(
      () => assertValidSignupAttempt({
        snapshot: snapshot(invalid),
        credential,
        uid: "driver_1",
        nowMs,
      }),
      (error) => error instanceof HttpsError && error.code === "failed-precondition",
    );
  }
});

function rateLimitFirestore() {
  const documents = new Map();
  const documentRef = (collection, id) => ({
    collection,
    id,
    key: `${collection}/${id}`,
    async create(value) {
      if (documents.has(this.key)) throw new Error("already exists");
      documents.set(this.key, value);
    },
    async get() {
      const value = documents.get(this.key);
      return { exists: value != null, data: () => value };
    },
  });
  return {
    documents,
    collection(name) {
      return { doc: (id) => documentRef(name, id) };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          const value = documents.get(ref.key);
          return { exists: value != null, data: () => value };
        },
        set(ref, value) {
          documents.set(ref.key, value);
        },
      });
    },
  };
}

test("signup preparation is feature-gated and rate-limited after account preflight", async () => {
  const previous = process.env.DRIVER_PHONE_SIGNUP_ENABLED;
  const firestore = rateLimitFirestore();
  const input = {
    data: { phone: "+2348012345678", mode: "sign_up", appBuildNumber: 126 },
    request: { rawRequest: { ip: "203.0.113.10", headers: {} }, app: null },
    secretValue: secret.toString("base64"),
    reservationSecretValue: reservationSecret,
    auth: authWithoutPhoneUser(),
    firestore,
    now: () => 1_770_000_000_000,
    projectId: "demo-uniride",
  };
  try {
    process.env.DRIVER_PHONE_SIGNUP_ENABLED = "false";
    await assert.rejects(
      prepareDriverPhoneAuthCore(input),
      (error) =>
        error instanceof HttpsError &&
        error.code === "unavailable" &&
        error.details.reason === "DRIVER_PHONE_SIGNUP_DISABLED",
    );

    process.env.DRIVER_PHONE_SIGNUP_ENABLED = "true";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await prepareDriverPhoneAuthCore(input);
      assert.match(result.internalAlias, /^driver-v1-/);
      assert.ok(result.signupAttemptId);
      assert.ok(result.signupAttemptToken);
      assert.equal(JSON.stringify(result).includes("+2348012345678"), false);
    }
    await assert.rejects(
      prepareDriverPhoneAuthCore(input),
      (error) => error instanceof HttpsError && error.code === "resource-exhausted",
    );
  } finally {
    if (previous == null) delete process.env.DRIVER_PHONE_SIGNUP_ENABLED;
    else process.env.DRIVER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("Driver signup rejects another account's phone before creating an SMS attempt", async () => {
  const previous = process.env.DRIVER_PHONE_SIGNUP_ENABLED;
  const firestore = rateLimitFirestore();
  try {
    process.env.DRIVER_PHONE_SIGNUP_ENABLED = "true";
    await assert.rejects(
      prepareDriverPhoneAuthCore({
        data: { phone: "+2348012345678", mode: "sign_up", appBuildNumber: 126 },
        request: { rawRequest: { ip: "203.0.113.11", headers: {} }, app: null },
        secretValue: secret.toString("base64"),
        reservationSecretValue: reservationSecret,
        auth: {
          async getUserByPhoneNumber() {
            return {
              uid: "student_1",
              email: "student@example.com",
              disabled: false,
              providerData: [{ providerId: "password" }, { providerId: "phone" }],
            };
          },
        },
        firestore,
        now: () => 1_770_000_000_000,
        projectId: "demo-uniride",
      }),
      (error) =>
        error instanceof HttpsError &&
        error.code === "already-exists" &&
        error.details?.reason === "PHONE_ACCOUNT_CONFLICT",
    );
    assert.equal(
      [...firestore.documents.keys()].some((key) =>
        key.startsWith("driver_auth_signup_attempts/"),
      ),
      false,
    );
  } finally {
    if (previous == null) delete process.env.DRIVER_PHONE_SIGNUP_ENABLED;
    else process.env.DRIVER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("Driver signup rejects an active global phone reservation before SMS", async () => {
  const previous = process.env.DRIVER_PHONE_SIGNUP_ENABLED;
  const firestore = rateLimitFirestore();
  const phone = "+2348012345678";
  const reservationId = accountPhoneReservationId(phone, reservationSecret);
  firestore.documents.set(`account_phone_reservations/${reservationId}`, {
    schemaVersion: 1,
    ownerUid: "student_without_auth_phone",
    role: "student",
    active: true,
  });
  try {
    process.env.DRIVER_PHONE_SIGNUP_ENABLED = "true";
    await assert.rejects(
      prepareDriverPhoneAuthCore({
        data: { phone, mode: "sign_up", appBuildNumber: 126 },
        request: { rawRequest: { ip: "203.0.113.13", headers: {} }, app: null },
        secretValue: secret.toString("base64"),
        reservationSecretValue: reservationSecret,
        auth: authWithoutPhoneUser(),
        firestore,
        now: () => 1_770_000_000_000,
        projectId: "demo-uniride",
      }),
      (error) => error?.code === "already-exists" &&
        error.details?.reason === "PHONE_ACCOUNT_CONFLICT",
    );
  } finally {
    if (previous == null) delete process.env.DRIVER_PHONE_SIGNUP_ENABLED;
    else process.env.DRIVER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("Driver signup preserves recovery for its matching incomplete password alias", async () => {
  const previous = process.env.DRIVER_PHONE_SIGNUP_ENABLED;
  const firestore = rateLimitFirestore();
  const projectId = "demo-uniride";
  const phone = "+2348012345678";
  const alias = deriveDriverAlias({ phone, secret, projectId });
  try {
    process.env.DRIVER_PHONE_SIGNUP_ENABLED = "true";
    const result = await prepareDriverPhoneAuthCore({
      data: { phone, mode: "sign_up", appBuildNumber: 126 },
      request: { rawRequest: { ip: "203.0.113.12", headers: {} }, app: null },
      secretValue: secret.toString("base64"),
      reservationSecretValue: reservationSecret,
      auth: {
        async getUserByPhoneNumber() {
          return {
            uid: "driver_incomplete",
            email: alias,
            disabled: false,
            providerData: [{ providerId: "password" }, { providerId: "phone" }],
          };
        },
      },
      firestore,
      now: () => 1_770_000_000_000,
      projectId,
    });
    assert.ok(result.signupAttemptId);
    assert.ok(result.signupAttemptToken);
  } finally {
    if (previous == null) delete process.env.DRIVER_PHONE_SIGNUP_ENABLED;
    else process.env.DRIVER_PHONE_SIGNUP_ENABLED = previous;
  }
});

test("signup recovery retries a provisioned operation so claims and status can finalize", async () => {
  const projectId = "demo-uniride";
  const alias = deriveDriverAlias({
    phone: "+2348012345678",
    secret,
    projectId,
  });
  const documents = new Map([
    ["users/driver_1", { role: "rider" }],
    ["driver_registration_operations/driver_1", { status: "failed" }],
  ]);
  const firestore = {
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              const value = documents.get(`${name}/${id}`);
              return { exists: value != null, data: () => value };
            },
          };
        },
      };
    },
  };
  const auth = {
    async getUser() {
      return {
        email: alias,
        disabled: false,
        providerData: [{ providerId: "password" }],
      };
    },
  };

  assert.deepEqual(await resumeDriverPhoneSignupCore({
    uid: "driver_1",
    phone: "+2348012345678",
    secretValue: secret.toString("base64"),
    auth,
    firestore,
    projectId,
  }), {
    alreadyProvisioned: false,
    registrationRetryRequired: true,
    aliasVersion: 1,
  });
});

test("password recovery admits only an active schema-v2 linked-phone Driver", async () => {
  const phone = "+2348012345678";
  const projectId = "demo-uniride";
  const alias = deriveDriverAlias({ phone, secret, projectId });
  const firestore = rateLimitFirestore();
  firestore.documents.set("driver_auth_identities/driver_1", {
    schemaVersion: 2,
    uid: "driver_1",
    identityType: "phone",
    primaryPhoneE164: phone,
    verification: {
      status: "verified",
      method: "firebase_phone_auth",
      verifiedAt: Timestamp.fromMillis(1_769_999_000_000),
    },
    credential: {
      strategy: "firebase_password_alias_with_linked_phone",
      alias,
      aliasVersion: 1,
    },
  });
  firestore.documents.set("users/driver_1", {
    role: "rider",
    phone,
    deleted: false,
  });
  firestore.documents.set("driver_registration_operations/driver_1", {
    status: "active",
  });
  const auth = {
    async getUserByEmail(email) {
      assert.equal(email, alias);
      return {
        uid: "driver_1",
        email: alias,
        phoneNumber: phone,
        disabled: false,
        providerData: [
          { providerId: "password" },
          { providerId: "phone", uid: phone },
        ],
      };
    },
  };
  const input = {
    data: { phone },
    request: { rawRequest: { ip: "203.0.113.20", headers: {} }, app: null },
    secretValue: secret.toString("base64"),
    auth,
    firestore,
    now: () => 1_770_000_000_000,
    projectId,
  };

  assert.deepEqual(await prepareDriverPasswordRecoveryCore(input), { eligible: true });
  firestore.documents.set("driver_auth_identities/driver_1", {
    schemaVersion: 1,
    identityType: "phone",
    primaryPhoneE164: phone,
    verification: { status: "unverified" },
  });
  await assert.rejects(
    prepareDriverPasswordRecoveryCore(input),
    (error) =>
      error instanceof HttpsError &&
      error.code === "failed-precondition" &&
      error.details.reason === "DRIVER_PHONE_RECOVERY_UNAVAILABLE",
  );
});

function cancellationFirestore({ directDocuments = {}, queryHasResource = false } = {}) {
  const documents = new Map(Object.entries(directDocuments));
  const ref = (collection, id) => ({ collection, id, key: `${collection}/${id}` });
  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          const document = ref(name, id);
          return {
            ...document,
            async set(value, options) {
              const current = options?.merge ? documents.get(document.key) ?? {} : {};
              documents.set(document.key, { ...current, ...value });
            },
          };
        },
        where() {
          return {
            limit() {
              return {
                async get() {
                  return { empty: !queryHasResource };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(document) {
          const value = documents.get(document.key);
          return { exists: value != null, data: () => value };
        },
        set(document, value, options) {
          const current = options?.merge ? documents.get(document.key) ?? {} : {};
          documents.set(document.key, { ...current, ...value });
        },
      });
    },
  };
}

function aliasAuth({ deleted = [] } = {}) {
  return {
    async getUser(uid) {
      return {
        uid,
        email: "driver-v1-opaque@demo.firebaseapp.com",
        disabled: false,
        providerData: [{ providerId: "password" }],
      };
    },
    async deleteUser(uid) {
      deleted.push(uid);
    },
  };
}

test("unprovisioned cancellation refuses any direct account resource", async () => {
  const deleted = [];
  const firestore = cancellationFirestore({
    directDocuments: { "wallets/driver_1": { availableBalance: 0 } },
  });
  await assert.rejects(
    cancelUnprovisionedDriverSignupCore({
      uid: "driver_1",
      auth: aliasAuth({ deleted }),
      firestore,
    }),
    (error) => error instanceof HttpsError && error.code === "failed-precondition",
  );
  assert.deepEqual(deleted, []);
});

test("unprovisioned cancellation refuses queried financial resources", async () => {
  const deleted = [];
  const firestore = cancellationFirestore({ queryHasResource: true });
  await assert.rejects(
    cancelUnprovisionedDriverSignupCore({
      uid: "driver_1",
      auth: aliasAuth({ deleted }),
      firestore,
    }),
    (error) => error instanceof HttpsError && error.code === "failed-precondition",
  );
  assert.deepEqual(deleted, []);
  assert.equal(
    firestore.documents.get("driver_auth_cancellations/driver_1").state,
    "blocked_financial_resources",
  );
});

test("unprovisioned cancellation fences registration before deleting Auth", async () => {
  const deleted = [];
  const firestore = cancellationFirestore();
  assert.deepEqual(await cancelUnprovisionedDriverSignupCore({
    uid: "driver_1",
    auth: aliasAuth({ deleted }),
    firestore,
  }), { ok: true });
  assert.deepEqual(deleted, ["driver_1"]);
  assert.equal(
    firestore.documents.get("driver_auth_cancellations/driver_1").state,
    "deleted",
  );
});
