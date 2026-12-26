// Deployment contract: keep identical to functions/src/money.js.
const MONEY_POLICY_VERSION = "ngn_half_up_v1";
const MAX_KOBO = Number.MAX_SAFE_INTEGER;
const MAX_WHOLE_NAIRA = Math.floor(MAX_KOBO / 100);
const MAX_BIGINT = BigInt(MAX_KOBO);

function moneyError(field) {
  const error = new Error(`${field} is not a supported money amount.`);
  error.code = "MONEY_AMOUNT_INVALID";
  return error;
}

function integer(value, field = "amount") {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw moneyError(field);
  return value;
}

function kobo(value, field = "amountKobo") {
  if (integer(value, field) < 0) throw moneyError(field);
  return value;
}

function fromBigInt(value, field = "amount") {
  if (value > MAX_BIGINT || value < -MAX_BIGINT) throw moneyError(field);
  return Number(value);
}

function add(a, b, field = "amount") {
  integer(a, field);
  integer(b, field);
  const result = a + b;
  return integer(result, field);
}

function subtract(a, b, field = "amount") {
  integer(a, field);
  integer(b, field);
  return integer(a - b, field);
}

function wholeNairaToKobo(value, field = "amountNaira") {
  if (integer(value, field) < 0 || value > MAX_WHOLE_NAIRA) throw moneyError(field);
  return value * 100;
}

function floorNaira(value) {
  return Math.floor(kobo(value) / 100);
}

function koboToWholeNaira(value) {
  if (kobo(value) % 100 !== 0) throw moneyError("whole-naira amount");
  return value / 100;
}

function addWholeNaira(a, b) {
  return koboToWholeNaira(add(wholeNairaToKobo(a), wholeNairaToKobo(b)));
}

function subtractWholeNaira(a, b) {
  return koboToWholeNaira(subtract(wholeNairaToKobo(a), wholeNairaToKobo(b)));
}

function formatKobo(value) {
  kobo(value);
  return `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;
}

function decimal(value, { signed = false, exponent = false } = {}) {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) :
    typeof value === "string" ? value.trim() : "";
  if (text.length > 128) throw moneyError("NGN amount");
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match || (!signed && match[1]) || (!exponent && match[4])) throw moneyError("NGN amount");
  const power = Number(match[4] ?? 0);
  if (!Number.isSafeInteger(power) || Math.abs(power) > 64) throw moneyError("NGN amount");
  let scale = (match[3]?.length ?? 0) - power;
  if (scale > 64) throw moneyError("NGN precision");
  let coefficient = BigInt(match[2] + (match[3] ?? "")) * (match[1] ? -1n : 1n);
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { coefficient, scale };
}

function decimalText({ coefficient, scale }) {
  const sign = coefficient < 0n ? "-" : "";
  let digits = (coefficient < 0n ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  if (scale > 0) digits = digits.slice(0, -scale) + "." + digits.slice(-scale);
  return sign + digits;
}

function combineDecimals(a, b, direction = 1n) {
  const scale = Math.max(a.scale, b.scale);
  return {
    coefficient: a.coefficient * 10n ** BigInt(scale - a.scale) +
      direction * b.coefficient * 10n ** BigInt(scale - b.scale),
    scale,
  };
}

function addDecimalText(a, b) {
  return decimalText(combineDecimals(decimal(a, { signed: true }), decimal(b, { signed: true })));
}

function subtractDecimalText(a, b) {
  return decimalText(combineDecimals(decimal(a, { signed: true }), decimal(b, { signed: true }), -1n));
}

function compareDecimalToKobo(value, amountKobo) {
  const difference = combineDecimals(decimal(value), { coefficient: BigInt(kobo(amountKobo)), scale: 2 }, -1n);
  return difference.coefficient < 0n ? -1 : difference.coefficient > 0n ? 1 : 0;
}

function normalizeDecimal(parsed) {
  if (parsed.coefficient < 0n) throw moneyError("provider amount");
  const numerator = parsed.coefficient * 100n;
  const denominator = 10n ** BigInt(parsed.scale);
  const amountKobo = fromBigInt((numerator + denominator / 2n) / denominator);
  const difference = combineDecimals({ coefficient: BigInt(amountKobo), scale: 2 }, parsed, -1n);
  return { reportedNgn: decimalText(parsed), amountKobo, roundingDifferenceNgn: decimalText(difference) };
}

function normalizeProviderAmount(value, { allowZero = false } = {}) {
  const parsed = decimal(value);
  const result = normalizeDecimal(parsed);
  if (!allowZero && (parsed.coefficient === 0n || result.amountKobo === 0)) throw moneyError("provider amount");
  return result;
}

function normalizeTransferMoney(value, accepted = null) {
  try {
    const normalization = { policyVersion: MONEY_POLICY_VERSION,
      ...normalizeProviderAmount(accepted?.reportedNgn ?? value) };
    if (accepted && (accepted.policyVersion !== MONEY_POLICY_VERSION || accepted.amountKobo !== normalization.amountKobo ||
        accepted.roundingDifferenceNgn !== normalization.roundingDifferenceNgn ||
        compareDecimalToKobo(value, normalization.amountKobo) !== 0)) throw moneyError("transfer evidence");
    const amount = koboToWholeNaira(normalization.amountKobo);
    return { amount, normalization };
  } catch {
    return { amount: null, normalization: null };
  }
}

function normalizeProviderFees(fees) {
  if (fees === undefined) fees = [];
  if (!Array.isArray(fees) || fees.length > 1000) throw moneyError("provider fees");
  let feeTotal = { coefficient: 0n, scale: 0 };
  for (const fee of fees) {
    if (fee?.currency != null && fee.currency !== "NGN") throw moneyError("provider fee currency");
    feeTotal = combineDecimals(feeTotal, decimal(fee?.amount));
  }
  return normalizeDecimal(feeTotal);
}

function normalizeFunding(principal, fees = [], policyVersion = MONEY_POLICY_VERSION) {
  if (policyVersion !== MONEY_POLICY_VERSION) throw moneyError("normalization policy");
  const gross = decimal(principal);
  const amount = normalizeProviderAmount(principal);
  const providerFees = normalizeProviderFees(fees);
  if (combineDecimals(gross, decimal(providerFees.reportedNgn), -1n).coefficient < 0n) {
    throw moneyError("provider fees");
  }
  return {
    policyVersion,
    principal: amount,
    providerFees,
    clearingRoundingDifferenceNgn: subtractDecimalText(amount.roundingDifferenceNgn, providerFees.roundingDifferenceNgn),
  };
}

function validateFundingNormalization(value) {
  if (value == null || value.policyVersion !== MONEY_POLICY_VERSION) throw moneyError("normalization policy");
  const expected = normalizeFunding(value.principal?.reportedNgn, [{ amount: value.providerFees?.reportedNgn }],
    value.policyVersion);
  for (const part of ["principal", "providerFees"]) {
    for (const field of ["reportedNgn", "amountKobo", "roundingDifferenceNgn"]) {
      if (value[part]?.[field] !== expected[part][field]) throw moneyError("normalization evidence");
    }
  }
  if (value.clearingRoundingDifferenceNgn !== expected.clearingRoundingDifferenceNgn) {
    throw moneyError("normalization evidence");
  }
  return expected;
}

function feeWholeNaira(amountNaira, basisPoints) {
  wholeNairaToKobo(amountNaira);
  integer(basisPoints, "basisPoints");
  if (basisPoints < 0 || basisPoints > 10000) throw moneyError("basisPoints");
  return fromBigInt(BigInt(amountNaira) * BigInt(basisPoints) / 10000n);
}

const MONEY_JSON_FIELDS = new Set(["amount", "charged_amount", "app_fee", "merchant_fee",
  "fee", "value", "settlement_amount", "amount_settled"]);

function assertMoneyRuntime() {
  let source;
  JSON.parse('{"amount":1.005}', (key, value, context) => {
    if (key === "amount") source = context?.source;
    return value;
  });
  if (source !== "1.005") throw new Error("Money parsing requires JSON numeric source support.");
}

function parseProviderJson(text) {
  return JSON.parse(text, (key, value, context) => {
    if (typeof value === "number" && MONEY_JSON_FIELDS.has(key)) {
      if (!context?.source) throw new Error("Money parsing requires JSON numeric source support.");
      // Invalid money still reaches the funding review workflow with its original digits.
      try {
        return decimalText(decimal(context.source, { signed: true, exponent: true }));
      } catch {
        return context.source;
      }
    }
    return value;
  });
}

module.exports = {
  MONEY_POLICY_VERSION, MAX_KOBO, MAX_WHOLE_NAIRA, add, addWholeNaira, addDecimalText, assertMoneyRuntime,
  compareDecimalToKobo, decimal, decimalText, feeWholeNaira, floorNaira, formatKobo,
  fromBigInt, integer, kobo, koboToWholeNaira, normalizeFunding, normalizeProviderAmount, normalizeProviderFees, normalizeTransferMoney,
  parseProviderJson, subtract, subtractWholeNaira, subtractDecimalText, validateFundingNormalization, wholeNairaToKobo,
};
