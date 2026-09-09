const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseFreeWithdrawalWindows,
  quoteWithdrawal,
  resolveWithdrawalFeePolicy,
} = require("../withdrawalFeePolicy");

test("resolveWithdrawalFeePolicy uses Africa/Lagos day keys across UTC date boundaries", () => {
  const result = resolveWithdrawalFeePolicy({
    nowMs: Date.parse("2026-08-16T23:30:00.000Z"),
  });

  assert.equal(result.dayKey, "2026-08-17");
  assert.equal(result.localTime, "00:30");
  assert.equal(result.timeZone, "Africa/Lagos");
});

test("quoteWithdrawal returns zero fee inside both free withdrawal windows", () => {
  const lunchQuote = quoteWithdrawal({
    amount: 1000,
    nowMs: Date.parse("2026-08-17T12:15:00.000Z"),
  });
  const eveningQuote = quoteWithdrawal({
    amount: 1000,
    nowMs: Date.parse("2026-08-17T18:10:00.000Z"),
  });

  for (const quote of [lunchQuote, eveningQuote]) {
    assert.equal(quote.feeAmount, 0);
    assert.equal(quote.netAmount, 1000);
    assert.equal(quote.isFreeWithdrawalWindow, true);
    assert.ok(Array.isArray(quote.freeWithdrawalWindows));
    assert.equal(quote.freeWithdrawalWindows.length, 2);
  }
});

test("quoteWithdrawal treats free windows as half-open intervals", () => {
  const inclusiveStart = quoteWithdrawal({
    amount: 1000,
    nowMs: Date.parse("2026-08-17T12:00:00.000Z"),
  });
  const inclusiveEndMinusTick = quoteWithdrawal({
    amount: 1000,
    nowMs: Date.parse("2026-08-17T12:29:59.999Z"),
  });
  const exclusiveEnd = quoteWithdrawal({
    amount: 1000,
    nowMs: Date.parse("2026-08-17T12:30:00.000Z"),
  });

  assert.equal(inclusiveStart.feeAmount, 0);
  assert.equal(inclusiveEndMinusTick.feeAmount, 0);
  assert.equal(exclusiveEnd.feeAmount, 0);
  assert.equal(exclusiveEnd.netAmount, 1000);
});

test("resolveWithdrawalFeePolicy accepts a zero service fee override", () => {
  const result = resolveWithdrawalFeePolicy({
    nowMs: Date.parse("2026-08-17T10:00:00.000Z"),
    env: { WITHDRAWAL_SERVICE_FEE_NGN: "0" },
  });

  assert.equal(result.serviceFeeNgn, 0);
});

test("parseFreeWithdrawalWindows rejects invalid configuration", () => {
  assert.throws(
    () =>
      parseFreeWithdrawalWindows({
        WITHDRAWAL_FREE_WINDOWS_LAGOS: "13:30-13:00",
      }),
    (error) => error?.code === "withdrawal/policy-config-invalid"
  );
});
