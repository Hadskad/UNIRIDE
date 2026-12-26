const { parseArgs } = require("node:util");
const { FieldPath } = require("firebase-admin/firestore");
const { loadWalletSeal } = require("../walletSeal");
const { CASES, CHECKPOINTS, createWalletVerifier } = require("../walletIntegrityVerifier");

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: false, options: {
    project: { type: "string" },
    "check-empty": { type: "boolean" }, "verify-restore": { type: "boolean" }, "check-key-retirement": { type: "boolean" },
  } });
  if (positionals.length || !values.project ||
      [values["check-empty"], values["verify-restore"], values["check-key-retirement"]].filter(Boolean).length !== 1) {
    throw new Error("Supply --project and exactly one of --check-empty, --verify-restore or --check-key-retirement.");
  }
  const firestore = require("../firebase").firestore();
  if (firestore.projectId !== values.project) throw new Error("Firestore target does not match --project.");
  if (!values["check-key-retirement"] && process.env.WALLET_SPENDING_PAUSED !== "true") {
    throw new Error("Pause spending on all live instances before running this certification command.");
  }
  const seal = loadWalletSeal(firestore.projectId);
  const verifier = createWalletVerifier({ firestore, seal });
  const issues = [];
  let issueCount = 0;
  let inspected = 0;
  function issue(id, reason) {
    issueCount++;
    if (issues.length < 100) issues.push({ id, reason });
  }
  if (values["check-empty"]) {
    for (const source of ["wallet_ledger", "accounting_journals"]) {
      if (!(await firestore.collection(source).limit(1).get()).empty) issue(source, "financial_history_exists");
    }
    if (!(await firestore.collection("wallet_payment_attempts").where("status", "==", "successful")
      .limit(1).get()).empty) issue("wallet_payment_attempts", "financial_history_exists");
  }
  for await (const wallet of firestore.collection("wallets").orderBy(FieldPath.documentId()).stream()) {
    inspected++;
    if (values["check-empty"]) {
      if (seal.readWallet(wallet.id, wallet.data())?.walletVersion !== 0 || wallet.get("integrityHold") === true) {
        issue(wallet.id, "not_a_sealed_genesis");
      }
      continue;
    }
    if (values["check-key-retirement"]) {
      if (wallet.get("walletSealKeyId") !== seal.activeKeyId || !seal.readWallet(wallet.id, wallet.data())) {
        issue(wallet.id, "wallet_still_needs_reseal");
      }
      continue;
    }
    let result = await verifier.inspect(wallet.id, { fullReplay: true });
    while (result.status === "progress") {
      result = await verifier.inspect(wallet.id, { fullReplay: true, replayFrom: result.expected });
    }
    if (result.status !== "healthy") issue(wallet.id, result.reason ?? result.status);
  }
  if (values["check-key-retirement"]) {
    for await (const doc of firestore.collection(CHECKPOINTS).orderBy(FieldPath.documentId()).stream()) {
      const state = doc.data();
      if (state.walletSealKeyId !== seal.activeKeyId || !seal.verifyCheckpoint(doc.id, state)) {
        issue(doc.id, "checkpoint_still_needs_reseal");
      }
    }
  }
  if (values["verify-restore"] || values["check-empty"]) {
    for await (const doc of firestore.collection("wallet_provisioning").orderBy(FieldPath.documentId()).stream()) {
      if (!(await firestore.doc("wallets/" + doc.id).get()).exists) issue(doc.id, "missing_provisioned_wallet");
    }
    const open = await firestore.collection(CASES).where("status", "==", "open").count().get();
    if (open.data().count > 0) issue(CASES, "open_integrity_cases");
  }
  process.stdout.write(JSON.stringify({ project: values.project, inspected, issueCount, issues }, null, 2) + "\n");
  if (issueCount > 0) process.exitCode = 2;
}

main().catch((error) => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
