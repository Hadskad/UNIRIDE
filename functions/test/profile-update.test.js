const test = require("node:test");
const assert = require("node:assert/strict");
const { HttpsError } = require("firebase-functions/v2/https");

const { buildUserProfileUpdate } = require("../src/profileUpdate");

const serverTimestamp = { sentinel: "serverTimestamp" };

test("buildUserProfileUpdate creates a new profile with the submitted role", () => {
  assert.deepEqual(
    buildUserProfileUpdate({
      existing: {},
      profile: {
        appRole: "student",
        name: "Ada",
        phone: "+2348000000000",
        plateNumber: null,
      },
      serverTimestamp,
    }),
    {
      name: "Ada",
      phone: "+2348000000000",
      role: "student",
      plateNumber: null,
      deleted: false,
      createdAt: serverTimestamp,
      updatedAt: serverTimestamp,
    }
  );
});

test("buildUserProfileUpdate allows same-role profile repair", () => {
  assert.deepEqual(
    buildUserProfileUpdate({
      existing: {
        role: "student",
        createdAt: "existing-created-at",
      },
      profile: {
        appRole: "student",
        name: "Ada Lovelace",
        phone: "+2348000000001",
        plateNumber: null,
      },
      serverTimestamp,
    }),
    {
      name: "Ada Lovelace",
      phone: "+2348000000001",
      role: "student",
      plateNumber: null,
      deleted: false,
      updatedAt: serverTimestamp,
    }
  );
});

test("buildUserProfileUpdate rejects role changes", () => {
  assert.throws(
    () =>
      buildUserProfileUpdate({
        existing: {
          role: "student",
          createdAt: "existing-created-at",
        },
        profile: {
          appRole: "rider",
          name: "Driver Dan",
          phone: "+2348000000001",
          plateNumber: "ABC-123DE",
        },
        serverTimestamp,
      }),
    (error) =>
      error instanceof HttpsError && error.code === "failed-precondition"
  );
});

test("buildUserProfileUpdate rejects corrupted existing roles", () => {
  assert.throws(
    () =>
      buildUserProfileUpdate({
        existing: {
          role: "admin",
          createdAt: "existing-created-at",
        },
        profile: {
          appRole: "student",
          name: "Ada",
          phone: "+2348000000000",
          plateNumber: null,
        },
        serverTimestamp,
      }),
    (error) =>
      error instanceof HttpsError && error.code === "failed-precondition"
  );
});
