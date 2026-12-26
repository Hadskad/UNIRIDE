const test = require("node:test");
const assert = require("node:assert/strict");

const {
  activatePermanentFundingAccount,
  approvePermanentFundingReview,
  closePermanentFundingProvisioningReview,
  getPermanentFundingAccount,
  reconcilePermanentFundingProvisioningReview,
  parseActivationBody,
} = require("../permanentFundingAccountController");
const { invokeHandler, createTestLogger } = require("../test-support/helpers");

const config = {
  activationEnabled: true,
  consentVersion: "pfa-privacy-v1",
};

test("activation validation requires current consent and a valid 11-digit NIN/BVN", () => {
  const valid = {
    clientRequestId: "request_12345",
    fullName: "Ada Student",
    email: "ADA@EXAMPLE.COM",
    identityType: "NIN",
    identityNumber: "12345678901",
    consentAccepted: true,
    consentVersion: "pfa-privacy-v1",
  };
  assert.deepEqual(parseActivationBody(valid, config), {
    ok: true,
    value: {
      clientRequestId: "request_12345",
      fullName: "Ada Student",
      email: "ada@example.com",
      identityType: "nin",
      identityNumber: "12345678901",
      consentVersion: "pfa-privacy-v1",
    },
  });
  assert.equal(
    parseActivationBody({ ...valid, consentAccepted: false }, config).code,
    "PFA_CONSENT_REQUIRED"
  );
  assert.equal(
    parseActivationBody({ ...valid, identityNumber: "01234567890" }, config).ok,
    true
  );
  assert.equal(
    parseActivationBody({ ...valid, identityNumber: "1234567890" }, config).ok,
    false
  );
  assert.equal(
    parseActivationBody({
      ...valid,
      email: "student-v1-secret@project.firebaseapp.com",
    }, config).ok,
    true
  );
  assert.equal(parseActivationBody({ ...valid, email: "" }, config).ok, true);
});

test("account read returns only public account data and safe profile prefill", async () => {
  const response = await invokeHandler(
    getPermanentFundingAccount({
      store: {
        getPublicAccount: async () => ({
          status: "active",
          account: {
            accountNumber: "1234567890",
            bankName: "Wema Bank",
            accountName: "DIGICAMP / ADA STUDENT",
          },
        }),
      },
      wallets: { getUserProfile: async () => ({ name: "Ada Student" }) },
      config,
      logger: createTestLogger(),
    }),
    { user: { uid: "student_1", email: "ada@example.com" } }
  );

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.activation.enabled, true);
  assert.deepEqual(response.body.activation.prefill, {
    fullName: "Ada Student",
    email: "ada@example.com",
  });
  assert.equal(JSON.stringify(response.body).includes("identityNumber"), false);
});

test("account read never exposes a phone-auth alias as contact prefill", async () => {
  const response = await invokeHandler(
    getPermanentFundingAccount({
      store: { getPublicAccount: async () => null },
      wallets: { getUserProfile: async () => ({ name: "Phone User" }) },
      config,
      logger: createTestLogger(),
    }),
    {
      user: {
        uid: "student_phone_1",
        email: "student-v1-secret@project.firebaseapp.com",
      },
    }
  );

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.activation.prefill, {
    fullName: "Phone User",
    email: "",
  });
  assert.doesNotMatch(JSON.stringify(response.body), /student-v1-secret/);
});

test("activation returns the existing public account and never echoes identity", async () => {
  let received;
  const response = await invokeHandler(
    activatePermanentFundingAccount({
      service: {
        async activate(input) {
          received = input;
          return { state: "ACTIVE" };
        },
      },
      store: {
        getPublicAccount: async () => ({
          status: "active",
          account: {
            accountNumber: "1234567890",
            bankName: "Wema Bank",
            accountName: "DIGICAMP / ADA STUDENT",
          },
        }),
      },
      config,
      logger: createTestLogger(),
    }),
    {
      user: { uid: "student_1" },
      body: {
        clientRequestId: "request_12345",
        fullName: "Ada Student",
        email: "ada@example.com",
        identityType: "bvn",
        identityNumber: "12345678901",
        consentAccepted: true,
        consentVersion: "pfa-privacy-v1",
      },
    }
  );

  assert.equal(received.uid, "student_1");
  assert.equal(received.identityNumber, "12345678901");
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.stringify(response.body).includes("12345678901"), false);
});

test("activation falls back to the authenticated alias when contact email is omitted", async () => {
  let received;
  const alias = "student-v1-secret@project.firebaseapp.com";
  const response = await invokeHandler(
    activatePermanentFundingAccount({
      service: {
        async activate(input) {
          received = input;
          return { state: "ACTIVE" };
        },
      },
      store: { getPublicAccount: async () => ({ status: "active" }) },
      config,
      logger: createTestLogger(),
    }),
    {
      user: { uid: "student_1", email: alias },
      body: {
        clientRequestId: "request_12345",
        fullName: "Ada Student",
        email: "",
        identityType: "nin",
        identityNumber: "12345678901",
        consentAccepted: true,
        consentVersion: "pfa-privacy-v1",
      },
    }
  );

  assert.equal(response.statusCode, 200);
  assert.equal(received.email, alias);
});

test("manual review approval requires an auditable admin reason", async () => {
  let approval;
  const handler = approvePermanentFundingReview({
    service: {
      async approveReviewDeposit(input) {
        approval = input;
        return { status: "successful" };
      },
    },
    config,
    logger: createTestLogger(),
  });
  const rejected = await invokeHandler(handler, {
    user: { uid: "admin_1" },
    params: { chargeId: "chg_123" },
    body: { reason: "short" },
  });
  assert.equal(rejected.statusCode, 400);
  assert.equal(rejected.body.code, "PFA_APPROVAL_REASON_REQUIRED");

  const approved = await invokeHandler(handler, {
    user: { uid: "admin_1" },
    params: { chargeId: "chg_123" },
    body: { reason: "Provider receipt and customer mapping verified." },
  });
  assert.equal(approved.statusCode, 200);
  assert.equal(approval.adminId, "admin_1");
  assert.equal(
    approval.reason,
    "Provider receipt and customer mapping verified."
  );
});

test("blocked activation returns a stable conflict instead of a generic failure", async () => {
  const handler = activatePermanentFundingAccount({
    store: {},
    service: {
      async activate() {
        const error = new Error("This permanent funding account is suspended.");
        error.code = "PFA_ACCOUNT_UNAVAILABLE";
        error.statusCode = 409;
        throw error;
      },
    },
    config: { consentVersion: "pfa-privacy-v1" },
    logger: createTestLogger(),
  });
  const response = await invokeHandler(handler, {
    auth: { uid: "student_1" },
    body: {
      clientRequestId: "pfa_request_12345",
      fullName: "Ada Student",
      email: "ada@example.com",
      identityType: "nin",
      identityNumber: "12345678901",
      consentAccepted: true,
      consentVersion: "pfa-privacy-v1",
    },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "PFA_ACCOUNT_UNAVAILABLE");
});

test("activation reports an incomplete wallet without exposing internal details", async () => {
  const handler = activatePermanentFundingAccount({
    store: {},
    service: {
      async activate() {
        const error = new Error("wallet_missing: internal state");
        error.code = "PFA_WALLET_NOT_READY";
        error.statusCode = 409;
        throw error;
      },
    },
    config: { consentVersion: "pfa-privacy-v1" },
    logger: createTestLogger(),
  });
  const response = await invokeHandler(handler, {
    auth: { uid: "student_1" },
    body: {
      clientRequestId: "pfa_request_12345",
      fullName: "Ada Student",
      email: "ada@example.com",
      identityType: "nin",
      identityNumber: "12345678901",
      consentAccepted: true,
      consentVersion: "pfa-privacy-v1",
    },
  });

  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, {
    error:
      "Your DigiCamp wallet setup is incomplete. Contact DigiCamp support before creating a permanent funding account.",
    code: "PFA_WALLET_NOT_READY",
  });
  assert.equal(JSON.stringify(response.body).includes("wallet_missing"), false);
});

test("linked identity conflicts are explicit without exposing another account", async () => {
  const handler = activatePermanentFundingAccount({
    store: {},
    service: {
      async activate() {
        const error = new Error(
          "BVN belongs to alice@example.com on user secret_uid."
        );
        error.code = "PFA_BVN_ALREADY_LINKED";
        error.statusCode = 409;
        throw error;
      },
    },
    config: { consentVersion: "pfa-privacy-v1" },
    logger: createTestLogger(),
  });
  const response = await invokeHandler(handler, {
    auth: { uid: "student_1" },
    body: {
      clientRequestId: "pfa_request_12345",
      fullName: "Ada Student",
      email: "ada@example.com",
      identityType: "bvn",
      identityNumber: "12345678901",
      consentAccepted: true,
      consentVersion: "pfa-privacy-v1",
    },
  });

  assert.equal(response.statusCode, 409);
  assert.deepEqual(response.body, {
    error:
      "This BVN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.",
    code: "PFA_BVN_ALREADY_LINKED",
  });
  assert.equal(JSON.stringify(response.body).includes("alice"), false);
  assert.equal(JSON.stringify(response.body).includes("secret_uid"), false);
  assert.equal(JSON.stringify(response.body).includes("12345678901"), false);
});

test("admin provisioning reconciliation returns verified recovery state", async () => {
  let reconciledUid;
  const response = await invokeHandler(
    reconcilePermanentFundingProvisioningReview({
      service: {
        async reconcileProvisioningReview(uid) {
          reconciledUid = uid;
          return { state: "ACTIVE", accountVersion: 2 };
        },
      },
      logger: createTestLogger(),
    }),
    { auth: { uid: "admin_1" }, params: { uid: "student_1" } }
  );
  assert.equal(response.statusCode, 200);
  assert.equal(reconciledUid, "student_1");
  assert.equal(response.body.account.state, "ACTIVE");
});

test("closing provisioning review requires an auditable reason", async () => {
  const handler = closePermanentFundingProvisioningReview({
    service: { closeProvisioningReview: async () => ({ state: "ACTION_REQUIRED" }) },
    logger: createTestLogger(),
  });
  const response = await invokeHandler(handler, {
    auth: { uid: "admin_1" },
    params: { uid: "student_1" },
    body: { reason: "short" },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.code, "PFA_PROVISIONING_RESOLUTION_REASON_REQUIRED");
});

test("provider throttling returns Retry-After without exposing provider details", async () => {
  const response = await invokeHandler(
    activatePermanentFundingAccount({
      service: {
        activate: async () => ({ state: "RETRY_REQUIRED", retryAfterMs: 12_000 }),
      },
      store: {
        getPublicAccount: async () => ({
          status: "action_required",
          errorCode: "PFA_PROVIDER_BUSY",
          message: "Flutterwave is busy right now. Wait a moment and try again.",
        }),
      },
      config,
      logger: createTestLogger(),
    }),
    {
      user: { uid: "student_1" },
      body: {
        clientRequestId: "request_busy1234",
        fullName: "Ada Student",
        email: "ada@example.com",
        identityType: "nin",
        identityNumber: "12345678901",
        consentAccepted: true,
        consentVersion: "pfa-privacy-v1",
      },
    }
  );
  assert.equal(response.statusCode, 429);
  assert.equal(response.headers["Retry-After"], "12");
  assert.deepEqual(response.body, {
    error: "Flutterwave is busy right now. Wait a moment and try again.",
    code: "PFA_PROVIDER_BUSY",
    reasonCode: "PFA_PROVIDER_BUSY",
    userAction: "retry_after",
    retryAfterMs: 12_000,
  });
});
