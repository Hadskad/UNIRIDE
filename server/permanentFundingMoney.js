function parseNgnToKobo(value, fieldName = "amount") {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`${fieldName} must be a positive NGN amount.`);
    }
    const kobo = Math.round(value * 100);
    if (!Number.isSafeInteger(kobo) || Math.abs(value - kobo / 100) > 1e-9) {
      throw new Error(`${fieldName} must have at most two decimal places.`);
    }
    return kobo;
  }

  const normalized = `${value ?? ""}`.trim();
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,2}))?$/.exec(normalized);
  if (!match) throw new Error(`${fieldName} is not a valid NGN amount.`);
  const naira = Number(match[1]);
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const kobo = naira * 100 + fraction;
  if (!Number.isSafeInteger(kobo) || kobo <= 0) {
    throw new Error(`${fieldName} must be a positive NGN amount.`);
  }
  return kobo;
}

function parseProviderFeesToKobo(value) {
  if (value == null) return 0;
  if (!Array.isArray(value)) throw new Error("Provider fees must be an array.");
  return value.reduce((total, entry, index) => {
    const amount = entry?.amount;
    if (amount == null || Number(amount) === 0) return total;
    return total + parseNgnToKobo(amount, `fees[${index}].amount`);
  }, 0);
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
