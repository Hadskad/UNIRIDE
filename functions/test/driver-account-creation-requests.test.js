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
  provisionDriverProfileAndWallet,
} = require("../src/driverAccountCreationRequests");

function materializeValue(value) {
  if (value?.constructor?.name === "ServerTimestampTransform") {
    return Timestamp.now();
  }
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

  async get() {
    return new FakeSnapshot(this.id, this.store.documents.get(this.key()));
  }

  async set(value, options) {
    const current = options?.merge
      ? cloneValue(this.store.documents.get(this.key()) ?? {})
      : {};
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
    return {
      doc: (id) => new FakeDocumentReference(this, name, id),
    };
  }

  async runTransaction(callback) {
    const workingDocuments = new Map(
      [...this.documents.entries()].map(([key, value]) => [key, cloneValue(value)]),
    );
    let writeStarted = false;
    const transaction = {
      get: async (ref) => {
        if (writeStarted) throw new Error("transaction read after write");
        return new FakeSnapshot(ref.id, workingDocuments.get(ref.key()));
      },
      create: (ref, value) => {
        writeStarted = true;
        if (workingDocuments.has(ref.key())) throw new Error("already exists");
        const next = {};
        applyUpdate(next, value);
        workingDocuments.set(ref.key(), next);
      },
      set: (ref, value, options) => {
        writeStarted = true;
        const current = options?.merge
          ? cloneValue(workingDocuments.get(ref.key()) ?? {})
          : {};
        applyUpdate(current, value);
        workingDocuments.set(ref.key(), current);
      },
      update: (ref, value) => {
        writeStarted = true;
        const current = cloneValue(workingDocuments.get(ref.key()));
        if (current == null) throw new Error("missing document");
        applyUpdate(current, value);
        workingDocuments.set(ref.key(), current);
      },
    };
    const result = await callback(transaction);
    this.documents = workingDocuments;
    return result;
  }
}

const driverProfile = {
  appRole: "rider",
  name: "Driver Dan",
  phone: "+2348000000000",
  plateNumber: "ABC-123DE",
};

function pendingDriverRequest() {
  return {
    uid: "rider_1",
    email: "driver@example.com",
    name: driverProfile.name,
    phone: driverProfile.phone,
    plateNumber: driverProfile.plateNumber,
    status: "pending",
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(1000),
    approvalAttemptCount: 0,
  };
}

function successfulAuth() {
  const claimWrites = [];
  return {
    claimWrites,
    async getUser(uid) {
      return { uid, customClaims: { is_admin: false } };
    },
    async setCustomUserClaims(uid, claims) {
      claimWrites.push({ uid, claims });
    },
  };
}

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

test("approval atomically provisions a Driver profile and wallet and is idempotent", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
  });
  const auth = successfulAuth();
  const admin = { uid: "admin_1", email: "admin@example.com" };

  const first = await approveDriverAccountCreationRequestCore({
    requestId: "rider_1",
    admin,
    auth,
    firestore,
  });
  assert.equal(first.idempotent, false);
  assert.equal(first.request.status, "approved");
  assert.deepEqual(first.request.approvedBy, admin);
  assert.equal(auth.claimWrites.length, 1);
  assert.deepEqual(auth.claimWrites[0], {
    uid: "rider_1",
    claims: { is_admin: false, role: "authenticated", app_role: "rider" },
  });
  assert.deepEqual(
    {
      ...firestore.documents.get("users/rider_1"),
      createdAt: null,
      updatedAt: null,
      claimsSync: null,
    },
    {
      name: driverProfile.name,
      phone: driverProfile.phone,
      role: "rider",
      plateNumber: driverProfile.plateNumber,
      deleted: false,
      createdAt: null,
      updatedAt: null,
      claimsSync: null,
    },
  );
  const wallet = firestore.documents.get("wallets/rider_1");
  assert.deepEqual(
    {
      ...wallet,
      createdAt: null,
      updatedAt: null,
    },
    {
      userId: "rider_1",
      role: "rider",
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
      createdAt: null,
      updatedAt: null,
    },
  );

  const second = await approveDriverAccountCreationRequestCore({
    requestId: "rider_1",
    admin,
    auth,
    firestore,
  });
  assert.equal(second.idempotent, true);
  assert.equal(auth.claimWrites.length, 1);
});

test("claim failure preserves provisioning and retry reuses wallet values", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
  });
  const auth = successfulAuth();
  auth.setCustomUserClaims = async () => {
    const error = new Error("sensitive provider detail");
    error.code = "auth/internal-error";
    throw error;
  };

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth,
      firestore,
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
  assert.equal(firestore.documents.get("users/rider_1").role, "rider");
  const provisionedWallet = firestore.documents.get("wallets/rider_1");
  assert.equal(provisionedWallet.availableBalance, 0);

  provisionedWallet.availableBalance = 125000;
  const createdAt = provisionedWallet.createdAt;
  const retryAuth = successfulAuth();
  const retried = await approveDriverAccountCreationRequestCore({
    requestId: "rider_1",
    admin: { uid: "admin_1", email: "admin@example.com" },
    auth: retryAuth,
    firestore,
  });
  assert.equal(retried.request.status, "approved");
  assert.equal(firestore.documents.get("wallets/rider_1").availableBalance, 125000);
  assert.equal(
    firestore.documents.get("wallets/rider_1").createdAt.toMillis(),
    createdAt.toMillis(),
  );
});

test("invalid existing wallet blocks approval without creating a profile", async () => {
  const invalidWallet = {
    userId: "another_user",
    role: "rider",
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
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(1000),
  };
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
    "wallets/rider_1": invalidWallet,
  });

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth: successfulAuth(),
      firestore,
    }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );

  assert.equal(firestore.documents.has("users/rider_1"), false);
  assert.deepEqual(firestore.documents.get("wallets/rider_1"), invalidWallet);
  const stored = firestore.documents.get(
    "driver_account_creation_requests/rider_1",
  );
  assert.equal(stored.status, "pending");
  assert.equal(stored.approvalLease, undefined);
  assert.equal(stored.lastApprovalFailure.code, "failed-precondition");
});

test("incompatible existing profile does not leave a newly-created wallet", async () => {
  const studentProfile = {
    role: "student",
    name: "Existing Student",
    phone: "+2348000000000",
  };
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
    "users/rider_1": studentProfile,
  });

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth: successfulAuth(),
      firestore,
    }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );

  assert.deepEqual(firestore.documents.get("users/rider_1"), studentProfile);
  assert.equal(firestore.documents.has("wallets/rider_1"), false);
});

test("provisioning rejects a stale approval lease before writing", async () => {
  const request = pendingDriverRequest();
  request.approvalLease = { operationId: "current_operation" };
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": request,
  });
  const requestRef = firestore
    .collection("driver_account_creation_requests")
    .doc("rider_1");

  await assert.rejects(
    provisionDriverProfileAndWallet({
      requestRef,
      operationId: "stale_operation",
      firestore,
    }),
    (error) => error instanceof HttpsError && error.code === "aborted",
  );

  assert.equal(firestore.documents.has("users/rider_1"), false);
  assert.equal(firestore.documents.has("wallets/rider_1"), false);
});

test("a lease replaced after provisioning cannot finalize the account", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
  });
  const replacementOperationId = "replacement_operation";

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth: successfulAuth(),
      firestore,
      provisionAccount: async (input) => {
        const result = await provisionDriverProfileAndWallet(input);
        firestore.documents.get(
          "driver_account_creation_requests/rider_1",
        ).approvalLease.operationId = replacementOperationId;
        return result;
      },
    }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );

  const request = firestore.documents.get(
    "driver_account_creation_requests/rider_1",
  );
  assert.equal(request.status, "pending");
  assert.equal(request.approvalLease.operationId, replacementOperationId);
  assert.equal(request.lastApprovalFailure, undefined);
});

test("finalization revalidates the wallet after claims are synchronized", async () => {
  const firestore = new FakeFirestore({
    "driver_account_creation_requests/rider_1": pendingDriverRequest(),
  });

  await assert.rejects(
    approveDriverAccountCreationRequestCore({
      requestId: "rider_1",
      admin: { uid: "admin_1", email: "admin@example.com" },
      auth: successfulAuth(),
      firestore,
      syncClaims: async () => {
        firestore.documents.get("wallets/rider_1").currency = "USD";
      },
    }),
    (error) => error instanceof HttpsError && error.code === "internal",
  );

  const request = firestore.documents.get(
    "driver_account_creation_requests/rider_1",
  );
  assert.equal(request.status, "pending");
  assert.equal(request.approvalLease, undefined);
  assert.equal(request.lastApprovalFailure.code, "failed-precondition");
});
