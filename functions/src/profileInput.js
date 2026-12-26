const { asNonEmptyString, normalizeAppRole } = require("./claimModel");

const E164_PHONE = /^\+[1-9]\d{7,14}$/;

function normalizePhone(value) {
  const normalized = asNonEmptyString(value)?.replace(/[\s\-().]/g, "") ?? null;
  return normalized && E164_PHONE.test(normalized) ? normalized : null;
}

function normalizeName(value) {
  const normalized = asNonEmptyString(value);
  return normalized != null && normalized.length <= 120 ? normalized : null;
}

function normalizePlateNumber(value) {
  const normalized = asNonEmptyString(value);
  return normalized != null && normalized.length <= 32 ? normalized : null;
}

function normalizeCompleteUserProfileInput(data, authToken) {
  const payload = data && typeof data === "object" ? data : {};
  const appRole = normalizeAppRole(payload.appRole);
  if (appRole == null) {
    throw new Error("A valid appRole is required.");
  }

  const name = normalizeName(payload.name);
  if (name == null) {
    throw new Error("A valid name is required.");
  }

  const authPhone = normalizePhone(authToken?.phone_number);
  const submittedPhone = normalizePhone(payload.phone);
  const phone = authPhone ?? submittedPhone;
  if (phone == null) {
    throw new Error("A valid E.164 phone number is required.");
  }

  const plateNumber = normalizePlateNumber(payload.plateNumber);
  if (appRole === "rider" && plateNumber == null) {
    throw new Error("Riders must provide a plate number.");
  }

  return {
    appRole,
    name,
    phone,
    plateNumber: appRole === "rider" ? plateNumber : null,
  };
}

module.exports = {
  normalizeName,
  normalizePlateNumber,
  normalizePhone,
  normalizeCompleteUserProfileInput,
};
