const crypto = require("crypto");

const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const ENCODING_VERSION = "v1";

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function resolveBankAccountEncryptionKey(rawKey = process.env.WALLET_BANK_ACCOUNT_ENCRYPTION_KEY) {
  const key = asNonEmptyString(rawKey);
  if (key == null) {
    throw new Error("Missing wallet bank account encryption key.");
  }

  const candidates = [];
  if (/^[A-Fa-f0-9]{64}$/.test(key)) {
    candidates.push(Buffer.from(key, "hex"));
  }
  candidates.push(Buffer.from(key, "base64"));

  const match = candidates.find((candidate) => candidate.length === KEY_LENGTH);
  if (!match) {
    throw new Error("Wallet bank account encryption key must decode to 32 bytes.");
  }
  return match;
}

function encryptBankAccountNumber(accountNumber, { key } = {}) {
  const normalized = asNonEmptyString(accountNumber)?.replace(/\s+/g, "") ?? null;
  if (normalized == null || !/^[0-9]{10,20}$/.test(normalized)) {
    throw new Error("Bank account number must be 10 to 20 digits.");
  }

  const secret = key ?? resolveBankAccountEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const ciphertext = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    ENCODING_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

function decryptBankAccountNumber(encryptedAccountNumber, { key } = {}) {
  const value = asNonEmptyString(encryptedAccountNumber);
  if (value == null) {
    throw new Error("Encrypted bank account number is required.");
  }

  const [version, ivBase64, tagBase64, ciphertextBase64] = value.split(":");
  if (version !== ENCODING_VERSION || !ivBase64 || !tagBase64 || !ciphertextBase64) {
    throw new Error("Encrypted bank account number is invalid.");
  }

  const secret = key ?? resolveBankAccountEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    secret,
    Buffer.from(ivBase64, "base64"),
    { authTagLength: AUTH_TAG_LENGTH }
  );
  decipher.setAuthTag(Buffer.from(tagBase64, "base64"));

  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextBase64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function accountNumberLast4(accountNumber) {
  const normalized = asNonEmptyString(accountNumber)?.replace(/\s+/g, "") ?? "";
  if (!/^[0-9]{4,20}$/.test(normalized)) {
    throw new Error("Bank account number is invalid.");
  }
  return normalized.slice(-4);
}

module.exports = {
  accountNumberLast4,
  decryptBankAccountNumber,
  encryptBankAccountNumber,
  resolveBankAccountEncryptionKey,
};
