const { add, subtract } = require("./money");
const { integrityHold, validProjection, validReference } = require("./walletSeal");

function postingReference(kind, id, journalId = id) {
  const reference = [kind, id, journalId].join("/");
  if (!id || !journalId || !validReference(reference)) throw new Error("Invalid wallet posting reference.");
  return reference;
}

function requireWalletProjection(seal, walletId, wallet, { fractionalMirror } = {}) {
  if (wallet?.integrityHold === true) throw integrityHold(walletId, "active_hold");
  const projection = seal.readWallet(walletId, wallet);
  if (!projection) throw integrityHold(walletId, wallet ? "invalid_seal" : "missing_wallet");
  if (fractionalMirror !== undefined && fractionalMirror !== projection.fractionalKobo) {
    throw integrityHold(walletId, "fractional_mirror_mismatch");
  }
  return projection;
}

// Only canonical journal lines determine the balance changes. Receipt amounts
// and cached aggregates cannot write the spendable balance or the withdrawal hold.
function applyWalletPosting({ seal, walletId, before, posting, reference }) {
  if (!validProjection(before) || !validReference(reference)) throw new Error("Invalid wallet projection input.");
  const next = { ...before, walletVersion: add(before.walletVersion, 1), walletPostingRef: reference };
  const accounts = new Map([
    [`liability:user:${walletId}:available:NGN`, "availableKobo"],
    [`liability:user:${walletId}:pending_withdrawal:NGN`, "heldKobo"],
    [`liability:user:${walletId}:fractional:NGN`, "fractionalKobo"],
  ]);
  for (const { accountId, debitMinor, creditMinor } of posting.entries) {
    const field = accounts.get(accountId);
    if (!field) continue;
    if (![debitMinor, creditMinor].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error("Invalid wallet posting amount.");
    }
    next[field] = add(next[field], subtract(creditMinor, debitMinor));
    if (!Number.isSafeInteger(next[field])) throw new Error("Wallet balance overflow.");
  }
  if (next.availableKobo < 0) {
    const error = new Error("Insufficient wallet balance.");
    error.code = "wallet/insufficient-balance";
    throw error;
  }
  if (!validProjection(next) || (next.availableKobo === before.availableKobo &&
      next.heldKobo === before.heldKobo && next.fractionalKobo === before.fractionalKobo)) {
    throw new Error("Invalid wallet balance change.");
  }
  return {
    state: next,
    fields: seal.walletFields(walletId, next),
    ledger: {
      walletVersion: next.walletVersion, walletPostingRef: reference,
      previousWalletPostingRef: before.walletPostingRef,
    },
  };
}

function assertWalletSpendingEnabled() {
  if (process.env.WALLET_SPENDING_PAUSED === "false") return;
  const error = new Error("Wallet payments and payouts are temporarily paused.");
  error.code = "WALLET_SPENDING_PAUSED";
  throw error;
}

module.exports = { applyWalletPosting, assertWalletSpendingEnabled, postingReference, requireWalletProjection };
