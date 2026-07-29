const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FirestoreDriverDirectory,
  normalizePageSize,
} = require("../services/driverDirectory");

function createFakeFirestore(profiles) {
  const documents = Object.entries(profiles)
    .map(([id, data]) => ({
      id,
      data: () => data,
    }))
    .sort((left, right) => left.id.localeCompare(right.id));

  const calls = [];

  return {
    calls,
    collection(name) {
      calls.push(["collection", name]);
      let filtered = documents;
      let pageSize = documents.length || 1;
      let cursorId = null;

      return {
        where(field, operator, value) {
          calls.push(["where", field, operator, value]);
          filtered = filtered.filter(
            (document) => document.data()?.[field] === value
          );
          return this;
        },
        orderBy() {
          calls.push(["orderBy"]);
          return this;
        },
        limit(value) {
          calls.push(["limit", value]);
          pageSize = value;
          return this;
        },
        startAfter(document) {
          const value = typeof document === "string" ? document : document?.id ?? null;
          calls.push(["startAfter", value]);
          cursorId = value;
          return this;
        },
        async get() {
          const startIndex =
            cursorId == null
              ? 0
              : filtered.findIndex((document) => document.id === cursorId) + 1;
          return {
            docs: filtered.slice(startIndex, startIndex + pageSize),
          };
        },
      };
    },
  };
}

test("FirestoreDriverDirectory returns every non-deleted rider across pages", async () => {
  const firestore = createFakeFirestore({
    driver_a: { role: "rider", name: "Driver A" },
    driver_b: { role: "rider", deleted: true },
    driver_c: { role: "rider", deleted: false },
    student_a: { role: "student" },
  });
  const directory = new FirestoreDriverDirectory({
    firestore,
    pageSize: 2,
  });

  const drivers = await directory.listRegisteredDrivers();

  assert.deepEqual(drivers, [
    { driverId: "driver_a" },
    { driverId: "driver_c" },
  ]);
  assert.ok(
    firestore.calls.some(
      (call) =>
        call[0] === "where" &&
        call[1] === "role" &&
        call[2] === "==" &&
        call[3] === "rider"
    )
  );
  assert.ok(
    firestore.calls.some(
      (call) => call[0] === "startAfter" && call[1] === "driver_b"
    )
  );
});

test("FirestoreDriverDirectory pages profile data with a stable document cursor", async () => {
  const firestore = createFakeFirestore({
    driver_a: {
      role: "rider",
      name: " Driver A ",
      phone: " +2348000000001 ",
      plateNumber: " ABC-123 ",
    },
    driver_b: { role: "rider", name: "Driver B" },
    driver_c: { role: "rider", name: "Driver C" },
  });
  const directory = new FirestoreDriverDirectory({ firestore });

  const first = await directory.listRegisteredDriversPage({ limit: 2 });
  assert.deepEqual(first, {
    drivers: [
      {
        driverId: "driver_a",
        name: "Driver A",
        phone: "+2348000000001",
        plateNumber: "ABC-123",
      },
      {
        driverId: "driver_b",
        name: "Driver B",
        phone: null,
        plateNumber: null,
      },
    ],
    hasMore: true,
    nextCursor: "driver_b",
  });

  const second = await directory.listRegisteredDriversPage({
    limit: 2,
    cursor: first.nextCursor,
  });
  assert.equal(second.drivers[0]?.driverId, "driver_c");
  assert.equal(second.hasMore, false);
});

test("FirestoreDriverDirectory requires Firestore", () => {
  assert.throws(
    () => new FirestoreDriverDirectory({ firestore: null }),
    /Firestore instance is required/
  );
});

test("normalizePageSize applies safe bounds", () => {
  assert.equal(normalizePageSize(undefined), 500);
  assert.equal(normalizePageSize(25.9), 25);
  assert.equal(normalizePageSize(5000), 1000);
});
