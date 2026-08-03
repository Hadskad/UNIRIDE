const assert = require("node:assert/strict");
const test = require("node:test");

const {
  applyPlan,
  buildWithdrawalActivePointerPlan,
} = require("../scripts/backfill-withdrawal-active-pointers");

function createMigrationFirestore(initialDocuments) {
  const documents = new Map(Object.entries(initialDocuments));
  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          return { path: `${name}/${id}` };
        },
      };
    },
    runTransaction(callback) {
      return callback({
        async get(ref) {
          const value = documents.get(ref.path);
          return {
            exists: value != null,
            data: () => value,
          };
        },
        set(ref, value, options) {
          const current = documents.get(ref.path) ?? {};
          documents.set(ref.path, options?.merge ? { ...current, ...value } : value);
        },
      });
    },
  };
}

test("active withdrawal pointer backfill plans one valid non-terminal withdrawal", () => {
  const result = buildWithdrawalActivePointerPlan({
    withdrawals: [
      {
        id: "wd_1",
        withdrawalId: "wd_1",
        driverId: "driver_1",
        amount: 1000,
        status: "processing",
        createdAt: "created",
      },
    ],
    wallets: [
      {
        id: "driver_1",
        userId: "driver_1",
        pendingWithdrawalBalance: 1000,
      },
    ],
  });

  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.updates, [
    {
      driverId: "driver_1",
      activeWithdrawalId: "wd_1",
      activeWithdrawalStartedAt: "created",
      expectedPreviousActiveWithdrawalId: null,
      expectedPendingWithdrawalBalance: 1000,
    },
  ]);
});

test("active withdrawal pointer backfill versions clean wallets", () => {
  const result = buildWithdrawalActivePointerPlan({
    withdrawals: [],
    wallets: [
      {
        id: "driver_1",
        userId: "driver_1",
        pendingWithdrawalBalance: 0,
      },
    ],
  });

  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.updates, [
    {
      driverId: "driver_1",
      activeWithdrawalId: null,
      activeWithdrawalStartedAt: null,
      expectedPreviousActiveWithdrawalId: null,
      expectedPendingWithdrawalBalance: 0,
    },
  ]);
});

test("active withdrawal pointer backfill requires an exact pending balance", () => {
  const result = buildWithdrawalActivePointerPlan({
    withdrawals: [
      { id: "wd_1", driverId: "driver_1", amount: 500, status: "processing" },
    ],
    wallets: [
      { id: "driver_1", userId: "driver_1", pendingWithdrawalBalance: 750 },
    ],
  });

  assert.deepEqual(result.issues.map((issue) => issue.code), [
    "PENDING_BALANCE_MISMATCH",
  ]);
  assert.deepEqual(result.updates, []);
});

test("active withdrawal pointer backfill refuses ambiguous money state", () => {
  const result = buildWithdrawalActivePointerPlan({
    withdrawals: [
      { id: "wd_1", driverId: "driver_1", amount: 500, status: "processing" },
      { id: "wd_2", driverId: "driver_1", amount: 500, status: "review_required" },
    ],
    wallets: [
      { id: "driver_1", userId: "driver_1", pendingWithdrawalBalance: 1000 },
      { id: "driver_2", userId: "driver_2", pendingWithdrawalBalance: 500 },
    ],
  });

  assert.deepEqual(
    result.issues.map((issue) => issue.code).sort(),
    ["MULTIPLE_NON_TERMINAL_WITHDRAWALS", "PENDING_BALANCE_WITHOUT_WITHDRAWAL"]
  );
  assert.deepEqual(result.updates, []);
});

test("active withdrawal pointer apply aborts when the wallet changes after planning", async () => {
  const firestore = createMigrationFirestore({
    "wallets/driver_1": {
      pendingWithdrawalBalance: 500,
      activeWithdrawalId: "wd_new",
    },
  });

  await assert.rejects(
    applyPlan(firestore, [
      {
        driverId: "driver_1",
        activeWithdrawalId: null,
        activeWithdrawalStartedAt: null,
        expectedPreviousActiveWithdrawalId: null,
        expectedPendingWithdrawalBalance: 0,
      },
    ]),
    /changed after the dry-run snapshot/
  );
  assert.equal(
    firestore.documents.get("wallets/driver_1").withdrawalConcurrencyVersion,
    undefined
  );
});
