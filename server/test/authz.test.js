const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeAuthContext,
  requireAdmin,
  requireAuthenticated,
  requireRider,
  requireStudent,
} = require("../authz");

function createResponseCapture() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function invokeMiddleware(middleware, auth) {
  const req = { auth };
  const res = createResponseCapture();
  let called = false;
  await middleware(req, res, () => {
    called = true;
  });
  return { called, res };
}

test("normalizeAuthContext treats missing app_role as authenticated but not role-authorized", () => {
  const auth = normalizeAuthContext({
    uid: "user_1",
    role: "authenticated",
  });

  assert.deepEqual(auth, {
    uid: "user_1",
    firebaseRole: "authenticated",
    appRole: null,
    isAdmin: false,
    emailVerified: false,
    authTime: null,
    issuedAtTime: null,
    signInProvider: null,
    email: null,
    isInternalPhoneAlias: false,
  });
});

test("internal phone aliases require password sessions", async () => {
  const denied = await invokeMiddleware(requireAuthenticated, {
    uid: "student_1",
    isInternalPhoneAlias: true,
    signInProvider: "phone",
  });
  assert.equal(denied.called, false);
  assert.equal(denied.res.statusCode, 403);

  const allowed = await invokeMiddleware(requireAuthenticated, {
    uid: "student_1",
    isInternalPhoneAlias: true,
    signInProvider: "password",
  });
  assert.equal(allowed.called, true);
});

test("normalizeAuthContext recognizes student, rider, and independent admin claims", () => {
  assert.equal(
    normalizeAuthContext({ uid: "student_1", app_role: "student" }).appRole,
    "student"
  );
  assert.equal(
    normalizeAuthContext({ uid: "rider_1", app_role: "rider" }).appRole,
    "rider"
  );
  assert.equal(
    normalizeAuthContext({ uid: "admin_1", app_role: "student", is_admin: true }).isAdmin,
    true
  );
});

test("requireStudent rejects rider auth contexts", async () => {
  const { called, res } = await invokeMiddleware(requireStudent, {
    uid: "rider_1",
    appRole: "rider",
  });

  assert.equal(called, false);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Student role required." });
});

test("requireRider rejects tokens without rider claims", async () => {
  const { called, res } = await invokeMiddleware(requireRider, {
    uid: "user_1",
    appRole: null,
  });

  assert.equal(called, false);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Rider role required." });
});

test("requireAuthenticated allows any normalized authenticated user", async () => {
  const { called, res } = await invokeMiddleware(requireAuthenticated, {
    uid: "user_1",
    appRole: null,
  });

  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
});

test("requireAdmin rejects non-admin auth contexts", async () => {
  const { called, res } = await invokeMiddleware(requireAdmin, {
    uid: "user_1",
    isAdmin: false,
  });

  assert.equal(called, false);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, { error: "Admin role required." });
});
