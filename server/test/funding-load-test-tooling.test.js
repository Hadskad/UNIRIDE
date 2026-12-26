const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  assertLoadTestEnvironment,
  runIdFromEnv,
  userCountFromEnv,
} = require("../scripts/seed-funding-load-users");
const {
  auditIntent,
  loadTestContext,
} = require("../scripts/audit-funding-load-run");

test("load-test tooling fails closed outside an explicitly confirmed project", () => {
  assert.throws(
    () =>
      assertLoadTestEnvironment({
        LOAD_TEST_TARGET_ENV: "production",
        GCLOUD_PROJECT: "prod-project",
        LOAD_TEST_CONFIRM_PROJECT: "prod-project",
      }),
    /LOAD_TEST_TARGET_ENV=staging/
  );
  assert.throws(
    () =>
      assertLoadTestEnvironment({
        LOAD_TEST_TARGET_ENV: "staging",
        GCLOUD_PROJECT: "staging-project",
        LOAD_TEST_CONFIRM_PROJECT: "different-project",
      }),
    /exactly match/
  );
  assert.equal(
    assertLoadTestEnvironment({
      LOAD_TEST_TARGET_ENV: "staging",
      GCLOUD_PROJECT: "staging-project",
      LOAD_TEST_CONFIRM_PROJECT: "staging-project",
    }),
    "staging-project"
  );
});

test("load-test run identifiers and user counts are strictly bounded", () => {
  assert.equal(runIdFromEnv({ LOAD_TEST_RUN_ID: "launch01" }), "launch01");
  assert.throws(() => runIdFromEnv({ LOAD_TEST_RUN_ID: "../prod" }), /1-20/);
  assert.equal(userCountFromEnv({ LOAD_TEST_USER_COUNT: "250" }), 250);
  assert.throws(() => userCountFromEnv({ LOAD_TEST_USER_COUNT: "5001" }), /between/);
});

test("audit context requires the same confirmed staging project", () => {
  assert.deepEqual(
    loadTestContext({
      LOAD_TEST_TARGET_ENV: "staging",
      GCLOUD_PROJECT: "staging-project",
      LOAD_TEST_CONFIRM_PROJECT: "staging-project",
      LOAD_TEST_RUN_ID: "launch01",
    }),
    {
      projectId: "staging-project",
      runId: "launch01",
      clientRequestPrefix: "load_launch01_",
    }
  );
});

test("load workload targets confirmed staging and the real Flutterwave path", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "load-tests", "deposit-flow.js"),
    "utf8"
  );
  assert.match(source, /LOAD_TEST_TARGET_ENV/);
  assert.match(source, /LOAD_TEST_CONFIRM_API_BASE_URL/);
  assert.match(source, /LOAD_TEST_CONFIRM_PROJECT/);
  assert.match(source, /'\.\/\.secrets\/users\.json'/);
  assert.doesNotMatch(source, /'\.\/load-tests\/\.secrets\/users\.json'/);
  assert.match(source, /wallet\/funding\/intents\?scope=unresolved&limit=1/);
  assert.doesNotMatch(source, /provider-simulator|__loadtest\/settle|FLW_API_BASE_URL/);
});

test("load workload fails closed when it cannot generate or authenticate the target load", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "load-tests", "deposit-flow.js"),
    "utf8"
  );
  assert.match(source, /http_req_failed:\s*\["?['"]?rate==0/);
  assert.match(source, /dropped_iterations:\s*\["?['"]?count==0/);
  assert.match(source, /deposit_authentication_failures_total:\s*\["?['"]?count==0/);
  assert.match(source, /deposit_initiated_total:\s*\["?['"]?count>0/);
  assert.match(source, /authenticationFailures\.add\(1\)/);
  assert.match(source, /initiatedTotal\.add\(1\)/);
});

test("certification holds 5x and returns to 1x before the soak", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "load-tests", "deposit-flow.js"),
    "utf8"
  );
  const spikeHold = source.indexOf("{ duration: '2m', target: launchRate * 5 }");
  const returnToLaunch = source.indexOf("{ duration: '10s', target: launchRate }");
  const soak = source.indexOf(
    "{ duration: __ENV.SOAK_DURATION || '1h', target: launchRate }"
  );
  assert.ok(spikeHold >= 0, "the 5x spike must be held");
  assert.ok(returnToLaunch > spikeHold, "the profile must return to 1x after 5x");
  assert.ok(soak > returnToLaunch, "the 1x transition must finish before the soak");
});

test("smoke records latency while only certification enforces latency budgets", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "..", "..", "load-tests", "deposit-flow.js"),
    "utf8"
  );
  assert.match(
    source,
    /const certificationLatencyThresholds = profile === 'certification'/
  );
  assert.match(source, /deposit_initiation_latency_ms: \['p\(95\)<2000'/);
  assert.match(source, /\.\.\.certificationLatencyThresholds/);
  assert.match(source, /initiationLatency\.add\(initiation\.timings\.duration\)/);
  assert.match(source, /manualCheckLatency\.add\(manualCheck\.timings\.duration\)/);
  assert.match(source, /statusReadLatency\.add\(statusResponse\.timings\.duration\)/);
  assert.match(
    source,
    /summaryTrendStats: \['min', 'avg', 'med', 'p\(90\)', 'p\(95\)', 'p\(99\)', 'max'\]/
  );
});

test("financial audit validates intent, deposit, ledger, and provider claim bindings", async () => {
  const documents = new Map([
    [
      "wallet_transactions/deposit_1",
      {
        status: "successful",
        credited: true,
        fundingStatus: "CREDITED",
        fundingIntentId: "fund_1",
        userId: "loadtest_launch01_00001",
        txRef: "loadtest-ref-1",
        requestedAmount: 1000,
        creditedAmount: 985,
        grossAmount: 1000,
        commissionAmount: 15,
        currency: "NGN",
        flutterwaveTransactionId: 1800000000000000,
      },
    ],
    [
      "wallet_ledger/ledger_deposit_1",
      {
        walletTransactionId: "deposit_1",
        userId: "loadtest_launch01_00001",
        amount: 985,
        grossAmount: 1000,
        commissionAmount: 15,
        currency: "NGN",
        flutterwaveTransactionId: 1800000000000000,
      },
    ],
    [
      "deposit_provider_transaction_claims/flutterwave_1800000000000000",
      {
        walletTransactionId: "deposit_1",
        fundingIntentId: "fund_1",
        userId: "loadtest_launch01_00001",
        provider: "flutterwave",
        providerTransactionId: 1800000000000000,
      },
    ],
  ]);
  const firestore = {
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              const data = documents.get(`${name}/${id}`);
              return { exists: data != null, data: () => data };
            },
          };
        },
      };
    },
  };
  const result = await auditIntent({
    firestore,
    snapshot: {
      id: "fund_1",
      data: () => ({
        intentId: "fund_1",
        userId: "loadtest_launch01_00001",
        depositId: "deposit_1",
        status: "CREDITED",
        txRef: "loadtest-ref-1",
        requestedAmount: 1000,
        creditedAmount: 985,
        providerTransactionId: 1800000000000000,
        creationLeaseOwner: null,
        reconciliationLeaseOwner: null,
      }),
    },
  });

  assert.deepEqual(result.errors, []);
  assert.equal(result.creditedAmount, 985);
});

test("financial audit rejects corrupt exact fee, net and ledger evidence", async () => {
  const { normalizeFunding } = require("../money");
  const exact = { grossAmountKobo: 100, digiCampFeeKobo: 0, netDepositKobo: 100, providerFeeKobo: 0,
    remainderBeforeKobo: 25, remainderAfterKobo: 25, normalization: normalizeFunding("1.00") };
  const deposit = { ...exact, credited: true, status: "successful", fundingStatus: "CREDITED", fundingIntentId: "fund",
    userId: "user", txRef: "ref", requestedAmount: 1, grossAmount: 1, commissionAmount: 0, creditedAmount: 1,
    currency: "NGN", flutterwaveTransactionId: 123 };
  const ledger = { ...exact, walletTransactionId: "dep", userId: "user", amount: 1, grossAmount: 1,
    commissionAmount: 0, currency: "NGN", flutterwaveTransactionId: 123 };
  const claim = { walletTransactionId: "dep", fundingIntentId: "fund", userId: "user",
    provider: "flutterwave", providerTransactionId: 123 };
  const documents = new Map([["wallet_transactions/dep", deposit], ["wallet_ledger/ledger_dep", ledger],
    ["deposit_provider_transaction_claims/flutterwave_123", claim]]);
  const firestore = { collection: (name) => ({ doc: (id) => ({ get: async () => {
    const data = documents.get(name + "/" + id);
    return { exists: !!data, data: () => data };
  } }) }) };
  const snapshot = { id: "fund", data: () => ({ intentId: "fund", depositId: "dep", userId: "user",
    status: "CREDITED", txRef: "ref", requestedAmount: 1, creditedAmount: 1, providerTransactionId: 123 }) };
  const audit = () => auditIntent({ firestore, snapshot });
  assert.deepEqual((await audit()).errors, []);
  deposit.netDepositKobo = 999;
  assert.ok((await audit()).errors.some((error) => error.includes("exact deposit")));
  deposit.netDepositKobo = 100;
  deposit.providerFeeKobo = 2;
  assert.ok((await audit()).errors.some((error) => error.includes("exact deposit")));
  deposit.providerFeeKobo = 0;
  ledger.netDepositKobo = 999;
  assert.ok((await audit()).errors.some((error) => error.includes("exact deposit")));
});
