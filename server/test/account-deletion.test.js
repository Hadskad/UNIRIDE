const test = require("node:test");
const assert = require("node:assert/strict");

const { deleteAccount } = require("../accountController");
const {
  WalletAccountNotEmptyError,
  createAccountDeletionStore,
} = require("../accountDeletionStore");
const {
  createAccountDeletionService,
  isAuthUserMissing,
  retryDelayMs,
} = require("../services/accountDeletionService");
const { invokeHandler } = require("../test-support/helpers");

test("account deletion saga completes every idempotent cleanup step in order", async () => {
  const steps = [];
  const accountDeletions = {
    get: async () => ({ status: "processing", attemptCount: 0 }),
    disablePaymentProfile: async () => steps.push("profile"),
    markStep: async (_uid, step) => steps.push(step),
    deleteBankAccounts: async () => steps.push("banks"),
    deleteWalletSecurity: async () => steps.push("security"),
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
              data: () => ({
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
