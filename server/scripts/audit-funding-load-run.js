const money = require("../money");
const fs = require("node:fs");
const path = require("node:path");

function required(value, name) {
  const normalized = `${value ?? ""}`.trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function loadTestContext(env = process.env) {
  if (`${env.LOAD_TEST_TARGET_ENV ?? ""}`.trim().toLowerCase() !== "staging") {
    throw new Error("Funding load-test audit requires LOAD_TEST_TARGET_ENV=staging.");
  }
  const projectId = required(
    env.GCLOUD_PROJECT ?? env.GOOGLE_CLOUD_PROJECT,
    "GCLOUD_PROJECT"
  );
  if (required(env.LOAD_TEST_CONFIRM_PROJECT, "LOAD_TEST_CONFIRM_PROJECT") !== projectId) {
    throw new Error("LOAD_TEST_CONFIRM_PROJECT must exactly match GCLOUD_PROJECT.");
  }
  const runId = required(env.LOAD_TEST_RUN_ID, "LOAD_TEST_RUN_ID").toLowerCase();
  if (!/^[a-z0-9]{1,20}$/.test(runId)) {
    throw new Error("LOAD_TEST_RUN_ID must contain 1-20 lowercase letters or numbers.");
  }
  return { projectId, runId, clientRequestPrefix: `load_${runId}_` };
}

function numberOrNull(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function mapWithConcurrency(values, concurrency, callback) {
  let cursor = 0;
  const results = new Array(values.length);
  const workers = Array.from(
    { length: Math.min(concurrency, values.length) },
    async () => {
      while (cursor < values.length) {
        const index = cursor++;
        results[index] = await callback(values[index], index);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

async function auditIntent({ firestore, snapshot }) {
  const intent = snapshot.data() ?? {};
  const errors = [];
  const label = snapshot.id;
  const depositId = intent.depositId;
  const providerTransactionId = intent.providerTransactionId;
  const [depositSnapshot, ledgerSnapshot, claimSnapshot] = await Promise.all([
    depositId
      ? firestore.collection("wallet_transactions").doc(depositId).get()
      : Promise.resolve(null),
    depositId
      ? firestore.collection("wallet_ledger").doc(`ledger_${depositId}`).get()
      : Promise.resolve(null),
    providerTransactionId != null
      ? firestore
          .collection("deposit_provider_transaction_claims")
          .doc(`flutterwave_${providerTransactionId}`)
          .get()
      : Promise.resolve(null),
  ]);
  const deposit = depositSnapshot?.data?.() ?? null;
  const ledger = ledgerSnapshot?.data?.() ?? null;
  const claim = claimSnapshot?.data?.() ?? null;

  if (intent.status !== "CREDITED") errors.push(`${label}: intent is ${intent.status}.`);
  if (intent.creationLeaseOwner != null || intent.reconciliationLeaseOwner != null) {
    errors.push(`${label}: a reconciliation or creation lease remains assigned.`);
  }
  if (!deposit) {
    errors.push(`${label}: deposit ${depositId ?? "missing"} does not exist.`);
  } else {
    if (deposit.status !== "successful" || deposit.credited !== true) {
      errors.push(`${label}: deposit is not successfully credited.`);
    }
    if (deposit.fundingStatus !== "CREDITED") {
      errors.push(`${label}: deposit fundingStatus is ${deposit.fundingStatus}.`);
    }
    if (deposit.fundingIntentId !== intent.intentId || deposit.userId !== intent.userId) {
      errors.push(`${label}: deposit binding does not match its funding intent.`);
    }
    if (deposit.txRef !== intent.txRef) {
      errors.push(`${label}: deposit reference does not match its funding intent.`);
    }
    if (numberOrNull(deposit.requestedAmount) !== numberOrNull(intent.requestedAmount)) {
      errors.push(`${label}: requested amount changed between intent and deposit.`);
    }
    if (numberOrNull(deposit.creditedAmount) !== numberOrNull(intent.creditedAmount)) {
      errors.push(`${label}: credited amount differs between intent and deposit.`);
    }
    if (`${deposit.flutterwaveTransactionId ?? ""}` !== `${providerTransactionId ?? ""}`) {
      errors.push(`${label}: provider transaction differs between intent and deposit.`);
    }
    if (deposit.currency !== "NGN") {
      errors.push(`${label}: deposit currency is not NGN.`);
    }
  }
  if (!ledger) {
    errors.push(`${label}: wallet ledger entry is missing.`);
  } else if (
    ledger.walletTransactionId !== depositId ||
    ledger.userId !== intent.userId ||
    numberOrNull(ledger.amount) !== numberOrNull(deposit?.creditedAmount) ||
    numberOrNull(ledger.grossAmount) !== numberOrNull(deposit?.grossAmount) ||
    numberOrNull(ledger.commissionAmount) !== numberOrNull(deposit?.commissionAmount) ||
    `${ledger.flutterwaveTransactionId ?? ""}` !== `${providerTransactionId ?? ""}` ||
    ledger.currency !== "NGN"
  ) {
    errors.push(`${label}: ledger entry does not match the credited deposit.`);
  }
  if (!claim) {
    errors.push(`${label}: provider transaction claim is missing.`);
  } else if (
    claim.walletTransactionId !== depositId ||
    claim.fundingIntentId !== intent.intentId ||
    claim.userId !== intent.userId ||
    claim.provider !== "flutterwave" ||
    `${claim.providerTransactionId ?? ""}` !== `${providerTransactionId ?? ""}`
  ) {
    errors.push(`${label}: provider transaction claim binding is invalid.`);
  }

  if (deposit?.grossAmountKobo != null) {
    try {
      const normalized = money.validateFundingNormalization(deposit.normalization);
      const net = money.subtract(money.kobo(deposit.grossAmountKobo), money.kobo(deposit.digiCampFeeKobo));
      const combined = money.add(net, money.kobo(deposit.remainderBeforeKobo));
      if (normalized.principal.amountKobo !== deposit.grossAmountKobo ||
          normalized.providerFees.amountKobo !== deposit.providerFeeKobo || net <= 0 ||
          deposit.netDepositKobo !== net || deposit.remainderBeforeKobo > 99 ||
          money.floorNaira(combined) !== deposit.creditedAmount ||
          combined % 100 !== deposit.remainderAfterKobo ||
          ["grossAmountKobo", "digiCampFeeKobo", "netDepositKobo", "providerFeeKobo",
            "remainderBeforeKobo", "remainderAfterKobo"].some((field) => ledger?.[field] !== deposit[field]) ||
          JSON.stringify(money.validateFundingNormalization(ledger?.normalization)) !== JSON.stringify(normalized)) {
        errors.push(label + ": exact deposit amounts or remainder disagree.");
      }
    } catch {
      errors.push(label + ": invalid exact money evidence.");
    }
  }
  return {
    grossAmountKobo: deposit?.grossAmountKobo ?? money.wholeNairaToKobo(numberOrNull(deposit?.grossAmount) ?? 0),
    intentId: intent.intentId,
    userId: intent.userId,
    providerTransactionId:
      providerTransactionId == null ? null : String(providerTransactionId),
    creditedAmount: numberOrNull(deposit?.creditedAmount) ?? 0,
    grossAmount: numberOrNull(deposit?.grossAmount) ?? 0,
    commissionAmount: numberOrNull(deposit?.commissionAmount) ?? 0,
    errors,
  };
}

async function main() {
  const context = loadTestContext();
  const minimumIntents = Math.max(
    1,
    Number.parseInt(process.env.LOAD_TEST_EXPECTED_MIN_INTENTS ?? "1", 10) || 1
  );
  // Load Firebase only after every environment confirmation has passed.
  const firestore = require("../firebase").firestore();
  const intentsSnapshot = await firestore
    .collection("funding_intents")
    .where("clientRequestId", ">=", context.clientRequestPrefix)
    .where("clientRequestId", "<", `${context.clientRequestPrefix}\uf8ff`)
    .get();
  const intentSnapshots = intentsSnapshot.docs;
  const audited = await mapWithConcurrency(intentSnapshots, 20, (snapshot) =>
    auditIntent({ firestore, snapshot })
  );
  const errors = audited.flatMap((item) => item.errors);
  if (audited.length < minimumIntents) {
    errors.push(
      `Expected at least ${minimumIntents} funding intents but found ${audited.length}.`
    );
  }

  const providerIds = new Set();
  const expectedBalanceByUser = new Map();
  const expectedGrossByUser = new Map();
  const expectedFeesByUser = new Map();
  for (const item of audited) {
    if (item.providerTransactionId == null) {
      errors.push(`${item.intentId}: provider transaction ID is missing.`);
    } else if (providerIds.has(item.providerTransactionId)) {
      errors.push(`${item.intentId}: provider transaction ID is duplicated.`);
    } else {
      providerIds.add(item.providerTransactionId);
    }
    expectedBalanceByUser.set(
      item.userId,
      money.add(expectedBalanceByUser.get(item.userId) ?? 0, item.creditedAmount)
    );
    expectedGrossByUser.set(
      item.userId,
      money.add(expectedGrossByUser.get(item.userId) ?? 0, item.grossAmount)
    );
    expectedFeesByUser.set(
      item.userId,
      money.add(expectedFeesByUser.get(item.userId) ?? 0, item.commissionAmount)
    );
  }

  const userIds = [...expectedBalanceByUser.keys()];
  const walletResults = await mapWithConcurrency(userIds, 20, async (userId) => {
    const walletSnapshot = await firestore.collection("wallets").doc(userId).get();
    return { userId, wallet: walletSnapshot.data() ?? null };
  });
  for (const { userId, wallet } of walletResults) {
    const expectedBalance = expectedBalanceByUser.get(userId);
    if (!wallet) {
      errors.push(`${userId}: wallet is missing.`);
    } else if (numberOrNull(wallet.availableBalance) !== expectedBalance) {
      errors.push(
        `${userId}: available balance ${wallet.availableBalance} does not equal audited credits ${expectedBalance}.`
      );
    }
    if (wallet && numberOrNull(wallet.totalDeposited) !== expectedGrossByUser.get(userId)) {
      errors.push(`${userId}: total deposited does not equal audited gross deposits.`);
    }
    if (wallet && numberOrNull(wallet.totalDepositFees) !== expectedFeesByUser.get(userId)) {
      errors.push(`${userId}: total deposit fees do not equal audited commissions.`);
    }
  }

  const report = {
    schemaVersion: 1,
    projectId: context.projectId,
    runId: context.runId,
    auditedAt: new Date().toISOString(),
    passed: errors.length === 0,
    intentCount: audited.length,
    userCount: expectedBalanceByUser.size,
    creditedTotal: audited.reduce((sum, item) => money.add(sum, item.creditedAmount), 0),
    uniqueProviderTransactionCount: providerIds.size,
    errors,
  };
  const outputPath = path.resolve(
    process.env.LOAD_TEST_AUDIT_OUTPUT ??
      path.join(
        __dirname,
        "..",
        "..",
        "load-tests",
        "results",
        `${context.runId}-financial-audit.json`
      )
  );
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf8");
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  auditIntent,
  loadTestContext,
  mapWithConcurrency,
  numberOrNull,
};
