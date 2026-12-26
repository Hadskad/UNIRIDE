const { wholeNairaToKobo } = require("./money");
// Deployment contract: keep this file identical to server/walletSeal.js.
const { createHmac, createSecretKey, timingSafeEqual } = require("node:crypto");

const INTEGRITY_HOLD = "WALLET_INTEGRITY_HOLD";
const NGN = "NGN";
const SAFE_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const TAG = /^[a-f0-9]{64}$/;
const PROJECT_ID = /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/;
const ZERO_PROJECTION = Object.freeze({
  walletVersion: 0, availableKobo: 0, heldKobo: 0, fractionalKobo: 0, walletPostingRef: null,
});

function integrityHold(walletId, reason) {
  const error = new Error("This wallet is under review. Please try again later.");
  error.code = INTEGRITY_HOLD;
  error.walletId = walletId;
  error.integrityReason = reason;
  return error;
}

function validReference(ref) {
  if (typeof ref !== "string" || ref.length > 1600) return false;
  const [kind, id, journal, ...extra] = ref.split("/");
  return ["qr", "journal"].includes(kind) && !!id && !!journal &&
    extra.length === 0 && (kind !== "journal" || id === journal);
}

function validProjection(p) {
  if (p == null || !Number.isSafeInteger(p.availableKobo + p.heldKobo) ||
      !Number.isSafeInteger(p.availableKobo + p.heldKobo + p.fractionalKobo)) return false;
  return p != null &&
    [p.walletVersion, p.availableKobo, p.heldKobo, p.fractionalKobo]
      .every((n) => Number.isSafeInteger(n) && n >= 0) &&
    p.availableKobo % 100 === 0 && p.heldKobo % 100 === 0 && p.fractionalKobo < 100 &&
    (p.walletVersion === 0
      ? p.walletPostingRef === null && p.availableKobo === 0 && p.heldKobo === 0 && p.fractionalKobo === 0
      : validReference(p.walletPostingRef));
}

function validCheckpoint(p) {
  return validProjection(p) && (p.heldKobo === 0 ? p.heldWithdrawalId === null :
    typeof p.heldWithdrawalId === "string" && p.heldWithdrawalId.length > 0 &&
    p.heldWithdrawalId.length <= 256 && !p.heldWithdrawalId.includes("/"));
}

function createWalletSeal({ projectId, keyring }) {
  if (!PROJECT_ID.test(projectId ?? "")) throw new Error("Wallet integrity requires a Firebase project ID.");
  let config;
  try {
    config = JSON.parse(keyring);
  } catch {
    throw new Error("WALLET_INTEGRITY_KEYRING must contain valid JSON.");
  }
  const keys = new Map();
  if (!config?.keys || typeof config.keys !== "object" || Array.isArray(config.keys) ||
      !SAFE_ID.test(config.activeKeyId ?? "")) {
    throw new Error("Invalid wallet integrity keyring.");
  }
  for (const [id, encoded] of Object.entries(config.keys)) {
    if (!SAFE_ID.test(id) || typeof encoded !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
      throw new Error("Wallet integrity keys must be 32 random bytes in base64url.");
    }
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.length !== 32 || bytes.toString("base64url") !== encoded) {
      throw new Error("Wallet integrity key encoding is invalid.");
    }
    keys.set(id, createSecretKey(bytes));
    bytes.fill(0);
  }
  const activeKeyId = config.activeKeyId;
  if (!keys.has(activeKeyId)) throw new Error("The active wallet integrity key is missing.");

  function mac(purpose, walletId, keyId, projection) {
    return createHmac("sha256", keys.get(keyId)).update(JSON.stringify([
      purpose, 1, projectId, walletId, NGN, keyId, projection.walletVersion,
      projection.availableKobo, projection.heldKobo, projection.fractionalKobo,
      projection.walletPostingRef,
      ...(purpose === "wallet_checkpoint" ? [projection.heldWithdrawalId] : []),
    ])).digest();
  }

  function sign(purpose, walletId, projection) {
    if (!validProjection(projection)) throw new Error("Cannot seal an invalid wallet projection.");
    return { walletSealKeyId: activeKeyId, walletSeal: mac(purpose, walletId, activeKeyId, projection).toString("hex") };
  }

  function verify(purpose, walletId, projection, data) {
    const keyId = data?.walletSealKeyId;
    const tag = data?.walletSeal;
    return validProjection(projection) && typeof tag === "string" && TAG.test(tag) &&
      keys.has(keyId) && timingSafeEqual(Buffer.from(tag, "hex"), mac(purpose, walletId, keyId, projection));
  }

  function readWallet(walletId, data) {
    if (!data || data.userId !== walletId || data.currency !== NGN || data.pendingBalance !== 0) return null;
    let projection;
    try {
      projection = {
        walletVersion: data.walletVersion, availableKobo: wholeNairaToKobo(data.availableBalance),
        heldKobo: wholeNairaToKobo(data.pendingWithdrawalBalance), fractionalKobo: data.fractionalRemainderKobo,
        walletPostingRef: data.walletPostingRef,
      };
    } catch {
      return null;
    }
    if (!verify("wallet", walletId, projection, data)) return null;
    return projection;
  }

  function walletFields(walletId, projection = ZERO_PROJECTION) {
    return {
      userId: walletId, currency: NGN, pendingBalance: 0,
      availableBalance: projection.availableKobo / 100, pendingWithdrawalBalance: projection.heldKobo / 100,
      fractionalRemainderKobo: projection.fractionalKobo, walletVersion: projection.walletVersion,
      walletPostingRef: projection.walletPostingRef, ...sign("wallet", walletId, projection),
    };
  }

  return Object.freeze({
    projectId, activeKeyId, readWallet, walletFields,
    sealCheckpoint(walletId, projection) {
      if (!validCheckpoint(projection)) throw new Error("Cannot seal an invalid verification checkpoint.");
      return sign("wallet_checkpoint", walletId, projection);
    },
    verifyCheckpoint: (walletId, projection) => validCheckpoint(projection) &&
      verify("wallet_checkpoint", walletId, projection, projection),
  });
}

const loaded = new Map();
function loadWalletSeal(projectId = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT) {
  if (!loaded.has(projectId)) {
    loaded.set(projectId, createWalletSeal({ projectId, keyring: process.env.WALLET_INTEGRITY_KEYRING }));
  }
  return loaded.get(projectId);
}

module.exports = {
  INTEGRITY_HOLD, ZERO_PROJECTION, createWalletSeal, integrityHold, loadWalletSeal,
  validProjection, validReference,
};
