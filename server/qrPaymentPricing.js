const { add } = require("./money");
const QR_PAYMENT_SERVICE_CHARGE_NGN = 10;
const MIN_QR_PAYMENT_NGN = 50;
const MAX_QR_PAYMENT_NGN = 5000;
const QR_PAYMENT_PRICING_POLICY_VERSION = "qr_payment_v4";

function buildQrPaymentPricing({ amount } = {}) {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
    const error = new Error("Payment amount must be a whole number.");
    error.code = "wallet/invalid-payment-amount";
    throw error;
  }
  const normalizedAmount = amount;
  if (
    normalizedAmount < MIN_QR_PAYMENT_NGN ||
    normalizedAmount > MAX_QR_PAYMENT_NGN
  ) {
    const error = new Error("Payment amount is outside the allowed range.");
    error.code = "wallet/invalid-payment-amount";
    throw error;
  }

  return {
    amount: normalizedAmount,
    serviceChargeAmount: QR_PAYMENT_SERVICE_CHARGE_NGN,
    walletDebitAmount: add(normalizedAmount, QR_PAYMENT_SERVICE_CHARGE_NGN),
    driverAmount: normalizedAmount,
    commissionAmount: 0,
    totalPlatformFeeAmount: QR_PAYMENT_SERVICE_CHARGE_NGN,
    pricingPolicyVersion: QR_PAYMENT_PRICING_POLICY_VERSION,
  };
}

module.exports = {
  QR_PAYMENT_SERVICE_CHARGE_NGN,
  MIN_QR_PAYMENT_NGN,
  MAX_QR_PAYMENT_NGN,
  QR_PAYMENT_PRICING_POLICY_VERSION,
  buildQrPaymentPricing,
};
