const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createVerifyTokenMiddleware,
  extractBearerToken,
} = require("../authMiddleware");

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

test("extractBearerToken handles bearer and raw token formats", () => {
  assert.equal(extractBearerToken("Bearer abc"), "abc");
  assert.equal(extractBearerToken(" raw-token "), "raw-token");
  assert.equal(extractBearerToken(""), null);
  assert.equal(extractBearerToken(null), null);
});

test("verify token middleware attaches decoded token and normalized auth context", async () => {
  const middleware = createVerifyTokenMiddleware({
    firebaseAuth: {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(token, "token_123");
        assert.equal(checkRevoked, false);
        return {
          uid: "student_1",
          role: "authenticated",
          app_role: "student",
          is_admin: false,
        };
      },
    },
  });

  const req = {
    headers: {
      authorization: "Bearer token_123",
    },
  };
  const res = createResponseCapture();
  let nextCalled = false;

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.user.uid, "student_1");
  assert.equal(req.auth.uid, "student_1");
  assert.equal(req.auth.appRole, "student");
});

test("verify token middleware returns revoked-token error when Firebase rejects with revocation codes", async () => {
  const middleware = createVerifyTokenMiddleware({
    checkRevoked: true,
    firebaseAuth: {
      async verifyIdToken() {
        const error = new Error("revoked");
        error.code = "auth/id-token-revoked";
        throw error;
      },
    },
  });

  const req = {
    headers: {
      authorization: "Bearer revoked",
    },
  };
  const res = createResponseCapture();

  await middleware(req, res, () => {});

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { error: "Authentication token is no longer valid." });
});

test("verify token middleware blocks direct OTP sessions for internal aliases", async () => {
  const middleware = createVerifyTokenMiddleware({
    firebaseAuth: {
      async verifyIdToken() {
        return {
          uid: "student_1",
          email: "student-v1-opaque@demo.firebaseapp.com",
          app_role: "student",
          firebase: { sign_in_provider: "phone" },
        };
      },
    },
  });
  const req = { headers: { authorization: "Bearer otp-token" } };
  const res = createResponseCapture();
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});
