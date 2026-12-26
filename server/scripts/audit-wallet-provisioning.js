const { FieldPath } = require("firebase-admin/firestore");

const { provisionWalletInTransaction } = require("../walletStore");

const PAGE_SIZE = 200;
const CONCURRENCY = 8;
const SAMPLE_LIMIT = 50;
const APPLY_CONFIRMATION_ENV = "CONFIRM_WALLET_PROVISIONING_BACKFILL";

function financialEvidenceReads(firestore, uid) {
  const direct = [
    ["account_deletion_request", "account_deletion_requests"],
    ["permanent_funding_account", "permanent_funding_accounts"],
    ["permanent_funding_remainder", "permanent_funding_remainders"],
    ["driver_registration_operation", "driver_registration_operations"],
    ["driver_payment_profile", "driver_payment_profiles"],
    ["wallet_security", "wallet_security"],
  ].map(([label, collection]) => ({
    label,
    reference: firestore.collection(collection).doc(uid),
  }));

  const queries = [
    ["funding_intent", "funding_intents", "userId"],
    ["wallet_transaction_user", "wallet_transactions", "userId"],
    ["wallet_transaction_sender", "wallet_transactions", "fromUserId"],
    ["wallet_transaction_recipient", "wallet_transactions", "toUserId"],
    ["wallet_ledger", "wallet_ledger", "userId"],
    ["payment_idempotency", "payment_idempotency", "userId"],
    ["wallet_payment_student", "wallet_payment_attempts", "studentId"],
    ["wallet_payment_driver", "wallet_payment_attempts", "driverId"],
    ["withdrawal", "withdrawals", "driverId"],
    ["withdrawal_attempt", "withdrawal_attempts", "driverId"],
    ["withdrawal_job", "withdrawal_jobs", "driverId"],
    ["driver_bank_account", "driver_bank_accounts", "userId"],
    ["permanent_funding_deposit", "permanent_funding_deposits", "uid"],
    ["permanent_funding_audit", "permanent_funding_audit", "uid"],
    ["deposit_provider_claim", "deposit_provider_transaction_claims", "userId"],
    ["accounting_account", "accounting_accounts", "userId"],
    ["accounting_entry", "accounting_entries", "userId"],
  ].map(([label, collection, field]) => ({
    label,
    reference: firestore
      .collection(collection)
      .where(field, "==", uid)
      .limit(1),
  }));

  return [...direct, ...queries];
}

function classifyWalletProvisioningCandidate({
  userExists,
  profile,
  walletExists,
  evidenceLabels = [],
}) {
  if (walletExists) return { status: "already_provisioned", reasons: [] };
  if (!userExists) return { status: "review_required", reasons: ["profile_missing"] };
  if (profile?.deleted === true) {
    return { status: "review_required", reasons: ["profile_deleted"] };
  }
  if (profile?.role !== "student") {
    return { status: "review_required", reasons: ["role_not_student"] };
  }
  if (evidenceLabels.length > 0) {
    return {
      status: "review_required",
      reasons: evidenceLabels.map((label) => `financial_evidence:${label}`),
    };
  }
  return { status: "eligible", reasons: [] };
}

async function inspectCandidate(firestore, uid, { apply = false } = {}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection("wallets").doc(uid);
  const evidenceReads = financialEvidenceReads(firestore, uid);

  return firestore.runTransaction(async (transaction) => {
    const [userSnapshot, walletSnapshot, ...evidenceSnapshots] =
      await Promise.all([
        transaction.get(userRef),
        transaction.get(walletRef),
        ...evidenceReads.map(({ reference }) => transaction.get(reference)),
      ]);
    const evidenceLabels = evidenceSnapshots
      .map((snapshot, index) => {
        const present = typeof snapshot.empty === "boolean"
          ? snapshot.empty === false
          : snapshot.exists === true;
        return present ? evidenceReads[index].label : null;
      })
      .filter(Boolean);
    const decision = classifyWalletProvisioningCandidate({
      userExists: userSnapshot.exists,
      profile: userSnapshot.data(),
      walletExists: walletSnapshot.exists,
      evidenceLabels,
    });

    if (apply && decision.status === "eligible") {
      await provisionWalletInTransaction({ firestore, transaction, walletRef, userId: uid, role: "student" });
      return { ...decision, status: "created" };
    }
    return decision;
  });
}

async function mapWithConcurrency(values, limit, callback) {
  const results = new Array(values.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(limit, values.length) },
    async () => {
      while (nextIndex < values.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await callback(values[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function auditWalletProvisioning(firestore, { apply = false } = {}) {
  const users = firestore.collection("users");
  const report = {
    mode: apply ? "apply" : "audit",
    inspectedUserCount: 0,
    missingWalletCount: 0,
    eligibleCount: 0,
    createdCount: 0,
    reviewRequiredCount: 0,
    reasons: {},
    samples: [],
  };
  let cursor = null;

  do {
    let query = users.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor != null) query = query.startAfter(cursor);
    const snapshot = await query.get();
    report.inspectedUserCount += snapshot.size;

    const walletSnapshots = snapshot.empty
      ? []
      : await firestore.getAll(
          ...snapshot.docs.map((document) =>
            firestore.collection("wallets").doc(document.id),
          ),
        );
    const missingUids = snapshot.docs
      .filter((_, index) => !walletSnapshots[index].exists)
      .map((document) => document.id);
    report.missingWalletCount += missingUids.length;

    const decisions = await mapWithConcurrency(
      missingUids,
      CONCURRENCY,
      (uid) => inspectCandidate(firestore, uid, { apply }),
    );
    decisions.forEach((decision, index) => {
      if (["eligible", "created"].includes(decision.status)) {
        report.eligibleCount += 1;
      }
      if (decision.status === "created") report.createdCount += 1;
      if (decision.status === "review_required") {
        report.reviewRequiredCount += 1;
      }
      for (const reason of decision.reasons) {
        report.reasons[reason] = (report.reasons[reason] ?? 0) + 1;
      }
      if (
        report.samples.length < SAMPLE_LIMIT &&
        decision.status !== "already_provisioned"
      ) {
        report.samples.push({
          uid: missingUids[index],
          status: decision.status,
          reasons: decision.reasons,
        });
      }
    });

    cursor = snapshot.size === PAGE_SIZE ? snapshot.docs.at(-1) : null;
  } while (cursor != null);

  return report;
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (apply && process.env[APPLY_CONFIRMATION_ENV] !== "1") {
    throw new Error(
      `Refusing to apply. Set ${APPLY_CONFIRMATION_ENV}=1 after reviewing the audit report.`,
    );
  }
  const firebase = require("../firebase");
  const report = await auditWalletProvisioning(firebase.firestore(), { apply });
  console.log(JSON.stringify(report, null, 2));
  if (report.reviewRequiredCount > 0 || (!apply && report.missingWalletCount > 0)) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Wallet provisioning audit failed.", {
      message: error?.message ?? String(error),
      code: error?.code ?? "unknown",
    });
    process.exitCode = 1;
  });
}

module.exports = {
  APPLY_CONFIRMATION_ENV,
  auditWalletProvisioning,
  classifyWalletProvisioningCandidate,
  financialEvidenceReads,
  inspectCandidate,
};
