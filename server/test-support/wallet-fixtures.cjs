const { loadWalletSeal } = require("../walletSeal");

// Synthetic opening balances for older isolated flow tests. Full integrity
// integration tests instead fund through a real journal and replay from zero.
function signedWallet(uid, fields, firestore) {
  const seal = loadWalletSeal(firestore?.projectId);
  const availableKobo = (fields.availableBalance ?? 0) * 100;
  const heldKobo = (fields.pendingWithdrawalBalance ?? 0) * 100;
  const fractionalKobo = fields.fractionalRemainderKobo ?? 0;
  if (![availableKobo, heldKobo, fractionalKobo].every((n) => Number.isSafeInteger(n) && n >= 0)) return fields;
  const funded = availableKobo !== 0 || heldKobo !== 0 || fractionalKobo !== 0;
  return { ...fields, ...seal.walletFields(uid, { availableKobo, heldKobo, fractionalKobo,
    walletVersion: funded ? 1 : 0, walletPostingRef: funded ? "journal/test_opening/test_opening" : null }) };
}

function seedWallet(firestore, uid, fields) {
  firestore.documents.set("wallets/" + uid, signedWallet(uid, fields, firestore));
}

module.exports = { seedWallet, signedWallet };
