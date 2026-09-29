const assert = require("node:assert/strict");
const test = require("node:test");

const {
  MAX_QR_PAYMENT_NGN,
  MIN_QR_PAYMENT_NGN,
  QR_PAYMENT_PRICING_POLICY_VERSION,
  buildQrPaymentPricing,
} = require("../qrPaymentPricing");

test("QR payment pricing adds the fixed service charge on the server", () => {
  assert.deepEqual(buildQrPaymentPricing({ amount: 300 }), {
    amount: 300,
    serviceChargeAmount: 10,
    walletDebitAmount: 310,
    driverAmount: 300,
    commissionAmount: 0,
    totalPlatformFeeAmount: 10,
    hasActiveRide: false,
    activeRideId: null,
    activeRideStatus: null,
    pricingPolicyVersion: QR_PAYMENT_PRICING_POLICY_VERSION,
  });
});

test("QR payment pricing enforces whole-naira bounds", () => {
  assert.equal(
    buildQrPaymentPricing({ amount: MIN_QR_PAYMENT_NGN }).walletDebitAmount,
    MIN_QR_PAYMENT_NGN + 10
  );
  assert.equal(
    buildQrPaymentPricing({ amount: MAX_QR_PAYMENT_NGN }).walletDebitAmount,
    MAX_QR_PAYMENT_NGN + 10
  );

  for (const amount of [
    MIN_QR_PAYMENT_NGN - 1,
    MAX_QR_PAYMENT_NGN + 1,
    300.5,
    "300",
  ]) {
    assert.throws(
      () => buildQrPaymentPricing({ amount }),
      (error) => error.code === "wallet/invalid-payment-amount"
    );
  }
});
