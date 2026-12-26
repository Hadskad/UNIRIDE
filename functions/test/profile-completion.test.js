const test = require("node:test");
const assert = require("node:assert/strict");

const { Timestamp } = require("firebase-admin/firestore");

const { persistUserProfile } = require("../src/profileCompletion");
const { accountPhoneReservationId } = require("../src/accountPhoneReservations");

function cloneValue(value) {
  if (value instanceof Timestamp) return Timestamp.fromMillis(value.toMillis());
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneValue(nested)]),
    );
  }
  return value;
}

function materializeValue(value) {
  if (value?.constructor?.name === "ServerTimestampTransform") {
    return Timestamp.now();
  }
  return cloneValue(value);
}

function applyUpdate(target, update) {
  for (const [key, value] of Object.entries(update)) {
    target[key] = materializeValue(value);
  }
}

class FakeSnapshot {
  constructor(id, value) {
    this.id = id;
    this._value = value;
  }

  get exists() {
    return this._value != null;
  }

  data() {
    return this._value == null ? undefined : cloneValue(this._value);
  }
}

class FakeDocumentReference {
  constructor(store, collectionName, id) {
    this.store = store;
    this.collectionName = collectionName;
    this.id = id;
  }

  key() {
    return `${this.collectionName}/${this.id}`;
  }
}

class FakeFirestore {
  constructor(seed = {}) {
    this.documents = new Map(
      Object.entries(seed).map(([key, value]) => [key, cloneValue(value)]),
    );
  }

  collection(name) {
    return { doc: (id) => new FakeDocumentReference(this, name, id) };
  }

  async runTransaction(callback) {
    const working = new Map(
      [...this.documents.entries()].map(([key, value]) => [key, cloneValue(value)]),
    );
    let writeStarted = false;
    const transaction = {
      get: async (ref) => {
        if (writeStarted) throw new Error("transaction read after write");
        return new FakeSnapshot(ref.id, working.get(ref.key()));
      },
      create: (ref, value) => {
        writeStarted = true;
        if (working.has(ref.key())) throw new Error("already exists");
        const next = {};
        applyUpdate(next, value);
        working.set(ref.key(), next);
      },
      set: (ref, value, options) => {
        writeStarted = true;
        const next = options?.merge
          ? cloneValue(working.get(ref.key()) ?? {})
          : {};
        applyUpdate(next, value);
        working.set(ref.key(), next);
      },
    };
    const result = await callback(transaction);
    this.documents = working;
    return result;
  }
}

const studentProfile = {
  appRole: "student",
  name: "Ada Student",
  phone: "+2348000000000",
  plateNumber: null,
};

function canonicalWallet(uid, overrides = {}) {
  const timestamp = Timestamp.now();
  return {
    userId: uid,
    role: "student",
    currency: "NGN",
    availableBalance: 0,
    pendingBalance: 0,
    pendingWithdrawalBalance: 0,
    activeWithdrawalId: null,
    activeWithdrawalStartedAt: null,
    withdrawalConcurrencyVersion: 2,
    totalDeposited: 0,
    totalDepositFees: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

test("Student profile completion atomically creates the canonical wallet", async () => {
  const firestore = new FakeFirestore();

  await persistUserProfile({
    uid: "student_1",
    profile: studentProfile,
    firestore,
  });

  const profile = firestore.documents.get("users/student_1");
  const wallet = firestore.documents.get("wallets/student_1");
  assert.equal(profile.role, "student");
  assert.equal(profile.name, "Ada Student");
  assert.equal(wallet.userId, "student_1");
  assert.equal(wallet.role, "student");
  assert.equal(wallet.currency, "NGN");
  assert.equal(wallet.availableBalance, 0);
  assert.equal(wallet.withdrawalConcurrencyVersion, 2);
  assert.ok(wallet.createdAt instanceof Timestamp);
});

test("Student profile completion is idempotent and preserves wallet funds", async () => {
  const existingWallet = canonicalWallet("student_2", {
    availableBalance: 750,
    totalDeposited: 750,
  });
  const firestore = new FakeFirestore({
    "users/student_2": {
      role: "student",
      name: "Old Name",
      createdAt: Timestamp.now(),
    },
    "wallets/student_2": existingWallet,
  });

  await persistUserProfile({
    uid: "student_2",
    profile: studentProfile,
    firestore,
  });

  assert.equal(
    firestore.documents.get("wallets/student_2").availableBalance,
    750,
  );
  assert.equal(firestore.documents.get("users/student_2").name, "Ada Student");
});

test("Student profile completion rejects a mismatched wallet without partial writes", async () => {
  const firestore = new FakeFirestore({
    "users/student_3": { role: "student", name: "Original Name" },
    "wallets/student_3": canonicalWallet("different_user"),
  });

  await assert.rejects(
    persistUserProfile({
      uid: "student_3",
      profile: studentProfile,
      firestore,
    }),
    (error) =>
      error.code === "failed-precondition" &&
      error.provisioningReason === "owner_mismatch",
  );

  assert.equal(firestore.documents.get("users/student_3").name, "Original Name");
  assert.equal(
    firestore.documents.get("wallets/student_3").userId,
    "different_user",
  );
});

test("verified email Student provision atomically reserves contact phone and retries safely", async () => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  const reservationId = accountPhoneReservationId(studentProfile.phone, secret);
  const firestore = new FakeFirestore();
  await persistUserProfile({
    uid: "email_student", profile: studentProfile, emailSignup: true,
    reservationSecretValue: secret, firestore,
  });
  assert.equal(firestore.documents.get("users/email_student").signupMethod, "email_password");
  assert.equal(firestore.documents.get("users/email_student").contactPhoneVerified, false);
  assert.equal(firestore.documents.get(`account_phone_reservations/${reservationId}`).ownerUid, "email_student");
  await persistUserProfile({
    uid: "email_student", profile: studentProfile, emailSignup: true,
    reservationSecretValue: secret, firestore,
  });
  assert.equal(firestore.documents.get("wallets/email_student").availableBalance, 0);
  await assert.rejects(persistUserProfile({
    uid: "another_email_student", profile: studentProfile, emailSignup: true,
    reservationSecretValue: secret, firestore,
  }), (error) => error.code === "already-exists");
  assert.equal(firestore.documents.has("wallets/another_email_student"), false);
});
