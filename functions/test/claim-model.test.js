const test = require("node:test");
const assert = require("node:assert/strict");

const { buildUniRideClaims, normalizeAppRole } = require("../src/claimModel");

test("normalizeAppRole accepts only student and rider", () => {
  assert.equal(normalizeAppRole("student"), "student");
  assert.equal(normalizeAppRole(" Rider "), "rider");
  assert.equal(normalizeAppRole("admin"), null);
  assert.equal(normalizeAppRole(""), null);
});

test("buildUniRideClaims preserves existing claims while forcing contract fields", () => {
  const claims = buildUniRideClaims({
    existingClaims: { is_admin: true, foo: "bar", role: "legacy" },
    appRole: "student",
  });

  assert.deepEqual(claims, {
    is_admin: true,
    foo: "bar",
    role: "authenticated",
    app_role: "student",
  });
});
