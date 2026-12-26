const { signedWallet } = require("../test-support/wallet-fixtures.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");

const { deleteAccount } = require("../accountController");
const {
  FractionalRemainderConsentRequiredError,
  WalletAccountNotEmptyError,
  createAccountDeletionStore,
} = require("../accountDeletionStore");
const {
  createAccountDeletionService,
  isAuthUserMissing,
  retryDelayMs,
} = require("../services/accountDeletionService");
const { invokeHandler } = require("../test-support/helpers");
const { createHash } = require("crypto");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE,
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  AccountDeletionCancelledFundsReceivedError,
} = require("../accountDeletionPolicy");

test("account deletion saga completes every idempotent cleanup step in order", async () => {
  const steps = [];
  const accountDeletions = {
    get: async () => ({ status: "processing", attemptCount: 0 }),
    disablePaymentProfile: async () => steps.push("profile"),
    markStep: async (_uid, step) => steps.push(step),
    deleteBankAccounts: async () => steps.push("banks"),
    deleteWalletSecurity: async () => steps.push("security"),
    releaseDriverIdentityReservations: async () => steps.push("identities"),
    anonymizeUser: async () => steps.push("profile_anonymized"),
    markCompleted: async () => steps.push("completed"),
    scheduleRetry: async () => { throw new Error("unexpected retry"); },
  };
  const service = createAccountDeletionService({
    accountDeletions,
    fcmTokens: { deleteAllForUid: async () => steps.push("tokens") },
    auth: { deleteUser: async () => steps.push("auth") },
  });
  assert.deepEqual(await service.run("user_1"), { status: "completed", idempotent: false });
  assert.deepEqual(steps, [
    "profile",
    "payment_profile_disabled",
    "banks",
    "bank_accounts_deleted",
    "tokens",
    "notification_tokens_deleted",
    "security",
    "wallet_security_deleted",
    "auth",
    "authentication_deleted",
    "identities",
    "driver_identity_released",
    "profile_anonymized",
    "completed",
  ]);
});

test("missing Auth user is treated as successful deletion recovery", async () => {
  const accountDeletions = {
    get: async () => ({ status: "processing", attemptCount: 0 }),
    disablePaymentProfile: async () => {},
    markStep: async () => {},
    deleteBankAccounts: async () => {},
    deleteWalletSecurity: async () => {},
    releaseDriverIdentityReservations: async () => {},
    anonymizeUser: async () => {},
    markCompleted: async () => {},
    scheduleRetry: async () => {},
  };
  const service = createAccountDeletionService({
    accountDeletions,
    fcmTokens: { deleteAllForUid: async () => {} },
    auth: { deleteUser: async () => { const error = new Error("gone"); error.code = "auth/user-not-found"; throw error; } },
  });
  assert.equal((await service.run("user_1")).status, "completed");
  assert.equal(isAuthUserMissing({ code: "auth/user-not-found" }), true);
});

test("account deletion releases only reservations owned by the deleted Driver", async () => {
  const hashId = (type, value) =>
    `${type}:${createHash("sha256").update(value, "utf8").digest("hex")}`;
  const phoneId = hashId("phone", "+2348000000000");
  const plateId = hashId("plate", "abc-123");
  const foreignId = hashId("plate", "foreign");
  const documents = new Map([
    ["users/driver_1", { phone: "+2348000000000", plateNumber: "abc-123" }],
    ["driver_registration_operations/driver_1", {
      uid: "driver_1", status: "active", phoneReservationId: phoneId, plateReservationId: foreignId,
    }],
    ["driver_auth_identities/driver_1", {
      uid: "driver_1", identityType: "phone", primaryPhoneE164: "+2348000000000",
    }],
    [`driver_identity_reservations/${phoneId}`, { ownerUid: "driver_1", active: true }],
    [`driver_identity_reservations/${plateId}`, { ownerUid: "driver_1", active: true }],
    [`driver_identity_reservations/${foreignId}`, { ownerUid: "driver_2", active: true }],
  ]);
  const firestore = {
    collection(name) {
      return {
        doc(id) { return { id, path: `${name}/${id}` }; },
        where(field, operator, expected) {
          assert.equal(operator, "==");
          return {
            async get() {
              const docs = [...documents.entries()]
                .filter(([path, value]) => path.startsWith(`${name}/`) && value?.[field] === expected)
                .map(([path, value]) => ({
                  id: path.slice(name.length + 1),
                  data: () => value,
                }));
              return { docs, empty: docs.length === 0 };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          const value = documents.get(ref.path);
          return { exists: value != null, data: () => value };
        },
        delete(ref) { documents.delete(ref.path); },
        set(ref, value, options) {
          documents.set(ref.path, options?.merge ? { ...(documents.get(ref.path) ?? {}), ...value } : value);
        },
      });
    },
  };
  const store = createAccountDeletionStore({ firestore });
  await store.releaseDriverIdentityReservations("driver_1");

  assert.equal(documents.has(`driver_identity_reservations/${phoneId}`), false);
  assert.equal(documents.has(`driver_identity_reservations/${plateId}`), false);
  assert.equal(documents.has(`driver_identity_reservations/${foreignId}`), true);
  assert.equal(documents.has("driver_auth_identities/driver_1"), false);
  assert.equal(documents.get("driver_registration_operations/driver_1").status, "deleted");
});

test("account deletion releases User phone identity and global reservation", async () => {
  const documents = new Map([
    ["student_registration_operations/student_1", {
      uid: "student_1", status: "active", phoneReservationId: "global-phone-1",
    }],
    ["student_auth_identities/student_1", {
      uid: "student_1", phoneReservationId: "global-phone-1",
    }],
    ["account_phone_reservations/global-phone-1", {
      ownerUid: "student_1", role: "student", active: true,
    }],
    ["account_phone_reservations/foreign-phone", {
      ownerUid: "student_2", role: "student", active: true,
    }],
  ]);
  const firestore = {
    collection(name) {
      return {
        doc(id) { return { id, path: `${name}/${id}` }; },
        where(field, operator, expected) {
          assert.equal(operator, "==");
          return {
            async get() {
              const docs = [...documents.entries()]
                .filter(([path, value]) => path.startsWith(`${name}/`) && value?.[field] === expected)
                .map(([path, value]) => ({ id: path.slice(name.length + 1), data: () => value }));
              return { docs, empty: docs.length === 0 };
            },
          };
        },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) {
          const value = documents.get(ref.path);
          return { exists: value != null, data: () => value };
        },
        delete(ref) { documents.delete(ref.path); },
        set(ref, value, options) {
          documents.set(ref.path, options?.merge ? { ...(documents.get(ref.path) ?? {}), ...value } : value);
        },
      });
    },
  };
  const store = createAccountDeletionStore({ firestore });
  await store.releaseDriverIdentityReservations("student_1");
  assert.equal(documents.has("student_auth_identities/student_1"), false);
  assert.equal(documents.has("account_phone_reservations/global-phone-1"), false);
  assert.equal(documents.has("account_phone_reservations/foreign-phone"), true);
  assert.equal(documents.get("student_registration_operations/student_1").status, "deleted");
});

test("transient deletion failure is persisted for bounded worker retry", async () => {
  let retry;
  const service = createAccountDeletionService({
    accountDeletions: {
      get: async () => ({ status: "processing", attemptCount: 2 }),
      disablePaymentProfile: async () => { throw Object.assign(new Error("temporary"), { code: "unavailable" }); },
      scheduleRetry: async (_uid, value) => { retry = value; },
    },
    fcmTokens: {},
    auth: {},
    now: () => 1000,
    logger: { error() {} },
  });
  await assert.rejects(service.run("user_1"), /temporary/);
  assert.equal(retry.attemptCount, 3);
  assert.equal(retry.nextAttemptAt, 1000 + retryDelayMs(3));
});

test("funds received cancellation preserves the user and is never retried", async () => {
  const steps = [];
  const service = createAccountDeletionService({
    accountDeletions: {
      get: async () => ({ status: "processing", attemptCount: 0 }),
      scheduleRetry: async () => steps.push("retry"),
      disablePaymentProfile: async () => steps.push("profile"),
    },
    permanentFundingAccounts: {
      prepareAccountDeletion: async () => {
        throw new AccountDeletionCancelledFundsReceivedError();
      },
    },
    fcmTokens: { deleteAllForUid: async () => steps.push("tokens") },
    auth: { deleteUser: async () => steps.push("auth") },
    logger: { info() {} },
  });

  await assert.rejects(
    service.run("user_1"),
    (error) => error.code === ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
  );
  assert.deepEqual(steps, []);
});

test("account deletion endpoint returns a stable 409 for money still in wallet", async () => {
  const error = new WalletAccountNotEmptyError({ availableBalance: 100 });
  const response = await invokeHandler(
    deleteAccount({
      accountDeletionService: { beginAndRun: async () => { throw error; } },
      logger: { error() {} },
    }),
    { user: { uid: "user_1" } }
  );
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "WALLET_ACCOUNT_NOT_EMPTY");
  assert.equal(response.body.wallet.availableBalance, 100);
});

test("account deletion endpoint reports funds-received cancellation as a stable conflict", async () => {
  const response = await invokeHandler(
    deleteAccount({
      accountDeletionService: {
        beginAndRun: async () => {
          throw new AccountDeletionCancelledFundsReceivedError();
        },
      },
      logger: { error() {} },
    }),
    { user: { uid: "user_1" } }
  );
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, {
    error: ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE,
    code: ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  });
});

test("account deletion explicitly requests fractional-kobo forfeiture consent", async () => {
  const error = new FractionalRemainderConsentRequiredError(42);
  const response = await invokeHandler(
    deleteAccount({
      accountDeletionService: {
        beginAndRun: async () => {
          throw error;
        },
      },
      logger: { error() {} },
    }),
    { user: { uid: "user_1" } }
  );
  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, {
    error: error.message,
    code: "FRACTIONAL_REMAINDER_CONSENT_REQUIRED",
    amountKobo: 42,
    consentVersion: "pfa-remainder-forfeiture-v1",
  });
});

test("account deletion deactivates and reconciles permanent funding before PII cleanup", async () => {
  const steps = [];
  const accountDeletions = {
    get: async () => ({ status: "processing", attemptCount: 0 }),
    disablePaymentProfile: async () => steps.push("profile"),
    markStep: async (_uid, step) => steps.push(step),
    deleteBankAccounts: async () => steps.push("banks"),
    deleteWalletSecurity: async () => steps.push("security"),
    releaseDriverIdentityReservations: async () => steps.push("identities"),
    anonymizeUser: async () => steps.push("profile_anonymized"),
    markCompleted: async () => steps.push("completed"),
    scheduleRetry: async () => {
      throw new Error("unexpected retry");
    },
  };
  const service = createAccountDeletionService({
    accountDeletions,
    permanentFundingAccounts: {
      prepareAccountDeletion: async () => steps.push("permanent_funding_prepared"),
    },
    fcmTokens: { deleteAllForUid: async () => steps.push("tokens") },
    auth: { deleteUser: async () => steps.push("auth") },
  });

  await service.run("user_1");
  assert.deepEqual(steps.slice(0, 3), [
    "permanent_funding_prepared",
    "permanent_funding_account_deactivated",
    "profile",
  ]);
  assert.equal(steps.at(-1), "completed");
});

test("account deletion is blocked while a deposit checkout can still settle", async () => {
  function ref(path) {
    return { path, id: path.split("/").at(-1) };
  }
  function query(path, constraints = []) {
    return {
      path,
      constraints,
      where(field, operator, value) {
        return query(path, [...constraints, { field, operator, value }]);
      },
      limit(value) {
        return { path, constraints, limit: value, isQuery: true };
      },
    };
  }
  const firestore = {
    collection(path) {
      return {
        ...query(path),
        doc(id) {
          return {
            ...ref(`${path}/${id}`),
            async delete() {},
          };
        },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(target) {
          if (target.isQuery) {
            return {
              empty: false,
              docs: [{ id: "deposit_pending_1" }],
            };
          }
          if (target.path === "wallets/user_1") {
            return {
              exists: true,
              id: "user_1",
              data: () => signedWallet("user_1", {
                availableBalance: 0,
                pendingBalance: 0,
                pendingWithdrawalBalance: 0,
                activeWithdrawalId: null,
              }),
            };
          }
          return { exists: false, id: target.id, data: () => undefined };
        },
        set() {},
      });
    },
  };
  const store = createAccountDeletionStore({ firestore });

  await assert.rejects(
    store.begin("user_1"),
    (error) =>
      error?.code === "WALLET_ACCOUNT_NOT_EMPTY" &&
      error?.details?.pendingDepositId === "deposit_pending_1"
  );
});

test("account deletion remains fail-closed when the wallet is missing", async () => {
  function query(path, constraints = []) {
    return {
      path,
      constraints,
      where(field, operator, value) {
        return query(path, [...constraints, { field, operator, value }]);
      },
      limit(value) {
        return { path, constraints, limit: value, isQuery: true };
      },
    };
  }
  const firestore = {
    collection(path) {
      return {
        ...query(path),
        doc(id) {
          return { path: `${path}/${id}`, id };
        },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(target) {
          if (target.isQuery) return { empty: true, docs: [] };
          return { exists: false, id: target.id, data: () => undefined };
        },
      });
    },
  };
  const store = createAccountDeletionStore({ firestore });

  await assert.rejects(
    store.begin("wallet_less_user"),
    (error) =>
      error?.code === "WALLET_STATE_INVALID" &&
      error?.message ===
        "Wallet is missing and must be reviewed before deletion.",
  );
});
