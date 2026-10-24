const test = require("node:test");
const assert = require("node:assert/strict");

const { Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const {
  completeDriverRegistrationCore,
  identityReservationId,
  normalizeDriverRegistrationInput,
  provisionDriverRegistration,
  reconcileDriverIdentityUpdate,
} = require("../src/driverRegistration");

function materializeValue(value) {
  if (value?.constructor?.name === "ServerTimestampTransform") return Timestamp.now();
  return value;
}

function cloneValue(value) {
  if (value instanceof Timestamp) return Timestamp.fromMillis(value.toMillis());
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, cloneValue(nested)]),
    );
  }
  return value;
}

function applyUpdate(target, update) {
  for (const [key, rawValue] of Object.entries(update)) {
    if (rawValue?.constructor?.name === "DeleteTransform") delete target[key];
    else target[key] = materializeValue(rawValue);
  }
}

class FakeSnapshot {
  constructor(id, value) {
    this.id = id;
    this._value = value;
  }
  get exists() { return this._value != null; }
  data() { return this._value == null ? undefined : cloneValue(this._value); }
}

class FakeDocumentReference {
  constructor(store, collectionName, id) {
    this.store = store;
    this.collectionName = collectionName;
    this.id = id;
  }
  key() { return `${this.collectionName}/${this.id}`; }
  async get() { return new FakeSnapshot(this.id, this.store.documents.get(this.key())); }
  async set(value, options) {
    const current = options?.merge ? cloneValue(this.store.documents.get(this.key()) ?? {}) : {};
    applyUpdate(current, value);
    this.store.documents.set(this.key(), current);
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
        const current = options?.merge ? cloneValue(working.get(ref.key()) ?? {}) : {};
        applyUpdate(current, value);
        working.set(ref.key(), current);
      },
      update: (ref, value) => {
        writeStarted = true;
        const current = cloneValue(working.get(ref.key()));
        if (current == null) throw new Error("missing document");
        applyUpdate(current, value);
        working.set(ref.key(), current);
      },
      delete: (ref) => {
        writeStarted = true;
        working.delete(ref.key());
      },
    };
    const result = await callback(transaction);
    this.documents = working;
    return result;
  }
}

const profile = {
  appRole: "rider",
  name: "Driver Dan",
  phone: "+2348000000000",
  plateNumber: "abc-123De",
};

function successfulAuth() {
  const claimWrites = [];
  return {
    claimWrites,
    async getUser(uid) { return { uid, disabled: false, customClaims: { existing: true } }; },
    async setCustomUserClaims(uid, claims) { claimWrites.push({ uid, claims }); },
  };
}

test("plate normalization trims without changing case", () => {
  const normalized = normalizeDriverRegistrationInput({
    name: " Driver Dan ",
    phone: "+234 800 000 0000",
    plateNumber: "  abc-123De  ",
  });
  assert.equal(normalized.plateNumber, "abc-123De");
  assert.notEqual(
    identityReservationId("plate", "abc-123De"),
    identityReservationId("plate", "ABC-123DE"),
  );
});

test("registration atomically creates profile, wallet and identity reservations", async () => {
  const firestore = new FakeFirestore();
  const auth = successfulAuth();
  const result = await completeDriverRegistrationCore({
    uid: "driver_1",
    profile,
    auth,
    firestore,
  });

  assert.equal(result.status, "active");
  assert.equal(result.appRole, "rider");
  assert.equal(firestore.documents.get("users/driver_1").plateNumber, "abc-123De");
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 0);
  assert.equal(firestore.documents.get("driver_registration_operations/driver_1").status, "active");
  assert.equal(auth.claimWrites.length, 1);
  assert.deepEqual(auth.claimWrites[0].claims, {
    existing: true,
    role: "authenticated",
    app_role: "rider",
  });
  const phoneId = identityReservationId("phone", profile.phone);
  const plateId = identityReservationId("plate", profile.plateNumber);
  assert.equal(
    firestore.documents.get(`driver_identity_reservations/${phoneId}`).ownerUid,
    "driver_1",
  );
  assert.equal(
    firestore.documents.get(`driver_identity_reservations/${plateId}`).ownerUid,
    "driver_1",
  );
});

test("registration reports every conflicting field without partial writes", async () => {
  const phoneId = identityReservationId("phone", profile.phone);
  const plateId = identityReservationId("plate", profile.plateNumber);
  const firestore = new FakeFirestore({
    [`driver_identity_reservations/${phoneId}`]: {
      type: "phone", ownerUid: "other_1", active: true,
    },
    [`driver_identity_reservations/${plateId}`]: {
      type: "plate", ownerUid: "other_2", active: true,
    },
  });

  await assert.rejects(
    provisionDriverRegistration({ uid: "driver_1", profile, firestore }),
    (error) =>
      error instanceof HttpsError &&
      error.code === "already-exists" &&
      error.details.reason === "DRIVER_IDENTITY_CONFLICT" &&
      error.details.fields.join(",") === "phone,plateNumber",
  );
  assert.equal(firestore.documents.has("users/driver_1"), false);
  assert.equal(firestore.documents.has("wallets/driver_1"), false);
});

test("retry is idempotent and preserves an existing wallet balance", async () => {
  const firestore = new FakeFirestore();
  const firstAuth = successfulAuth();
  await completeDriverRegistrationCore({ uid: "driver_1", profile, auth: firstAuth, firestore });
  firestore.documents.get("wallets/driver_1").availableBalance = 2500;

  const retryAuth = successfulAuth();
  const retry = await completeDriverRegistrationCore({
    uid: "driver_1",
    profile,
    auth: retryAuth,
    firestore,
  });
  assert.equal(retry.idempotent, true);
  assert.equal(firestore.documents.get("wallets/driver_1").availableBalance, 2500);
});

test("claim failure is recoverable without duplicating account resources", async () => {
  const firestore = new FakeFirestore();
  const failingAuth = successfulAuth();
  failingAuth.setCustomUserClaims = async () => {
    throw Object.assign(new Error("provider secret"), { code: "auth/internal-error" });
  };
  await assert.rejects(
    completeDriverRegistrationCore({ uid: "driver_1", profile, auth: failingAuth, firestore }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );
  const failed = firestore.documents.get("driver_registration_operations/driver_1");
  assert.equal(failed.status, "failed");
  assert.equal(failed.lastFailureCode, "auth/internal-error");
  assert.equal(JSON.stringify(failed).includes("provider secret"), false);

  const retry = await completeDriverRegistrationCore({
    uid: "driver_1",
    profile,
    auth: successfulAuth(),
    firestore,
  });
  assert.equal(retry.status, "active");
  assert.equal(firestore.documents.get("driver_registration_operations/driver_1").status, "active");
});

test("post-registration identity edits move reservations without changing plate case", async () => {
  const before = { role: "rider", phone: profile.phone, plateNumber: profile.plateNumber };
  const after = { role: "rider", phone: "+2348111111111", plateNumber: "new-Plate-9" };
  const oldPhoneId = identityReservationId("phone", before.phone);
  const oldPlateId = identityReservationId("plate", before.plateNumber);
  const firestore = new FakeFirestore({
    "users/driver_1": after,
    "driver_registration_operations/driver_1": {
      uid: "driver_1", status: "active", phoneReservationId: oldPhoneId, plateReservationId: oldPlateId,
    },
    [`driver_identity_reservations/${oldPhoneId}`]: { type: "phone", ownerUid: "driver_1", active: true },
    [`driver_identity_reservations/${oldPlateId}`]: { type: "plate", ownerUid: "driver_1", active: true },
  });
  const result = await reconcileDriverIdentityUpdate({ uid: "driver_1", before, after, firestore });
  assert.equal(result.action, "updated");
  const newPlateId = identityReservationId("plate", after.plateNumber);
  assert.equal(firestore.documents.has(`driver_identity_reservations/${oldPlateId}`), false);
  assert.equal(firestore.documents.get(`driver_identity_reservations/${newPlateId}`).ownerUid, "driver_1");
  assert.equal(firestore.documents.get("users/driver_1").plateNumber, "new-Plate-9");
});

test("post-registration conflicting edits are reverted", async () => {
  const before = { role: "rider", phone: profile.phone, plateNumber: profile.plateNumber };
  const after = { role: "rider", phone: "+2348222222222", plateNumber: "taken-plate" };
  const oldPhoneId = identityReservationId("phone", before.phone);
  const oldPlateId = identityReservationId("plate", before.plateNumber);
  const takenPlateId = identityReservationId("plate", after.plateNumber);
  const firestore = new FakeFirestore({
    "users/driver_1": after,
    "driver_registration_operations/driver_1": {
      uid: "driver_1", status: "active", phoneReservationId: oldPhoneId, plateReservationId: oldPlateId,
    },
    [`driver_identity_reservations/${oldPhoneId}`]: { type: "phone", ownerUid: "driver_1", active: true },
    [`driver_identity_reservations/${oldPlateId}`]: { type: "plate", ownerUid: "driver_1", active: true },
    [`driver_identity_reservations/${takenPlateId}`]: { type: "plate", ownerUid: "other", active: true },
  });
  const result = await reconcileDriverIdentityUpdate({ uid: "driver_1", before, after, firestore });
  assert.equal(result.action, "reverted");
  assert.deepEqual(
    firestore.documents.get("users/driver_1"),
    before,
  );
});
