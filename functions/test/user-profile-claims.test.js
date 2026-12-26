const test = require("node:test");
const assert = require("node:assert/strict");
const { HttpsError } = require("firebase-functions/v2/https");

const { normalizeUserProfileForClaims } = require("../src/userProfileClaims");

test("normalizeUserProfileForClaims accepts complete student profile", () => {
  assert.deepEqual(
    normalizeUserProfileForClaims("student_1", {
      name: "Ada",
      phone: "+2348000000000",
      role: "student",
    }),
    { appRole: "student" }
  );
});

test("normalizeUserProfileForClaims accepts complete rider profile", () => {
  assert.deepEqual(
    normalizeUserProfileForClaims("rider_1", {
      name: "Driver Dan",
      phone: "+2348000000000",
      role: "rider",
      plateNumber: "ABC-123DE",
    }),
    { appRole: "rider" }
  );
});

test("normalizeUserProfileForClaims rejects incomplete rider profile", () => {
  assert.throws(
    () =>
      normalizeUserProfileForClaims("rider_1", {
        name: "Driver Dan",
        phone: "+2348000000000",
        role: "rider",
      }),
    (error) =>
      error instanceof HttpsError && error.code === "failed-precondition"
  );
});

test("normalizeUserProfileForClaims rejects deleted profile", () => {
  assert.throws(
    () =>
      normalizeUserProfileForClaims("student_1", {
        name: "Ada",
        phone: "+2348000000000",
        role: "student",
        deleted: true,
      }),
    (error) =>
      error instanceof HttpsError && error.code === "failed-precondition"
  );
});
