const test = require("node:test");
const assert = require("node:assert/strict");

const {
  configuredCutoverMillis,
  safelyDeletePostCutoverOrphan,
} = require("../src/completeUserProfile");

class FakeQuery {
  constructor(store, collection, filters = []) {
    this.store = store;
    this.collectionName = collection;
    this.filters = filters;
  }

  where(field, operator, value) {
    assert.equal(operator, "==");
    return new FakeQuery(this.store, this.collectionName, [
      ...this.filters,
      [field, value],
    ]);
  }

  limit() {
    return this;
  }

  async get() {
    const prefix = `${this.collectionName}/`;
    const documents = [...this.store.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ id: key.slice(prefix.length), data: () => value }))
      .filter((snapshot) => this.filters.every(
        ([field, value]) => snapshot.data()?.[field] === value,
      ));
    return { empty: documents.length === 0, docs: documents.slice(0, 1) };
  }
}

class FakeFirestore {
  constructor(seed = {}) {
    this.store = new Map(Object.entries(seed));
  }

  collection(name) {
    const query = new FakeQuery(this.store, name);
    query.doc = (id) => ({
      get: async () => {
        const value = this.store.get(`${name}/${id}`);
        return { exists: value != null, data: () => value };
      },
    });
    return query;
  }
}

test("User phone-auth cutoff requires a valid ISO-8601 timestamp", () => {
  const previous = process.env.USER_PHONE_AUTH_CUTOVER_AT;
  const previousSignupEnabled = process.env.USER_PHONE_SIGNUP_ENABLED;
  test.after(() => {
    if (previous == null) delete process.env.USER_PHONE_AUTH_CUTOVER_AT;
    else process.env.USER_PHONE_AUTH_CUTOVER_AT = previous;
    if (previousSignupEnabled == null) delete process.env.USER_PHONE_SIGNUP_ENABLED;
    else process.env.USER_PHONE_SIGNUP_ENABLED = previousSignupEnabled;
  });

  process.env.USER_PHONE_SIGNUP_ENABLED = "false";
  delete process.env.USER_PHONE_AUTH_CUTOVER_AT;
  assert.equal(configuredCutoverMillis(), null);
  process.env.USER_PHONE_SIGNUP_ENABLED = "true";
  assert.throws(configuredCutoverMillis, /required when User phone signup is enabled/);
  process.env.USER_PHONE_SIGNUP_ENABLED = "false";
  process.env.USER_PHONE_AUTH_CUTOVER_AT = "2026-12-01T00:00:00.000Z";
  assert.equal(
    configuredCutoverMillis(),
    Date.parse("2026-12-01T00:00:00.000Z"),
  );
  process.env.USER_PHONE_AUTH_CUTOVER_AT = "not-a-timestamp";
  assert.throws(configuredCutoverMillis, /ISO-8601/);
});

test("post-cutover orphan deletion refuses an owned phone reservation", async () => {
  const uid = "student_cutover_conflict";
  const firestore = new FakeFirestore({
    "account_phone_reservations/reservation": {
      ownerUid: uid,
      role: "student",
      active: true,
    },
  });
  let deleted = false;
  const result = await safelyDeletePostCutoverOrphan({
    uid,
    firestore,
    auth: { deleteUser: async () => { deleted = true; } },
  });
  assert.equal(result, false);
  assert.equal(deleted, false);
});

test("post-cutover Auth-only orphan is deleted after the full resource proof", async () => {
  const uid = "student_cutover_orphan";
  let deletedUid = null;
  const result = await safelyDeletePostCutoverOrphan({
    uid,
    firestore: new FakeFirestore(),
    auth: { deleteUser: async (value) => { deletedUid = value; } },
  });
  assert.equal(result, true);
  assert.equal(deletedUid, uid);
});
