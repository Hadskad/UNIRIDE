const { FieldPath } = require("firebase-admin/firestore");
const { MAX_WHOLE_NAIRA } = require("../money");

const PAGE_SIZE = 500;
const VALID_ROLES = new Set(["student", "rider"]);
const WALLET_CURRENCY = "NGN";

function financialValidationReasons(data) {
  const reasons = [];
  if (!VALID_ROLES.has(data.role)) reasons.push("unsupported role");
  if (data.currency !== WALLET_CURRENCY) reasons.push("unsupported or missing currency");
  const balance = Number(data.availableBalance);
  if (
    typeof data.availableBalance !== "number" ||
    !Number.isSafeInteger(balance) ||
    balance < 0 || balance > MAX_WHOLE_NAIRA
  ) {
    reasons.push("availableBalance is not a non-negative safe integer");
  }
  return reasons;
}

function identityValidationReasons(walletId, data) {
  return data.userId === walletId ? [] : ["userId does not match document ID"];
}

async function auditWalletSummary(firestore) {
  const wallets = firestore.collection("wallets");
  const invalidWallets = [];
  const identityWarnings = [];
  let inspectedWalletCount = 0;
  let cursor = null;

  do {
    let query = wallets.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snapshot = await query.get();
    for (const document of snapshot.docs) {
      inspectedWalletCount += 1;
      const data = document.data() ?? {};
      const reasons = financialValidationReasons(data);
      if (reasons.length > 0) {
        invalidWallets.push({ walletId: document.id, reasons });
      }
      const identityReasons = identityValidationReasons(document.id, data);
      if (identityReasons.length > 0) {
        identityWarnings.push({ walletId: document.id, reasons: identityReasons });
      }
    }
    cursor = snapshot.docs.at(-1) ?? null;
    if (snapshot.size < PAGE_SIZE) cursor = null;
  } while (cursor);

  return {
    inspectedWalletCount,
    validWalletCount: inspectedWalletCount - invalidWallets.length,
    invalidWalletCount: invalidWallets.length,
    invalidWallets,
    identityWarningCount: identityWarnings.length,
    identityWarnings,
  };
}

async function main() {
  const firebase = require("../firebase");
  const report = await auditWalletSummary(firebase.firestore());
  console.log(JSON.stringify(report, null, 2));
  if (report.invalidWalletCount > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Wallet summary audit failed.", error);
    process.exitCode = 1;
  });
}

module.exports = {
  auditWalletSummary,
  financialValidationReasons,
  identityValidationReasons,
};
