const assert = require("node:assert/strict");
const test = require("node:test");

const {
  hasRenderableTransactionAmount,
  isTimestamp,
  ownerForTransaction,
  runPhase,
} = require("../scripts/backfill-wallet-activity");

function createFakeFirestore(seed, { failCommitNumber = null } = {}) {
  const documents = new Map(Object.entries(seed));
  const writeCounts = new Map();
  let commitCount = 0;

  function ref(collectionId, id) {
    const path = `${collectionId}/${id}`;
    return {
      id,
      path,
      parent: { id: collectionId },
      async get() {
        const data = documents.get(path);
        return {
          exists: data != null,
          data: () => data,
        };
      },
    };
  }

  function query(collectionId, cursor = null, queryLimit = Infinity) {
    return {
      orderBy() {
        return this;
      },
      startAfter(nextCursor) {
        return query(collectionId, nextCursor, queryLimit);
      },
      limit(nextLimit) {
        return query(collectionId, cursor, nextLimit);
      },
      async get() {
        const docs = [...documents.entries()]
          .filter(([path]) => path.startsWith(`${collectionId}/`))
          .map(([path, data]) => {
            const id = path.slice(collectionId.length + 1);
            return {
              id,
              ref: ref(collectionId, id),
              data: () => data,
            };
          })
          .filter((document) => cursor == null || document.id > cursor)
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, queryLimit);
        return { empty: docs.length === 0, docs };
      },
    };
  }

  return {
    documents,
    writeCounts,
    collection(collectionId) {
      return {
        doc: (id) => ref(collectionId, id),
        orderBy: () => query(collectionId),
      };
    },
    batch() {
      const operations = [];
      return {
        set(documentRef, data, options) {
          operations.push({ documentRef, data, options });
        },
        async commit() {
          commitCount += 1;
          if (commitCount === failCommitNumber) {
            throw new Error("simulated atomic batch failure");
          }
          for (const { documentRef, data, options } of operations) {
            const previous = documents.get(documentRef.path) ?? {};
            documents.set(
              documentRef.path,
              options?.merge === true ? { ...previous, ...data } : data
            );
            writeCounts.set(
              documentRef.path,
              (writeCounts.get(documentRef.path) ?? 0) + 1
            );
          }
        },
      };
    },
    clearFailure() {
      failCommitNumber = null;
    },
  };
}

test("wallet activity backfill owner resolution is narrow and timestamps are validated", () => {
  assert.equal(ownerForTransaction({ type: "deposit", userId: "driver_1" }), "driver_1");
  assert.equal(
    ownerForTransaction({
      type: "permanent_qr_payment",
      toUserId: "driver_2",
    }),
    "driver_2"
  );
  assert.equal(ownerForTransaction({ type: "ride_payment", userId: "driver_1" }), null);
  assert.equal(isTimestamp(new Date()), true);
  assert.equal(isTimestamp({ toMillis: () => 1 }), true);
  assert.equal(isTimestamp("2026-10-06"), false);
  assert.equal(
    hasRenderableTransactionAmount({ type: "deposit", amount: 1000 }),
    true
  );
  assert.equal(
    hasRenderableTransactionAmount({
      type: "permanent_qr_payment",
      amount: 1010,
      driverAmount: 1000,
    }),
    true
  );
  assert.equal(
    hasRenderableTransactionAmount({ type: "deposit", amount: 0 }),
    false
  );
  assert.equal(
    hasRenderableTransactionAmount({
      type: "permanent_qr_payment",
      amount: 1010,
      driverAmount: Number.NaN,
    }),
    false
  );
});

test("wallet activity backfill resumes after an atomic page failure and is idempotent", async () => {
  const seed = {};
  for (let index = 0; index < 301; index += 1) {
    const id = `tx_${String(index).padStart(3, "0")}`;
    seed[`wallet_transactions/${id}`] = { migrated: false };
  }
  const firestore = createFakeFirestore(seed, { failCommitNumber: 2 });
  const options = {
    firestore,
    phase: "test",
    collection: "wallet_transactions",
    apply: true,
    transform(document) {
      return { ref: document.ref, data: { migrated: true } };
    },
  };

  await assert.rejects(runPhase(options), /simulated atomic batch failure/);
  assert.equal(
    firestore.documents.get("_wallet_activity_migrations/wallet_activity_v1")
      .testCursor,
    "tx_299"
  );
  assert.equal(firestore.documents.get("wallet_transactions/tx_300").migrated, false);

  firestore.clearFailure();
  const resumed = await runPhase(options);
  assert.deepEqual(
    { scanned: resumed.scanned, written: resumed.written, skipped: resumed.skipped },
    { scanned: 1, written: 1, skipped: 0 }
  );
  assert.equal(firestore.documents.get("wallet_transactions/tx_300").migrated, true);

  const duplicate = await runPhase(options);
  assert.deepEqual(
    { scanned: duplicate.scanned, written: duplicate.written, skipped: duplicate.skipped },
    { scanned: 0, written: 0, skipped: 0 }
  );
  assert.equal(firestore.writeCounts.get("wallet_transactions/tx_000"), 1);
  assert.equal(firestore.writeCounts.get("wallet_transactions/tx_300"), 1);
});

test("wallet activity backfill reports malformed rows without fabricating writes", async () => {
  const firestore = createFakeFirestore({
    "wallet_transactions/bad": { createdAt: null },
    "wallet_transactions/good": { createdAt: new Date() },
  });
  const result = await runPhase({
    firestore,
    phase: "malformed",
    collection: "wallet_transactions",
    apply: true,
    transform(document) {
      if (!isTimestamp(document.data().createdAt)) {
        return { issue: { code: "MISSING_CREATED_AT", id: document.id } };
      }
      return { ref: document.ref, data: { migrated: true } };
    },
  });

  assert.equal(result.skipped, 1);
  assert.deepEqual(result.issues, [{ code: "MISSING_CREATED_AT", id: "bad" }]);
  assert.equal(firestore.documents.get("wallet_transactions/bad").migrated, undefined);
  assert.equal(firestore.documents.get("wallet_transactions/good").migrated, true);
});

test("wallet activity backfill marks an exact final page complete", async () => {
  const seed = {};
  for (let index = 0; index < 300; index += 1) {
    const id = `tx_${String(index).padStart(3, "0")}`;
    seed[`wallet_transactions/${id}`] = { migrated: false };
  }
  const firestore = createFakeFirestore(seed);
  await runPhase({
    firestore,
    phase: "exactPage",
    collection: "wallet_transactions",
    apply: true,
    transform(document) {
      return { ref: document.ref, data: { migrated: true } };
    },
  });

  const checkpoint = firestore.documents.get(
    "_wallet_activity_migrations/wallet_activity_v1"
  );
  assert.equal(checkpoint.exactPageCursor, "tx_299");
  assert.equal(checkpoint.exactPageComplete, true);
});
