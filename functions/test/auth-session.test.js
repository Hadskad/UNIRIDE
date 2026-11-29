const test = require("node:test");
const assert = require("node:assert/strict");

const {
  requireDriverPhoneSignupSession,
  requireUserPhoneSignupSession,
  requireUsableAppSession,
} = require("../src/authSession");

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

test("User signup endpoints accept only student alias phone or password sessions", () => {
  for (const provider of ["phone", "password"]) {
    assert.equal(
      requireUserPhoneSignupSession({
        auth: {
          uid: "student-signup-1",
          token: {
            email: "student-v1-opaque@demo.firebaseapp.com",
            firebase: { sign_in_provider: provider },
          },
        },
      }),
      "student-signup-1",
    );
  }

  for (const request of [
    {},
    { auth: { uid: "uid-1", token: {} } },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "driver-v1-opaque@demo.firebaseapp.com",
          firebase: { sign_in_provider: "phone" },
        },
      },
    },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "student@example.com",
          firebase: { sign_in_provider: "phone" },
        },
      },
    },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "student-v1-opaque@demo.firebaseapp.com",
          firebase: { sign_in_provider: "google.com" },
        },
      },
    },
  ]) {
    assert.throws(
      () => requireUserPhoneSignupSession(request),
      (error) =>
        error.code === "unauthenticated" || error.code === "permission-denied",
    );
  }
});

test("User signup capability does not weaken normal app-session security", () => {
  const phoneSession = {
    auth: {
      uid: "student-signup-1",
      token: {
        email: "student-v1-opaque@demo.firebaseapp.com",
        firebase: { sign_in_provider: "phone" },
      },
    },
  };

  assert.equal(
    requireUserPhoneSignupSession(phoneSession),
    "student-signup-1",
  );
  assert.throws(
    () => requireUsableAppSession(phoneSession),
    (error) =>
      error.code === "permission-denied" &&
      error.details?.reason === "PASSWORD_SESSION_REQUIRED",
  );
});

test("Driver signup endpoints accept only driver alias phone or password sessions", () => {
  for (const provider of ["phone", "password"]) {
    assert.equal(
      requireDriverPhoneSignupSession({
        auth: {
          uid: "driver-signup-1",
          token: {
            email: "driver-v1-opaque@demo.firebaseapp.com",
            firebase: { sign_in_provider: provider },
          },
        },
      }),
      "driver-signup-1",
    );
  }

  for (const request of [
    {},
    { auth: { uid: "uid-1", token: {} } },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "student-v1-opaque@demo.firebaseapp.com",
          firebase: { sign_in_provider: "phone" },
        },
      },
    },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "driver@example.com",
          firebase: { sign_in_provider: "phone" },
        },
      },
    },
    {
      auth: {
        uid: "uid-1",
        token: {
          email: "driver-v1-opaque@demo.firebaseapp.com",
          firebase: { sign_in_provider: "google.com" },
        },
      },
    },
  ]) {
    assert.throws(
      () => requireDriverPhoneSignupSession(request),
      (error) =>
        error.code === "unauthenticated" || error.code === "permission-denied",
    );
  }
});

test("Driver signup capability does not weaken normal app-session security", () => {
  const phoneSession = {
    auth: {
      uid: "driver-signup-1",
      token: {
        email: "driver-v1-opaque@demo.firebaseapp.com",
        firebase: { sign_in_provider: "phone" },
      },
    },
  };

  assert.equal(
    requireDriverPhoneSignupSession(phoneSession),
    "driver-signup-1",
  );
  assert.throws(
    () => requireUsableAppSession(phoneSession),
    (error) =>
      error.code === "permission-denied" &&
      error.details?.reason === "PASSWORD_SESSION_REQUIRED",
  );
});
