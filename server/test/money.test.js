const test = require("node:test");
const assert = require("node:assert/strict");
const money = require("../money");

test("provider decimal source, half-up ties and exact fee aggregation", () => {
  money.assertMoneyRuntime();
  const decoded = money.parseProviderJson('{"amount":1.005,"charged_amount":1.004,"id":123,"fee":1e-3}');
  assert.equal(decoded.amount, "1.005");
  assert.equal(decoded.id, 123);
  assert.equal(decoded.fee, "0.001");
  assert.equal(money.normalizeProviderAmount(decoded.amount).amountKobo, 101);
  assert.equal(money.normalizeProviderAmount(decoded.charged_amount).amountKobo, 100);
  const normalized = money.normalizeFunding("100.005", [{ amount: "0.005" }, { amount: "0.005" }]);
  assert.equal(normalized.providerFees.amountKobo, 1);
  assert.equal(normalized.principal.amountKobo, 10001);
  assert.equal(normalized.clearingRoundingDifferenceNgn, "0.005");
  assert.deepEqual(money.validateFundingNormalization(JSON.parse(JSON.stringify(normalized))), normalized);
  assert.throws(() => money.validateFundingNormalization({
    ...normalized, principal: { ...normalized.principal, amountKobo: 1 },
  }));
});

test("checked arithmetic rejects unsafe values and preserves exact commissions", () => {
  assert.equal(money.wholeNairaToKobo(money.MAX_WHOLE_NAIRA), 9007199254740900);
  assert.throws(() => money.wholeNairaToKobo(money.MAX_WHOLE_NAIRA + 1));
  assert.throws(() => money.add(Number.MAX_SAFE_INTEGER, 1));
  assert.throws(() => money.addWholeNaira(money.MAX_WHOLE_NAIRA, 1));
  assert.throws(() => money.addWholeNaira(-1, 1));
  assert.equal(money.addWholeNaira(100, 25), 125);
  assert.throws(() => money.subtractWholeNaira(1, 2));
  assert.throws(() => money.subtract(-Number.MAX_SAFE_INTEGER, 1));
  assert.throws(() => money.fromBigInt(BigInt(Number.MAX_SAFE_INTEGER) + 1n));
  assert.throws(() => money.kobo("100"));
  assert.equal(money.feeWholeNaira(money.MAX_WHOLE_NAIRA, 3333),
    Number(BigInt(money.MAX_WHOLE_NAIRA) * 3333n / 10000n));
  assert.equal(money.compareDecimalToKobo("20000.0001", 2000000), 1);
  assert.equal(money.formatKobo(10025), "100.25");
});

test("invalid money and fees cannot become zero or a credit", () => {
  for (const value of [null, true, {}, NaN, Infinity, -1, "1e3", "01.2", "0", "0.004"]) {
    assert.throws(() => money.normalizeProviderAmount(value));
  }
  assert.throws(() => money.normalizeFunding("1", [{ amount: "1.0001" }]));
  assert.throws(() => money.normalizeProviderFees([{}]));
  assert.throws(() => money.normalizeProviderFees(null));
  assert.throws(() => money.normalizeProviderFees([{ amount: "1", currency: "USD" }]));
  assert.equal(money.normalizeProviderFees([]).amountKobo, 0);
  assert.equal(money.addDecimalText("0.005", "-0.005"), "0.000");
});

test("provider decoding retains invalid numbers for review and rejects unapproved policies", () => {
  const decoded = money.parseProviderJson('{"amount":-1,"app_fee":1e100}');
  assert.equal(decoded.amount, "-1");
  assert.equal(decoded.app_fee, "1e100");
  assert.throws(() => money.normalizeFunding(decoded.amount));
  assert.throws(() => money.normalizeFunding("1", [{ amount: decoded.app_fee }]));
  assert.throws(() => money.normalizeFunding("1.005", [], "future_policy"));
  const boundary = money.parseProviderJson('{"amount":90071992547409.905}');
  assert.equal(boundary.amount, "90071992547409.905");
  assert.equal(money.normalizeProviderAmount(boundary.amount).amountKobo, Number.MAX_SAFE_INTEGER);
  assert.throws(() => money.normalizeProviderAmount("90071992547409.915"));
});

test("payout normalization remains exact through gateway and retry evidence", () => {
  const result = money.normalizeTransferMoney("190.004");
  assert.equal(result.amount, 190);
  assert.equal(result.normalization.roundingDifferenceNgn, "-0.004");
  assert.equal(result.normalization.policyVersion, money.MONEY_POLICY_VERSION);
  assert.deepEqual(money.normalizeTransferMoney(190, result.normalization), result);
  assert.equal(money.normalizeTransferMoney("190.005").amount, null);
  assert.equal(money.normalizeTransferMoney(191, result.normalization).amount, null);
  assert.equal(money.normalizeTransferMoney(190, { ...result.normalization, policyVersion: "future_policy" }).amount, null);
});

test("canonical journals reject coercion and a sum beyond the integer boundary", () => {
  const { buildAccountingPosting } = require("../walletStore");
  const journal = { journalId: "boundary", sourceType: "test", sourceId: "boundary", currency: "NGN" };
  const debit = { accountId: "asset:bank:operating:NGN", accountType: "asset", ownerType: "platform",
    currency: "NGN", debitMinor: Number.MAX_SAFE_INTEGER, creditMinor: 0 };
  const credit = { accountId: "liability:user:test:available:NGN", accountType: "liability", ownerType: "user",
    userId: "test", currency: "NGN", debitMinor: 0, creditMinor: Number.MAX_SAFE_INTEGER };
  assert.equal(buildAccountingPosting({ journal, entries: [debit, credit] }).totalDebitsMinor, Number.MAX_SAFE_INTEGER);
  assert.throws(() => buildAccountingPosting({ journal, entries: [debit, { ...credit, creditMinor: String(credit.creditMinor) }] }));
  assert.throws(() => buildAccountingPosting({ journal, entries: [debit, { ...credit, debitMinor: null }] }));
  assert.throws(() => buildAccountingPosting({ journal, entries: [debit, { ...debit, debitMinor: 1 },
    credit, { ...credit, creditMinor: 1 }] }));
});
