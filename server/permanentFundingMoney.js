const { normalizeProviderAmount, normalizeProviderFees } = require("./money");

function parseNgnToKobo(value) {
  return normalizeProviderAmount(value).amountKobo;
}

function parseProviderFeesToKobo(value) {
  return normalizeProviderFees(value).amountKobo;
}

function lagosLimitKeys(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dayKey = `${byType.year}${byType.month}${byType.day}`;
  return { dayKey, monthKey: `${byType.year}${byType.month}` };
}

module.exports = {
  lagosLimitKeys,
  parseNgnToKobo,
  parseProviderFeesToKobo,
};
