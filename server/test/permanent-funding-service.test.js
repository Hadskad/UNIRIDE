const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createPermanentFundingAccountService,
  classifyProviderError,
  hasNextProviderPage,
  isRetryableProviderError,
  splitCustomerName,
} = require("../services/permanentFundingAccountService");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
} = require("../accountDeletionPolicy");
const { publicAccount } = require("../permanentFundingAccountStore");

function config(overrides = {}) {
  return {
    activationEnabled: true,
    identityClaimsReady: true,
    releaseEnv: "test",
    identityKeyring: {
      current: "v1",
      keys: new Map([["v1", Buffer.alloc(32, 7)]]),
    },
    limitsReady: true,
    processingMode: "auto",
    perTransactionLimitNaira: 20000,
    dailyLimitNaira: 100000,
    monthlyLimitNaira: 1000000,
    providerRequestsPerMinute: 400,
    ...overrides,
  };
}

test("activation sends identity only to Flutterwave and persists no raw NIN/BVN", async () => {
  const calls = [];
  let account = null;
  const store = {
    async reserveActivation(input) {
      calls.push(["reserve", input]);
      assert.equal(Object.hasOwn(input, "identityNumber"), false);
      assert.equal(input.identityClaims.length, 1);
      assert.match(input.identityClaims[0].claimId, /^[a-f0-9]{64}$/);
      account = {
        uid: input.uid,
        state: "PROVISIONING_CUSTOMER",
        reference: input.reference,
        customerIdempotencyKey: input.customerIdempotencyKey,
        accountIdempotencyKey: input.accountIdempotencyKey,
        traceId: input.traceId,
        providerCustomerId: null,
      };
      return { account };
    },
    async reserveProviderCapacity() {
      return { granted: true, retryAfterMs: 0 };
    },
    async markCustomerCreated({ uid, customerId }) {
      account = { ...account, uid, providerCustomerId: customerId };
      return account;
    },
    async markActive({ uid, providerAccount }) {
      calls.push(["active", uid, providerAccount]);
      return { ...account, state: "ACTIVE", providerAccount };
    },
  };
  const flutterwave = {
    async createV4Customer(input) {
      calls.push(["customer", input]);
      return { id: "cus_123" };
    },
    async createStaticVirtualAccount(input) {
      calls.push(["account", input]);
      return {
        id: "va_123",
        reference: input.reference,
        account_number: "1234567890",
      };
    },
    async listVirtualAccounts() {
      return { data: [] };
    },
    async retrieveV4Charge() {},
  };
  const service = createPermanentFundingAccountService({
    store,
    flutterwave,
    config: config(),
  });

  const result = await service.activate({
    uid: "student_1",
    clientRequestId: "request_12345",
    fullName: "Ada Lovelace Student",
    email: "ada@example.com",
    identityType: "nin",
    identityNumber: "12345678901",
    consentVersion: "pfa-privacy-v1",
  });

  assert.equal(result.state, "ACTIVE");
  const reservationCall = calls.find(([name]) => name === "reserve")[1];
  assert.equal(
    reservationCall.foregroundDeadlineAt.getTime() -
      reservationCall.firstRecoveryAt.getTime(),
    4_000
  );
  assert.equal(
    reservationCall.reconciliationDeadlineAt.getTime() -
      reservationCall.foregroundDeadlineAt.getTime(),
    275_000
  );
  assert.equal(
    reservationCall.resumeAvailableAt.getTime() -
      reservationCall.foregroundDeadlineAt.getTime(),
    65_000
  );
  assert.deepEqual(splitCustomerName("Ada Lovelace Student"), {
    firstName: "Ada",
    lastName: "Lovelace Student",
  });
  const accountCall = calls.find(([name]) => name === "account")[1];
  assert.equal(accountCall.identityNumber, "12345678901");
  assert.equal(accountCall.narration, "DigiCamp - Ada Lovelace Student");
  const serializedStoreCalls = JSON.stringify(
    calls.filter(([name]) => name === "reserve" || name === "active")
  );
  assert.equal(serializedStoreCalls.includes("12345678901"), false);
});

test("provider validation messages are preserved without echoing identity", async () => {
  let actionRequired;
  const account = {
    uid: "student_1",
    state: "PROVISIONING_ACCOUNT",
    reference: "PFA-provider-rejection",
    accountIdempotencyKey: "account_student_1",
    traceId: "trace_student_1",
    providerCustomerId: "cus_student_1",
  };
  const store = {
    reserveActivation: async () => ({ account }),
    reserveProviderCapacity: async () => ({ granted: true }),
    async markActionRequired(input) {
      actionRequired = input;
      return { ...account, state: "ACTION_REQUIRED" };
    },
  };
  const providerError = new Error("provider validation failed");
  providerError.statusCode = 400;
  providerError.code = "INVALID_IDENTITY";
  const service = createPermanentFundingAccountService({
    store,
    flutterwave: {
      createV4Customer: async () => ({ id: "unused" }),
      createStaticVirtualAccount: async () => {
        throw providerError;
      },
      listVirtualAccounts: async () => ({ data: [] }),
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  const result = await service.activate({
    uid: "student_1",
    clientRequestId: "request_12345",
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    identityType: "bvn",
    identityNumber: "12345678901",
    consentVersion: "pfa-privacy-v1",
  });

  assert.equal(result.state, "ACTION_REQUIRED");
  assert.equal(
    actionRequired.message,
    "Flutterwave could not verify this BVN. Check that the BVN and full name are correct, then try again."
  );
  assert.equal(actionRequired.message.includes("12345678901"), false);
});

test("verified V4 charges are mapped by customer and credited exactly through the store", async () => {
  let credited;
  const account = {
    uid: "student_1",
    providerCustomerId: "cus_123",
    providerVirtualAccountId: "va_123",
  };
  const store = {
    hasDeposit: async () => false,
    reserveProviderCapacity: async () => ({ granted: true }),
    getAccountByCustomerId: async (id) => (id === "cus_123" ? account : null),
    async creditVerifiedCharge(input) {
      credited = input;
      return { status: "successful", creditedAmount: 5000 };
    },
  };
  const charge = {
    id: "chg_123456",
    status: "succeeded",
    amount: "5000.25",
    currency: "NGN",
    reference: "payment-reference",
    customer_id: "cus_123",
    payment_method_details: { type: "bank_transfer" },
  };
  const service = createPermanentFundingAccountService({
    store,
    flutterwave: {
      createV4Customer() {},
      createStaticVirtualAccount() {},
      listVirtualAccounts() {},
      retrieveV4Charge: async () => charge,
    },
    config: config(),
  });

  assert.deepEqual(await service.processChargeId("chg_123456"), {
    status: "successful",
    creditedAmount: 5000,
  });
  assert.equal(credited.account, account);
  assert.equal(credited.charge, charge);
  assert.equal(credited.config.processingMode, "auto");
});

test("non-NGN, unsuccessful, and unknown-customer charges never reach wallet credit", async () => {
  let credited = false;
  const base = {
    id: "chg_123456",
    status: "succeeded",
    amount: "100",
    currency: "NGN",
    reference: "payment-reference",
    customer_id: "unknown_customer",
    payment_method_details: { type: "bank_transfer" },
  };
  let charge = base;
  const store = {
    hasDeposit: async () => false,
    reserveProviderCapacity: async () => ({ granted: true }),
    getAccountByCustomerId: async () => null,
    creditVerifiedCharge: async () => {
      credited = true;
    },
  };
  const service = createPermanentFundingAccountService({
    store,
    flutterwave: {
      createV4Customer() {},
      createStaticVirtualAccount() {},
      listVirtualAccounts() {},
      retrieveV4Charge: async () => charge,
    },
    config: config(),
  });

  await assert.rejects(
    service.processChargeId(base.id),
    (error) => error.code === "PFA_CUSTOMER_NOT_FOUND" && error.terminal === true
  );
  charge = { ...base, customer_id: "cus_123", currency: "USD" };
  await assert.rejects(
    service.processChargeId(base.id),
    (error) =>
      /currency is not NGN/.test(error.message) && error.terminal === true
  );
  charge = { ...base, customer_id: "cus_123", status: "failed" };
  await assert.rejects(
    service.processChargeId(base.id),
    (error) => error.code === "PFA_CHARGE_NOT_SUCCEEDED" && !error.retryable
  );
  store.getAccountByCustomerId = async () => ({ uid: "student_1" });
  for (const flag of ["refunded", "disputed"]) {
    charge = { ...base, customer_id: "cus_123", [flag]: true };
    await assert.rejects(service.processChargeId(base.id), { code: "PFA_CHARGE_REFUNDED_OR_DISPUTED" });
  }
  assert.equal(credited, false);
});

test("review approval retrieves verified provider evidence and stops on a refund", async () => {
  const calls = [];
  let charge = { id: "chg_review", customer_id: "cus_review", reference: "ref_review", amount: "10.005",
    fees: [], status: "succeeded", currency: "NGN", payment_method_details: { type: "bank_transfer" } };
  const service = createPermanentFundingAccountService({
    store: {
      reserveProviderCapacity: async () => ({ granted: true }),
      getAccountByCustomerId: async () => ({ uid: "student" }),
      approveReviewDeposit: async (input) => { calls.push(input); return { status: "successful" }; },
    },
    flutterwave: { createV4Customer() {}, createStaticVirtualAccount() {}, listVirtualAccounts() {},
      retrieveV4Charge: async () => charge },
    config: config(),
  });
  const input = { chargeId: charge.id, adminId: "finance", reason: "Reviewed provider evidence" };
  assert.equal((await service.approveReviewDeposit(input)).status, "successful");
  assert.deepEqual(calls[0], { ...input, reverifiedCharge: charge });
  charge = { ...charge, refunded: true };
  await assert.rejects(service.approveReviewDeposit(input), { code: "PFA_CHARGE_REFUNDED_OR_DISPUTED" });
  assert.equal(calls.length, 1);
});

test("provider create timeouts reconcile and pagination trusts authoritative totals", () => {
  assert.equal(
    isRetryableProviderError({
      statusCode: 400,
      responseBody: { error: { code: "10503" } },
    }),
    true
  );
  assert.equal(
    hasNextProviderPage(
      { data: Array(10), pageInfo: { total_pages: 3 } },
      1,
      50
    ),
    true
  );
  assert.equal(
    hasNextProviderPage(
      { data: Array(10), pageInfo: { total_pages: 3 } },
      3,
      50
    ),
    false
  );
  assert.equal(hasNextProviderPage({ data: Array(50) }, 1, 50), true);
  assert.equal(hasNextProviderPage({ data: Array(10) }, 1, 50), false);
});

test("provisioning lookup paginates and matches both reference and customer", async () => {
  const pages = [];
  const account = {
    uid: "student_lookup",
    reference: "PFA-lookup-reference",
    providerCustomerId: "cus_lookup",
    traceId: "8".repeat(64),
  };
  const service = createPermanentFundingAccountService({
    store: {
      reserveProviderCapacity: async () => ({ granted: true }),
    },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async ({ page }) => {
        pages.push(page);
        return page === 1
          ? {
            data: [{
              id: "va_wrong_customer",
              reference: "PFA-unrelated-reference",
              customer_id: "cus_other",
              account_type: "static",
            }],
            pageInfo: { total_pages: 2 },
          }
          : {
            data: [{
              id: "va_lookup",
              reference: account.reference,
              customer_id: account.providerCustomerId,
              account_type: "STATIC",
            }],
            pageInfo: { total_pages: 2 },
          };
      },
      retrieveV4Charge: async () => ({}),
    },
    config: config({ reconciliationMaxPages: 5 }),
  });

  assert.equal((await service.findProvisionedAccount(account)).id, "va_lookup");
  assert.deepEqual(pages, [1, 2]);
});

test("provisioning inspection deduplicates a provider record repeated across pages", async () => {
  const account = {
    uid: "student_duplicate_page",
    reference: "PFA-duplicate-page-reference",
    providerCustomerId: "cus_duplicate_page",
    traceId: "5".repeat(64),
  };
  const providerAccount = {
    id: "va_duplicate_page",
    reference: account.reference,
    customer_id: account.providerCustomerId,
    account_type: "STATIC",
    account_number: "1234567890",
  };
  const service = createPermanentFundingAccountService({
    store: { reserveProviderCapacity: async () => ({ granted: true }) },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async ({ page }) => ({
        data: [providerAccount],
        pageInfo: { total_pages: 2, current_page: page },
      }),
      retrieveV4Charge: async () => ({}),
    },
    config: config({ reconciliationMaxPages: 5 }),
  });

  assert.deepEqual(await service.inspectProvisionedAccount(account), {
    outcome: "exact_match",
    account: providerAccount,
  });
});

test("provisioning inspection reports ownership evidence instead of treating it as absent", async () => {
  const account = {
    uid: "student_conflict",
    reference: "PFA-conflict-reference",
    providerCustomerId: "cus_expected",
    traceId: "7".repeat(64),
  };
  const service = createPermanentFundingAccountService({
    store: { reserveProviderCapacity: async () => ({ granted: true }) },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async () => ({
        data: [{
          id: "va_other_owner",
          reference: account.reference,
          customer_id: "cus_other",
          account_type: "static",
        }],
        pageInfo: { total_pages: 1 },
      }),
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  assert.deepEqual(await service.inspectProvisionedAccount(account), {
    outcome: "ownership_mismatch",
    account: null,
  });
});

test("foreground provisioning lookup defers before its response deadline", async () => {
  let lookupCalls = 0;
  const service = createPermanentFundingAccountService({
    store: { reserveProviderCapacity: async () => ({ granted: true }) },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async () => {
        lookupCalls += 1;
        return { data: [], pageInfo: { total_pages: 1 } };
      },
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  await assert.rejects(
    service.inspectProvisionedAccount(
      {
        uid: "student_deadline",
        reference: "PFA-deadline-reference",
        providerCustomerId: "cus_deadline",
        traceId: "6".repeat(64),
      },
      { deadlineAtMs: Date.now() + 500 }
    ),
    (error) => error.code === "PFA_PROVISIONING_LOOKUP_DEFERRED" &&
      error.providerTransportError === true
  );
  assert.equal(lookupCalls, 0);
});

test("provider error classification retries only typed provider uncertainty", () => {
  assert.equal(classifyProviderError({ statusCode: 0, message: "store failed" }), "internal");
  assert.equal(
    classifyProviderError({
      statusCode: 408,
      provider: "flutterwave",
      providerTransportError: true,
      code: "FLW_REQUEST_TIMEOUT",
    }),
    "ambiguous"
  );
  assert.equal(classifyProviderError({ statusCode: 403, provider: "flutterwave" }), "provider_configuration");
  assert.equal(classifyProviderError({ statusCode: 404, provider: "flutterwave" }), "provider_configuration");
  assert.equal(classifyProviderError({ statusCode: 409, provider: "flutterwave" }), "conflict");
});

test("pending public accounts expose safe server-directed polling only", () => {
  const result = publicAccount({
    state: "PROVISIONING_REVIEW",
    publicStatus: "pending",
    accountVersion: 2,
    identityType: "nin",
    identityClaimId: "secret-claim",
    reference: "PFA-secret-reference",
    providerCustomerId: "cus_secret",
    foregroundDeadlineAt: new Date(Date.now() - 1_000),
    nextAttemptAt: null,
    updatedAt: new Date(),
  });
  assert.equal(result.status, "pending");
  assert.equal(result.phase, "manual_review");
  assert.equal(result.canLeave, true);
  assert.equal(result.nextPollAfterMs, 30_000);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("secret-claim"), false);
  assert.equal(serialized.includes("secret-reference"), false);
  assert.equal(serialized.includes("cus_secret"), false);
});

test("uncertain provisioning becomes resumable after the approved grace period", () => {
  const result = publicAccount({
    state: "RECONCILING_CREATE",
    publicStatus: "pending",
    accountVersion: 2,
    identityType: "nin",
    identityClaimId: "secret-claim",
    reference: "PFA-secret-reference",
    providerCustomerId: "cus_secret",
    provisioningStartedAt: new Date(Date.now() - 100_000),
    resumeAvailableAt: new Date(Date.now() - 1_000),
    foregroundDeadlineAt: new Date(Date.now() - 70_000),
    nextAttemptAt: new Date(Date.now() + 10_000),
    updatedAt: new Date(),
  });

  assert.equal(result.status, "action_required");
  assert.equal(result.reasonCode, "PFA_CONFIRMATION_UNAVAILABLE");
  assert.equal(result.userAction, "reenter_identity");
  assert.match(result.message, /Re-enter your NIN/);
  assert.equal(JSON.stringify(result).includes("secret-reference"), false);
});

test("a generic provider conflict without contradictory evidence keeps reconciling", async () => {
  let pending;
  const account = {
    uid: "student_generic_conflict",
    state: "PROVISIONING_ACCOUNT",
    accountVersion: 1,
    fullName: "Ada Student",
    email: "ada@example.com",
    reference: "PFA-generic-conflict",
    accountIdempotencyKey: "a".repeat(64),
    customerIdempotencyKey: "b".repeat(64),
    traceId: "c".repeat(64),
    providerCustomerId: "cus_conflict",
    provisioningStartedAt: new Date(),
    reconciliationDeadlineAt: new Date(Date.now() + 300_000),
  };
  const providerError = new Error("conflict");
  providerError.statusCode = 409;
  providerError.provider = "flutterwave";
  const service = createPermanentFundingAccountService({
    store: {
      reserveActivation: async () => ({ account }),
      reserveProviderCapacity: async () => ({ granted: true }),
      markProvisioningReview: async () => {
        throw new Error("generic conflicts must not enter review");
      },
      markReconciliationPending: async (input) => {
        pending = input;
        return { ...account, state: "RECONCILING_CREATE" };
      },
    },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => { throw providerError; },
      listVirtualAccounts: async () => ({ data: [], pageInfo: { total_pages: 1 } }),
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  const result = await service.activate({
    uid: account.uid,
    clientRequestId: "request_generic_conflict",
    fullName: account.fullName,
    email: account.email,
    identityType: "nin",
    identityNumber: "12345678901",
    consentVersion: "pfa-privacy-v1",
  });
  assert.equal(result.state, "RECONCILING_CREATE");
  assert.equal(pending.code, "HTTP_409");
});

test("ambiguous virtual-account creation replays once with the exact provider identity", async () => {
  const calls = [];
  const account = {
    uid: "student_replay",
    state: "PROVISIONING_ACCOUNT",
    accountVersion: 1,
    fullName: "Ada Student",
    email: "ada@example.com",
    reference: "PFA-replay123",
    accountIdempotencyKey: "a".repeat(64),
    customerIdempotencyKey: "b".repeat(64),
    traceId: "c".repeat(64),
    providerCustomerId: "cus_replay",
    provisioningStartedAt: new Date(),
  };
  const store = {
    reserveActivation: async () => ({ account }),
    reserveProviderCapacity: async () => ({ granted: true }),
    markActive: async ({ providerAccount }) => ({ ...account, state: "ACTIVE", providerAccount }),
  };
  const flutterwave = {
    createV4Customer: async () => ({ id: "unused" }),
    async createStaticVirtualAccount(input) {
      calls.push(input);
      if (calls.length === 1) {
        const error = new Error("socket closed");
        error.statusCode = 0;
        error.provider = "flutterwave";
        error.providerTransportError = true;
        throw error;
      }
      return { id: "va_replay", reference: input.reference };
    },
    listVirtualAccounts: async () => ({ data: [] }),
    retrieveV4Charge: async () => ({}),
  };
  const service = createPermanentFundingAccountService({
    store,
    flutterwave,
    config: config({ activationProviderTimeoutMs: 8_000 }),
  });

  const result = await service.activate({
    uid: account.uid,
    clientRequestId: "request_replay123",
    fullName: account.fullName,
    email: account.email,
    identityType: "nin",
    identityNumber: "12345678901",
    consentVersion: "pfa-privacy-v1",
  });

  assert.equal(result.state, "ACTIVE");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].reference, calls[1].reference);
  assert.equal(calls[0].idempotencyKey, calls[1].idempotencyKey);
  assert.equal(calls[0].identityNumber, calls[1].identityNumber);
});

test("provider throttling retains the identity reservation for same-key retry", async () => {
  let retryRequired;
  const account = {
    uid: "student_busy",
    state: "PROVISIONING_ACCOUNT",
    accountVersion: 1,
    fullName: "Ada Student",
    email: "ada@example.com",
    reference: "PFA-busy1234",
    accountIdempotencyKey: "e".repeat(64),
    customerIdempotencyKey: "f".repeat(64),
    traceId: "1".repeat(64),
    providerCustomerId: "cus_busy",
    provisioningStartedAt: new Date(),
  };
  const service = createPermanentFundingAccountService({
    store: {
      reserveActivation: async () => ({ account }),
      reserveProviderCapacity: async () => ({ granted: true }),
      async markRetryRequired(input) {
        retryRequired = input;
        return { ...account, state: "RETRY_REQUIRED", retryAfterMs: input.retryAfterMs };
      },
    },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => {
        const error = new Error("rate limited");
        error.statusCode = 429;
        error.retryAfterMs = 12_000;
        error.provider = "flutterwave";
        throw error;
      },
      listVirtualAccounts: async () => ({ data: [] }),
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  const result = await service.activate({
    uid: account.uid,
    clientRequestId: "request_busy1234",
    fullName: account.fullName,
    email: account.email,
    identityType: "nin",
    identityNumber: "12345678901",
    consentVersion: "pfa-privacy-v1",
  });
  assert.equal(result.state, "RETRY_REQUIRED");
  assert.equal(retryRequired.code, "PFA_PROVIDER_BUSY");
  assert.equal(retryRequired.retryAfterMs, 12_000);
});

test("expired provisioning uncertainty becomes safely resumable without releasing identity", async () => {
  let retry;
  const account = {
    uid: "student_review",
    state: "RECONCILING_CREATE",
    accountVersion: 3,
    reference: "PFA-review123",
    traceId: "d".repeat(64),
    providerCustomerId: "cus_review",
    provisioningStartedAt: new Date(Date.now() - 301_000),
    reconciliationDeadlineAt: new Date(Date.now() - 1_000),
  };
  const service = createPermanentFundingAccountService({
    store: {
      reserveProviderCapacity: async () => ({ granted: true }),
      async markRetryRequired(input) {
        retry = input;
        return { ...account, state: "RETRY_REQUIRED" };
      },
    },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async () => ({ data: [] }),
      retrieveV4Charge: async () => ({}),
    },
    config: config({ provisioningReconciliationDeadlineMs: 300_000 }),
  });

  const result = await service.reconcileProvisioning(account);
  assert.equal(result.state, "RETRY_REQUIRED");
  assert.equal(retry.code, "PFA_CONFIRMATION_UNAVAILABLE");
  assert.equal(retry.userAction, "reenter_identity");
  assert.equal(Object.hasOwn(retry, "releaseIdentity"), false);
});

test("provider configuration failures remain resumable and do not enter user review", async () => {
  const account = {
    uid: "student_provider_config_review",
    state: "RECONCILING_CREATE",
    accountVersion: 1,
    reference: "PFA-provider-config-review",
    traceId: "9".repeat(64),
    providerCustomerId: "cus_provider_config_review",
    provisioningStartedAt: new Date(),
  };
  const service = createPermanentFundingAccountService({
    store: {
      reserveProviderCapacity: async () => ({ granted: true }),
      markRetryRequired: async (input) => ({
        ...account,
        ...input,
        state: "RETRY_REQUIRED",
      }),
    },
    flutterwave: {
      createV4Customer: async () => ({}),
      createStaticVirtualAccount: async () => ({}),
      listVirtualAccounts: async () => {
        const error = new Error("Forbidden");
        error.statusCode = 403;
        error.provider = "flutterwave";
        throw error;
      },
      retrieveV4Charge: async () => ({}),
    },
    config: config(),
  });

  const result = await service.reconcileProvisioning(account);
  assert.equal(result.state, "RETRY_REQUIRED");
  assert.equal(result.code, "PFA_SERVICE_UNAVAILABLE");
  assert.equal(result.userAction, "retry_after");
});

test("deactivation waits for provisioning to settle instead of orphaning an account", async () => {
  let stateChanged = false;
  let currentState = "PROVISIONING_ACCOUNT";
  const service = createPermanentFundingAccountService({
    store: {
      getAccount: async () => ({
        uid: "student_pending",
        state: currentState,
        providerCustomerId: "cus_pending",
        providerVirtualAccountId: null,
      }),
      markDeactivated: async () => {
        stateChanged = true;
      },
    },
    config: config(),
  });

  for (const state of [
    "PROVISIONING_ACCOUNT",
    "PROVISIONING_REVIEW",
    "RETRY_REQUIRED",
  ]) {
    currentState = state;
    await assert.rejects(
      service.deactivate("student_pending", { reason: "account_deletion" }),
      (error) =>
        error.code === "PFA_PROVISIONING_PENDING" && error.statusCode === 409
    );
  }
  assert.equal(stateChanged, false);
});

test("account deletion converts a previously replaced account before claim purge", async () => {
  let account = {
    uid: "student_replaced",
    state: "DEACTIVATED",
    deactivationReason: "account_replacement",
    providerStatus: "inactive",
    providerVirtualAccountId: "va_replaced",
  };
  let transition;
  const service = createPermanentFundingAccountService({
    store: {
      getAccount: async () => account,
      async markDeactivated(uid, options) {
        transition = { uid, options };
        account = {
          ...account,
          deactivationReason: options.reason,
        };
      },
    },
    config: config(),
  });

  const result = await service.deactivate("student_replaced", {
    reason: "account_deletion",
  });
  assert.deepEqual(transition, {
    uid: "student_replaced",
    options: {
      reason: "account_deletion",
      actorId: null,
      actorReason: null,
    },
  });
  assert.equal(result.deactivationReason, "account_deletion");
});

test("account deletion stops before PII purge when a verified charge cancels it", async () => {
  let purged = false;
  const account = {
    uid: "student_deleting",
    state: "ACTIVE",
    providerCustomerId: "cus_deleting",
    providerVirtualAccountId: "van_deleting",
  };
  const store = {
    getAccount: async () => account,
    markDeactivationRequested: async () => {},
    markDeactivated: async () => {},
    reserveProviderCapacity: async () => ({ granted: true }),
    hasDeposit: async () => false,
    getAccountByCustomerId: async () => account,
    creditVerifiedCharge: async () => ({
      status: "successful",
      deletionCancelled: true,
    }),
    wasDeletionCancelledForFunds: async () => true,
    hasFinalizedFundingDeletion: async () => false,
    listCustomerIdsForDeletion: async () => [account.providerCustomerId],
    hasUnresolvedDeposits: async () => false,
    purgePiiForDeletion: async () => {
      purged = true;
    },
  };
  const flutterwave = {
    createV4Customer() {},
    createStaticVirtualAccount() {},
    listVirtualAccounts() {},
    deactivateVirtualAccount: async () => ({}),
    retrieveVirtualAccount: async () => ({ id: account.providerVirtualAccountId, status: "inactive" }),
    listV4Charges: async () => ({
      data: [{ id: "chg_deleting" }],
      pageInfo: { total_pages: 1 },
    }),
    retrieveV4Charge: async () => ({
      id: "chg_deleting",
      status: "succeeded",
      amount: "50",
      fees: [],
      currency: "NGN",
      reference: "deletion-reference",
      customer_id: "cus_deleting",
      payment_method_details: { type: "bank_transfer" },
    }),
  };
  const service = createPermanentFundingAccountService({
    store,
    flutterwave,
    config: config(),
  });

  await assert.rejects(
    service.prepareAccountDeletion(account.uid),
    (error) => error.code === ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
  );
  assert.equal(purged, false);
});
