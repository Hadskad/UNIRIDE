const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createFcmTokenStore,
  MAX_FCM_TOKEN_LENGTH,
  normalizeDeviceLimit,
  tokenHash,
} = require("../fcmTokenStore");

function fakeFirestore() {
  const documents = new Map();

  function document(path) {
    return {
      path,
      id: path.split("/").at(-1),
      async get() {
        const value = documents.get(path);
        return {
          id: path.split("/").at(-1),
          ref: document(path),
          exists: value != null,
          data: () => value,
        };
      },
      async delete() { documents.delete(path); },
      collection(name) { return collection(`${path}/${name}`); },
    };
  }

  function snapshotsFor(prefix) {
    return [...documents.entries()]
      .filter(([key]) => key.startsWith(`${prefix}/`) && key.slice(prefix.length + 1).indexOf("/") === -1)
      .map(([key, value]) => ({
        id: key.split("/").at(-1),
        ref: document(key),
        exists: true,
        data: () => value,
      }));
  }

  function collection(path) {
    return {
      path,
      doc(id) { return document(`${path}/${id}`); },
      orderBy() {
        return {
          limit(limit) {
            return {
              _query: true,
              path,
              limit,
              async get() {
                const docs = snapshotsFor(path)
                  .sort((left, right) => right.data().updatedAt - left.data().updatedAt)
                  .slice(0, limit);
                return { docs, size: docs.length, empty: docs.length === 0 };
              },
            };
          },
        };
      },
      limit(limit) {
        return {
          async get() {
            const docs = snapshotsFor(path).slice(0, limit);
            return { docs, size: docs.length, empty: docs.length === 0 };
          },
        };
      },
    };
  }

  return {
    documents,
    collection,
    batch() {
      const deletes = [];
      return { delete: (ref) => deletes.push(ref.path), commit: async () => deletes.forEach((key) => documents.delete(key)) };
    },
    async runTransaction(callback) {
      return callback({
        async get(target) {
          if (target._query !== true) return target.get();
          const query = target;
          const docs = snapshotsFor(query.path)
            .sort((left, right) => left.data().updatedAt - right.data().updatedAt)
            .slice(0, query.limit);
          return { docs, size: docs.length, empty: docs.length === 0 };
        },
        delete(ref) { documents.delete(ref.path); },
        set(ref, value) { documents.set(ref.path, value); },
      });
    },
  };
}

test("FCM token documents use deterministic SHA-256 identifiers", () => {
  assert.equal(tokenHash("device-token").length, 64);
  assert.equal(tokenHash("device-token"), tokenHash("device-token"));
  assert.notEqual(tokenHash("device-token"), tokenHash("other-token"));
});

test("FCM registration is idempotent, replaces refresh tokens, and enforces device cap", async () => {
  const firestore = fakeFirestore();
  const store = createFcmTokenStore({ firestore, maxDevicesPerUser: 2 });
  await store.upsertToken({ uid: "user_1", token: "old", updatedAt: 1000 });
  await store.upsertToken({ uid: "user_1", token: "second", updatedAt: 2000 });
  await store.upsertToken({
    uid: "user_1",
    token: "new",
    previousToken: "old",
    platform: "android",
    updatedAt: 3000,
  });
  await store.upsertToken({ uid: "user_1", token: "third", updatedAt: 4000 });

  const prefix = "users/user_1/notification_tokens/";
  const records = [...firestore.documents.entries()].filter(([key]) => key.startsWith(prefix));
  assert.equal(records.length, 2);
  assert.equal(firestore.documents.has(`${prefix}${tokenHash("old")}`), false);
  assert.equal(firestore.documents.has(`${prefix}${tokenHash("second")}`), false);
  assert.equal(firestore.documents.get(`${prefix}${tokenHash("new")}`).platform, "android");
  assert.equal(firestore.documents.get(`${prefix}${tokenHash("third")}`).token, "third");
});

test("invalid device limits fail safely to the production default", () => {
  assert.equal(normalizeDeviceLimit(0), 10);
  assert.equal(normalizeDeviceLimit(51), 10);
  assert.equal(normalizeDeviceLimit(7), 7);
});

test("FCM token persistence rejects oversized untrusted fields", async () => {
  const store = createFcmTokenStore({ firestore: fakeFirestore() });
  await assert.rejects(
    store.upsertToken({
      uid: "user_1",
      token: "x".repeat(MAX_FCM_TOKEN_LENGTH + 1),
    }),
    (error) => error?.code === "INVALID_FCM_TOKEN_INPUT"
  );
  await assert.rejects(
    store.upsertToken({ uid: "user_1", token: "valid", platform: "x".repeat(33) }),
    (error) => error?.code === "INVALID_FCM_TOKEN_INPUT"
  );
});

test("FCM registration cannot recreate a token after account deletion starts", async () => {
  const firestore = fakeFirestore();
  firestore.documents.set("account_deletion_requests/user_1", {
    uid: "user_1",
    status: "processing",
  });
  const store = createFcmTokenStore({ firestore });

  await assert.rejects(
    store.upsertToken({ uid: "user_1", token: "device-token" }),
    (error) => error?.code === "ACCOUNT_DELETION_PENDING"
  );
  assert.equal(
    firestore.documents.has(
      `users/user_1/notification_tokens/${tokenHash("device-token")}`
    ),
    false
  );
});

test("notification delivery can list devices and prune invalid token hashes", async () => {
  const firestore = fakeFirestore();
  const store = createFcmTokenStore({ firestore, maxDevicesPerUser: 3 });
  await store.upsertToken({ uid: "user_1", token: "first", updatedAt: 1000 });
  await store.upsertToken({ uid: "user_1", token: "second", updatedAt: 2000 });

  const tokens = await store.listTokensForUid("user_1");
  assert.deepEqual(tokens.map((entry) => entry.token), ["second", "first"]);

  await store.deleteTokenHashesForUid({
    uid: "user_1",
    tokenHashes: [tokenHash("first"), tokenHash("first")],
  });
  const remaining = await store.listTokensForUid("user_1");
  assert.deepEqual(remaining.map((entry) => entry.token), ["second"]);
});
