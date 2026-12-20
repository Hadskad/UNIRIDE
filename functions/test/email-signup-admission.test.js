const test = require("node:test");
const assert = require("node:assert/strict");

const { assertVerifiedEmailSignup, openingMillis } = require("../src/emailSignupAdmission");

const createdAt = "2026-12-20T00:00:00.000Z";
const openedAt = Date.parse("2026-12-19T00:00:00.000Z");

function fixture(overrides = {}) {
  return {
    request: { auth: { token: {
      email: "driver@example.com", email_verified: true,
      firebase: { sign_in_provider: "password" },
    } } },
    authUser: {
      uid: "email-driver", email: "driver@example.com", emailVerified: true,
      disabled: false, providerData: [{ providerId: "password" }],
      metadata: { creationTime: createdAt },
    },
    expectedUid: "email-driver", openedAt,
    ...overrides,
  };
}

test("email signup requires the opening cutover", () => {
  const prior = process.env.EMAIL_SIGNUP_OPENED_AT;
  try {
    delete process.env.EMAIL_SIGNUP_OPENED_AT;
    assert.equal(openingMillis(), null);
    process.env.EMAIL_SIGNUP_OPENED_AT = "2026-12-19T00:00:00Z";
    assert.equal(openingMillis(), openedAt);
    process.env.EMAIL_SIGNUP_OPENED_AT = "yesterday";
    assert.throws(openingMillis, /UTC ISO-8601/);
  } finally {
    if (prior == null) delete process.env.EMAIL_SIGNUP_OPENED_AT;
    else process.env.EMAIL_SIGNUP_OPENED_AT = prior;
  }
});

test("verified email password account created after opening is admitted", () => {
  assert.equal(assertVerifiedEmailSignup(fixture()).email, "driver@example.com");
});

test("unverified, alias, phone-session, old, and mismatched accounts are rejected", () => {
  const base = fixture();
  const cases = [
    { ...base, authUser: { ...base.authUser, emailVerified: false } },
    { ...base, request: { auth: { token: { ...base.request.auth.token, email_verified: false } } } },
    { ...base, request: { auth: { token: { ...base.request.auth.token, firebase: { sign_in_provider: "phone" } } } } },
    { ...base, authUser: { ...base.authUser, email: "student-v1-abc@x.firebaseapp.com" } },
    { ...base, authUser: { ...base.authUser, metadata: { creationTime: "2026-12-18T00:00:00Z" } } },
    { ...base, authUser: { ...base.authUser, phoneNumber: "+2348000000000" } },
    { ...base, expectedUid: "other" },
  ];
  for (const input of cases) assert.throws(() => assertVerifiedEmailSignup(input));
});
