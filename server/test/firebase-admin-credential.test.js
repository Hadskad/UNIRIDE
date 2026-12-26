const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseInlineServiceAccountJson,
  readInlineServiceAccountJson,
  resolveFirebaseAdminCredential,
} = require("../firebaseAdminCredential");

test("readInlineServiceAccountJson prefers dedicated inline env var", () => {
  const result = readInlineServiceAccountJson({
    FIREBASE_SERVICE_ACCOUNT_JSON: '{"project_id":"inline-project"}',
    GOOGLE_APPLICATION_CREDENTIALS: '{"project_id":"fallback-project"}',
  });

  assert.deepEqual(result, {
    raw: '{"project_id":"inline-project"}',
    source: "FIREBASE_SERVICE_ACCOUNT_JSON",
  });
});

test("readInlineServiceAccountJson detects raw JSON in GOOGLE_APPLICATION_CREDENTIALS", () => {
  const result = readInlineServiceAccountJson({
    GOOGLE_APPLICATION_CREDENTIALS: ' {"project_id":"railway-inline"} ',
  });

  assert.deepEqual(result, {
    raw: '{"project_id":"railway-inline"}',
    source: "GOOGLE_APPLICATION_CREDENTIALS",
  });
});

test("readInlineServiceAccountJson ignores normal GOOGLE_APPLICATION_CREDENTIALS file paths", () => {
  const result = readInlineServiceAccountJson({
    GOOGLE_APPLICATION_CREDENTIALS: "/app/secrets/firebase.json",
  });

  assert.equal(result, null);
});

test("parseInlineServiceAccountJson rejects malformed JSON with source context", () => {
  assert.throws(
    () => parseInlineServiceAccountJson("{bad json", "GOOGLE_APPLICATION_CREDENTIALS"),
    /Invalid Firebase service account JSON in GOOGLE_APPLICATION_CREDENTIALS/
  );
});

test("resolveFirebaseAdminCredential uses applicationDefault when no inline JSON is present", () => {
  let applicationDefaultCalls = 0;
  let certCalls = 0;

  const credential = resolveFirebaseAdminCredential({
    env: {
      GOOGLE_APPLICATION_CREDENTIALS: "/app/secrets/firebase.json",
    },
    applicationDefault() {
      applicationDefaultCalls += 1;
      return { kind: "application-default" };
    },
    cert() {
      certCalls += 1;
      return { kind: "cert" };
    },
  });

  assert.deepEqual(credential, { kind: "application-default" });
  assert.equal(applicationDefaultCalls, 1);
  assert.equal(certCalls, 0);
});

test("resolveFirebaseAdminCredential uses cert for inline Railway-style JSON", () => {
  let applicationDefaultCalls = 0;
  let certArgument = null;

  const credential = resolveFirebaseAdminCredential({
    env: {
      GOOGLE_APPLICATION_CREDENTIALS: '{"project_id":"uniride-staging","client_email":"firebase-adminsdk@example.com"}',
    },
    applicationDefault() {
      applicationDefaultCalls += 1;
      return { kind: "application-default" };
    },
    cert(serviceAccount) {
      certArgument = serviceAccount;
      return { kind: "cert", projectId: serviceAccount.project_id };
    },
  });

  assert.deepEqual(credential, { kind: "cert", projectId: "uniride-staging" });
  assert.equal(applicationDefaultCalls, 0);
  assert.deepEqual(certArgument, {
    project_id: "uniride-staging",
    client_email: "firebase-adminsdk@example.com",
  });
});
