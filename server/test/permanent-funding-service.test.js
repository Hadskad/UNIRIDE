const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createPermanentFundingAccountService,
  hasNextProviderPage,
  isRetryableProviderError,
  splitCustomerName,
} = require("../services/permanentFundingAccountService");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
} = require("../accountDeletionPolicy");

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

test("provider rejection names the selected credential without echoing it", async () => {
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

test("deactivation waits for provisioning to settle instead of orphaning an account", async () => {
  let stateChanged = false;
  const service = createPermanentFundingAccountService({
    store: {
      getAccount: async () => ({
        uid: "student_pending",
        state: "PROVISIONING_ACCOUNT",
        providerCustomerId: "cus_pending",
        providerVirtualAccountId: null,
      }),
      markDeactivated: async () => {
        stateChanged = true;
      },
    },
    config: config(),
  });

  await assert.rejects(
    service.deactivate("student_pending", { reason: "account_deletion" }),
    (error) =>
      error.code === "PFA_PROVISIONING_PENDING" && error.statusCode === 409
  );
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
