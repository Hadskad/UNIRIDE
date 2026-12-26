const money = require("../money");
const { readFile } = require("node:fs/promises");
const { parseArgs } = require("node:util");
const { loadTestContext, auditIntent } = require("./audit-funding-load-run");
const { buildAccountingPosting } = require("../walletStore");

async function main() {
  const { values } = parseArgs({ options: {
    qr: { type: "string" }, payouts: { type: "string", default: "0" },
    deposits: { type: "string", default: "0" }, baseline: { type: "boolean" },
    fixtures: { type: "string" },
  } });
  for (const name of ["qr", "payouts", "deposits"]) {
    if (!/^\d+$/.test(values[name] ?? "") || !Number.isSafeInteger(Number(values[name]))) {
      throw new Error("Provide an exact expected count for --" + name + ".");
    }
  }
  const { projectId, runId, clientRequestPrefix: prefix } = loadTestContext();
  if (!values.fixtures) throw new Error("Supply the run's --fixtures file for the opening balances.");
  const fixtures = JSON.parse(await readFile(values.fixtures, "utf8"));
  if (fixtures.runId !== runId || fixtures.projectId !== projectId) {
    throw new Error("Opening balance fixtures must match the staging project and run.");
  }
  const expectedBalances = new Map();
  for (const actor of [...fixtures.students, ...fixtures.drivers]) {
    if (!actor.uid?.startsWith("loadtest_" + runId + "_") ||
        !Number.isSafeInteger(actor.openingBalanceNgn) || actor.openingBalanceNgn < 0 ||
        expectedBalances.has(actor.uid)) throw new Error("Invalid opening balance fixture.");
    expectedBalances.set(actor.uid, actor.openingBalanceNgn);
  }
  const firestore = require("../firebase").firestore();
  if (projectId !== "uniride-staging" || firestore.projectId !== projectId) {
    throw new Error("This audit is restricted to the confirmed staging project.");
  }
  function operations(collection) {
    return firestore.collection(collection).where("clientRequestId", ">=", prefix)
      .where("clientRequestId", "<", prefix + "\uf8ff").stream();
  }
  const findings = [];
  const counts = { qr: 0, payouts: 0, deposits: 0 };
  const seen = new Set();
  function apply(uid, delta) {
    const balance = money.add(expectedBalances.get(uid), delta);
    if (!Number.isSafeInteger(balance)) findings.push("Missing or invalid balance for " + uid + ".");
    else expectedBalances.set(uid, balance);
  }
  function assertUnique(key, label) {
    if (!key || seen.has(key)) findings.push(label + ": missing or duplicate reference.");
    else seen.add(key);
  }

  for await (const row of operations("wallet_payment_attempts")) {
    const payment = row.data();
    counts.qr += 1;
    if (payment.status !== "successful") {
      findings.push(row.id + ": QR payment did not succeed.");
      continue;
    }
    assertUnique(payment.transactionId, row.id);
    apply(payment.studentId, -payment.walletDebitAmount);
    apply(payment.driverId, payment.driverAmount);
    const [transaction, debit, credit] = await firestore.getAll(
      firestore.doc("wallet_transactions/" + payment.transactionId),
      firestore.doc("wallet_ledger/ledger_" + payment.transactionId + "_student"),
      firestore.doc("wallet_ledger/ledger_" + payment.transactionId + "_driver")
    );
    if (!transaction.exists || debit.data()?.amount !== payment.walletDebitAmount ||
        debit.data()?.userId !== payment.studentId || credit.data()?.amount !== payment.driverAmount ||
        credit.data()?.userId !== payment.driverId) {
      findings.push(row.id + ": transaction or wallet ledger does not match the receipt.");
    }
    if (!values.baseline) {
      try {
        const posting = buildAccountingPosting({ journal: payment.posting, entries: payment.posting?.entries });
        if (posting.sourceId !== payment.transactionId || posting.journalId !== "qr_" + payment.transactionId ||
            posting.totalDebitsMinor !== money.wholeNairaToKobo(payment.walletDebitAmount) ||
            posting.entries.find((line) => line.userId === payment.studentId)?.debitMinor !==
              money.wholeNairaToKobo(payment.walletDebitAmount) ||
            posting.entries.find((line) => line.userId === payment.driverId)?.creditMinor !==
              money.wholeNairaToKobo(payment.driverAmount) ||
            posting.entries.filter((line) => line.accountType === "revenue")
              .reduce((total, line) => money.add(total, line.creditMinor), 0) !== money.wholeNairaToKobo(payment.totalPlatformFeeAmount)) {
          throw new Error("Posting does not match the payment.");
        }
      } catch (error) {
        findings.push(row.id + ": " + error.message);
      }
    }
  }
  for await (const row of operations("withdrawals")) {
    const withdrawal = row.data();
    counts.payouts += 1;
    const [hold, success] = await firestore.getAll(
      firestore.doc("accounting_journals/" + row.id + "_lock"),
      firestore.doc("accounting_journals/" + row.id + "_success")
    );
    if (withdrawal.status !== "successful" || !hold.exists || !success.exists ||
        hold.data()?.totalDebitsMinor !== money.wholeNairaToKobo(withdrawal.amount) ||
        success.data()?.totalCreditsMinor !== money.wholeNairaToKobo(withdrawal.amount)) {
      findings.push(row.id + ": withdrawal outcome or journal is incomplete.");
    }
    assertUnique(withdrawal.flutterwaveTransferId, row.id);
    apply(withdrawal.driverId, -withdrawal.amount);
  }
  for await (const row of operations("funding_intents")) {
    counts.deposits += 1;
    const result = await auditIntent({ firestore, snapshot: row });
    findings.push(...result.errors);
    if (!values.baseline) {
      const intent = row.data();
      const journal = intent.depositId
        ? await firestore.doc("accounting_journals/deposit_" + intent.depositId).get() : null;
      if (!journal?.exists || journal.data()?.totalDebitsMinor !== result.grossAmountKobo ||
          String(journal.data()?.metadata?.providerTransactionId) !== result.providerTransactionId) {
        findings.push(row.id + ": deposit journal is missing or disagrees with provider evidence.");
      }
    }
    assertUnique(result.providerTransactionId, row.id);
    apply(result.userId, result.creditedAmount);
  }
  const balances = [...expectedBalances.entries()];
  for (let offset = 0; offset < balances.length; offset += 100) {
    const batch = balances.slice(offset, offset + 100);
    const snapshots = await firestore.getAll(...batch.map(([uid]) => firestore.doc("wallets/" + uid)));
    for (const snapshot of snapshots) {
      const data = snapshot.data();
      if (data?.currency !== "NGN" || data?.availableBalance !== expectedBalances.get(snapshot.id) ||
          (data.pendingWithdrawalBalance ?? 0) !== 0) {
        findings.push(snapshot.id + ": wallet does not match its audited movements.");
      }
    }
  }
  for (const [key, count] of Object.entries(counts)) {
    if (Number(values[key]) !== count) findings.push(key + ": actual count " + count + " differs from expected " + values[key] + ".");
  }
  process.stdout.write(JSON.stringify({ runId, counts, passed: findings.length === 0, findings }, null, 2) + "\n");
  if (findings.length) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});

