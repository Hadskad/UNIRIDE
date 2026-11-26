const test = require("node:test");
const assert = require("node:assert/strict");

const { requireUsableAppSession } = require("../src/authSession");

test("internal phone aliases require a password-authenticated app session", () => {
  for (const prefix of ["driver", "student"]) {
    assert.throws(
      () => requireUsableAppSession({
        auth: {
          uid: "uid-1",
          token: {
            email: `${prefix}-v1-opaque@demo.firebaseapp.com`,
            firebase: { sign_in_provider: "phone" },
          },
        },
      }),
      (error) => error.code === "permission-denied",
    );
    assert.equal(
      requireUsableAppSession({
        auth: {
          uid: "uid-1",
          token: {
            email: `${prefix}-v1-opaque@demo.firebaseapp.com`,
            firebase: { sign_in_provider: "password" },
          },
        },
      }),
      "uid-1",
    );
  }
});

test("legacy email and federated accounts retain their existing sessions", () => {
  assert.equal(
    requireUsableAppSession({
      auth: {
        uid: "legacy-1",
        token: {
          email: "student@example.com",
          firebase: { sign_in_provider: "google.com" },
        },
      },
    }),
    "legacy-1",
  );
});
