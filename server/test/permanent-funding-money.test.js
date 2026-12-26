const test = require("node:test");
const assert = require("node:assert/strict");

const {
  lagosLimitKeys,
  parseNgnToKobo,
  parseProviderFeesToKobo,
} = require("../permanentFundingMoney");
const { permanentFundingConfig } = require("../permanentFundingConfig");

test("NGN values are converted to exact integer kobo without float drift", () => {
  assert.equal(parseNgnToKobo("0.01"), 1);
  assert.equal(parseNgnToKobo("1250.75"), 125075);
  assert.equal(parseNgnToKobo(5000), 500000);
  assert.equal(
    parseProviderFeesToKobo([{ amount: "10.25" }, { amount: 2 }]),
    1225
  );
  for (const invalid of [0, -1, "1e3", "NGN 20", NaN]) {
    assert.throws(() => parseNgnToKobo(invalid), /money amount/);
  }
});

test("daily and monthly counters use Africa/Lagos calendar boundaries", () => {
  assert.deepEqual(lagosLimitKeys(new Date("2026-01-31T22:59:59.000Z")), {
    dayKey: "20260131",
    monthKey: "202601",
  });
  assert.deepEqual(lagosLimitKeys(new Date("2026-01-31T23:00:00.000Z")), {
    dayKey: "20260201",
    monthKey: "202602",
  });
});

test("activation fails closed until valid daily and monthly limits are configured", () => {
  const identitySecurity = {
    RELEASE_ENV: "test",
    PFA_IDENTITY_HMAC_KEYRING_JSON: JSON.stringify({
      current: "v1",
      keys: { v1: Buffer.alloc(32, 7).toString("base64") },
    }),
  };
  const missing = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    ...identitySecurity,
  });
  assert.equal(missing.requestedActivationEnabled, true);
  assert.equal(missing.limitsReady, false);
  assert.equal(missing.activationEnabled, false);

  const configured = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_AUTO_CREDIT_MAX_NGN: "20000",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
    ...identitySecurity,
  });
  assert.equal(configured.activationEnabled, true);
  assert.equal(configured.perTransactionLimitNaira, 20000);
  assert.equal(configured.dailyLimitNaira, 100000);
  assert.equal(configured.monthlyLimitNaira, 1000000);
  assert.equal(configured.provisioningTimingReady, true);

  const unsafeTiming = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
    PFA_ACTIVATION_REQUEST_BUDGET_MS: "40000",
    PFA_PROVISIONING_FOREGROUND_DEADLINE_MS: "30000",
    ...identitySecurity,
  });
  assert.equal(unsafeTiming.provisioningTimingReady, false);
  assert.equal(unsafeTiming.activationEnabled, false);
  assert.equal(unsafeTiming.activationRequestBudgetMs, 20000);
  assert.equal(unsafeTiming.provisioningForegroundDeadlineMs, 25000);
  assert.equal(unsafeTiming.provisioningResumeAfterMs, 90000);

  const unsafe = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_AUTO_CREDIT_MAX_NGN: "20000",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "10000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "5000",
    ...identitySecurity,
  });
  assert.equal(unsafe.activationEnabled, false);

  const misspelledFlag = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLE: "true",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
    ...identitySecurity,
  });
  assert.equal(misspelledFlag.requestedActivationEnabled, false);
  assert.equal(misspelledFlag.activationEnabled, false);

  const missingIdentitySecurity = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    RELEASE_ENV: "test",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
  });
  assert.equal(missingIdentitySecurity.identityClaimsReady, false);
  assert.equal(missingIdentitySecurity.activationEnabled, false);

  const misspelledEnvironment = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    RELEASE_ENV: "prodution",
    PFA_IDENTITY_HMAC_KEYRING_JSON:
      identitySecurity.PFA_IDENTITY_HMAC_KEYRING_JSON,
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
  });
  assert.equal(misspelledEnvironment.identityClaimsReady, false);
  assert.equal(misspelledEnvironment.activationEnabled, false);
});
