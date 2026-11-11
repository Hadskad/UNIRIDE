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
  for (const invalid of [0, -1, "1.001", "1e3", "NGN 20", NaN]) {
    assert.throws(() => parseNgnToKobo(invalid), /NGN amount|valid NGN/);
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
  const missing = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
  });
  assert.equal(missing.requestedActivationEnabled, true);
  assert.equal(missing.limitsReady, false);
  assert.equal(missing.activationEnabled, false);

  const configured = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_AUTO_CREDIT_MAX_NGN: "20000",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
  });
  assert.equal(configured.activationEnabled, true);
  assert.equal(configured.perTransactionLimitNaira, 20000);
  assert.equal(configured.dailyLimitNaira, 100000);
  assert.equal(configured.monthlyLimitNaira, 1000000);

  const unsafe = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_AUTO_CREDIT_MAX_NGN: "20000",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "10000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "5000",
  });
  assert.equal(unsafe.activationEnabled, false);

  const misspelledFlag = permanentFundingConfig({
    PERMANENT_FUNDING_ACTIVATION_ENABLED: "true",
    PFA_DAILY_AUTO_CREDIT_MAX_NGN: "100000",
    PFA_MONTHLY_AUTO_CREDIT_MAX_NGN: "1000000",
  });
  assert.equal(misspelledFlag.requestedActivationEnabled, false);
  assert.equal(misspelledFlag.activationEnabled, false);
});
