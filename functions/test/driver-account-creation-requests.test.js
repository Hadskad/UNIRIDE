const test = require("node:test");
const assert = require("node:assert/strict");

const { Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const {
  approveDriverAccountCreationRequestCore,
  createDriverAccountCreationRequest,
  handleListDriverAccountCreationRequests,
  handleSubmitDriverAccountCreationRequest,
  isCompleteRiderProfile,
  normalizeDriverRequestInput,
} = require("../src/driverAccountCreationRequests");

function materializeValue(value) {
  if (value?.constructor?.name === "ServerTimestampTransform") {
    return Timestamp.now();
  }
  return value;
}

function applyUpdate(target, update) {
  for (const [key, rawValue] of Object.entries(update)) {
    if (rawValue?.constructor?.name === "DeleteTransform") {
      delete target[key];
    } else {
      target[key] = materializeValue(rawValue);
    }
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
    return this._value == null ? undefined : structuredClone(this._value);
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

  async get() {
    return new FakeSnapshot(this.id, this.store.documents.get(this.key()));
  }
}

class FakeFirestore {
  constructor(seed = {}) {
    this.documents = new Map(Object.entries(structuredClone(seed)));
  }

  collection(name) {
    return {
      doc: (id) => new FakeDocumentReference(this, name, id),
    };
  }

  async runTransaction(callback) {
    const transaction = {
      get: (ref) => ref.get(),
      create: (ref, value) => {
        if (this.documents.has(ref.key())) throw new Error("already exists");
        const next = {};
        applyUpdate(next, value);
        this.documents.set(ref.key(), next);
      },
      set: (ref, value, options) => {
        const current = options?.merge
          ? structuredClone(this.documents.get(ref.key()) ?? {})
          : {};
        applyUpdate(current, value);
        this.documents.set(ref.key(), current);
      },
      update: (ref, value) => {
        const current = structuredClone(this.documents.get(ref.key()));
        if (current == null) throw new Error("missing document");
        applyUpdate(current, value);
        this.documents.set(ref.key(), current);
      },
    };
    return callback(transaction);
  }
}

const driverProfile = {
  appRole: "rider",
  name: "Driver Dan",
  phone: "+2348000000000",
  plateNumber: "ABC-123DE",
};

test("workflow callables require the expected Firebase authorization", async () => {
  await assert.rejects(
    handleSubmitDriverAccountCreationRequest({ auth: null, data: {} }),
    (error) => error instanceof HttpsError && error.code === "unauthenticated",
  );
  await assert.rejects(
    handleListDriverAccountCreationRequests({
      auth: { uid: "user_1", token: {} },
      data: {},
    }),
    (error) => error instanceof HttpsError && error.code === "permission-denied",
  );
});

test("normalizes a Driver request using the authenticated phone", () => {
  assert.deepEqual(
    normalizeDriverRequestInput(
      {
        name: " Driver Dan ",
        phone: "+2348000000001",
        plateNumber: "abc-123de",
      },
      { phone_number: "+2348000000000" },
    ),
    driverProfile,
  );
});

test("recognizes only complete existing rider profiles as grandfathered", () => {
  assert.equal(isCompleteRiderProfile("rider_1", driverProfile), false);
  assert.equal(
    isCompleteRiderProfile("rider_1", {
      role: "rider",
      name: driverProfile.name,
      phone: driverProfile.phone,
      plateNumber: driverProfile.plateNumber,
    }),
    true,
  );
  assert.equal(
    isCompleteRiderProfile("rider_1", {
      role: "rider",
      name: driverProfile.name,
      phone: driverProfile.phone,
    }),
    false,
  );
});

test("submission derives email server-side and is immutable on retry", async () => {
  const firestore = new FakeFirestore();
  const auth = {
    async getUser(uid) {
      assert.equal(uid, "rider_1");
      return { email: "driver@example.com" };
    },
  };

  const first = await createDriverAccountCreationRequest({
    uid: "rider_1",
    profile: driverProfile,
    auth,
    firestore,
  });
  assert.equal(first.idempotent, false);
  assert.equal(first.request.email, "driver@example.com");
  assert.equal(first.request.status, "pending");

  const second = await createDriverAccountCreationRequest({
    uid: "rider_1",
    profile: { ...driverProfile, name: "Changed Name" },
    auth,
    firestore,
  });
  assert.equal(second.idempotent, true);
  assert.equal(second.request.name, "Driver Dan");
});

test("submission rejects an account with an existing student role", async () => {
  const firestore = new FakeFirestore({
    "users/rider_1": {
      role: "student",
      name: "Student",
      phone: "+2348000000000",
    },
  });

  await assert.rejects(
    createDriverAccountCreationRequest({
      uid: "rider_1",
      profile: driverProfile,
      auth: { async getUser() { return { email: "driver@example.com" }; } },
      firestore,
    }),
    (error) =>
      error instanceof HttpsError && error.code === "failed-precondition",
  );
});

test("approval uses stored data and is idempotent", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": {
      uid: "rider_1",
      email: "driver@example.com",
      name: driverProfile.name,
      phone: driverProfile.phone,
      plateNumber: driverProfile.plateNumber,
      status: "pending",
      createdAt: Timestamp.fromMillis(1000),
      updatedAt: Timestamp.fromMillis(1000),
      approvalAttemptCount: 0,
    },
  });
  const completed = [];
  const completeProfile = async (input) => completed.push(input);
  const admin = { uid: "admin_1", email: "admin@example.com" };

  const first = await approveDriverAccountCreationRequestCore({
    requestId: "rider_1",
    admin,
    auth: {},
    firestore,
    completeProfile,
  });
  assert.equal(first.idempotent, false);
  assert.equal(first.request.status, "approved");
  assert.deepEqual(first.request.approvedBy, admin);
  assert.equal(completed.length, 1);
  assert.deepEqual(completed[0].profile, driverProfile);

  const second = await approveDriverAccountCreationRequestCore({
    requestId: "rider_1",
    admin,
    auth: {},
    firestore,
    completeProfile,
  });
  assert.equal(second.idempotent, true);
  assert.equal(completed.length, 1);
});

test("failed approval clears its lease and records a retryable failure", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": {
      uid: "rider_1",
      email: "driver@example.com",
      name: driverProfile.name,
      phone: driverProfile.phone,
      plateNumber: driverProfile.plateNumber,
      status: "pending",
      createdAt: Timestamp.fromMillis(1000),
      updatedAt: Timestamp.fromMillis(1000),
      approvalAttemptCount: 0,
    },
  });

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth: {},
      firestore,
      completeProfile: async () => {
        const error = new Error("sensitive provider detail");
        error.code = "auth/internal-error";
        throw error;
      },
    }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );

  const stored = firestore.documents.get(
    "driver_account_creation_requests/rider_1",
  );
  assert.equal(stored.status, "pending");
  assert.equal(stored.approvalLease, undefined);
  assert.equal(stored.lastApprovalFailure.code, "auth/internal-error");
  assert.equal(JSON.stringify(stored).includes("sensitive provider detail"), false);
});
