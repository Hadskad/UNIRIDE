const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { createWalletStore } = require("../walletStore");
const { commitWalletClose, generateWalletClose, recordProviderMovement, recordRoundingAdjustment,
  resolveDeductionCase } = require("../walletClose");
const { normalizeFunding } = require("../money");

test("two closes retain rounding residuals and only supported adjustments can clear them", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (context) => {
  const id = "demo-rounding-close-" + randomUUID().slice(0, 8);
  const app = initializeApp({ projectId: id }, id);
  context.after(() => deleteApp(app));
  const firestore = getFirestore(app);
  const wallets = createWalletStore({ firestore });
  const firstDay = "2026-01-21";
  const nextDay = "2026-01-22";
  const record = (day, reference) => wallets.postAccountingJournal({ journal: {
    journalId: reference, sourceId: reference, sourceType: "wallet_deposit_credit", currency: "NGN",
    occurredAt: new Date(day + "T12:00:00Z"),
    metadata: { providerTransactionId: reference, grossAmountKobo: 101, providerFeeKobo: 0,
      normalization: normalizeFunding("1.005") },
  }, entries: [
    { accountId: "asset:provider:flutterwave:clearing:NGN", accountType: "asset", ownerType: "provider",
      currency: "NGN", debitMinor: 101 },
    { accountId: "liability:user:student:available:NGN", accountType: "liability", ownerType: "user",
      currency: "NGN", creditMinor: 101 },
  ] });
  const evidence = (day, ref, balance) => ({
    businessDate: day, coverage: ["native", "hosted", "permanent"],
    funding: [{ reference: ref, amountKobo: 101 }], payouts: [], payoutReversals: [], bank: [], providerMovements: [],
    closingBalances: { flutterwaveKobo: balance, operatingBankKobo: 0, providerEvidence: "provider_" + ref,
      bankEvidence: "bank_" + ref },
  });
  await record(firstDay, "first");
  const firstEvidence = evidence(firstDay, "first", 101);
  const first = await generateWalletClose({ firestore, day: firstDay, evidence: firstEvidence });
  assert.equal(first.rounding.residualNgn, "0.005");
  await commitWalletClose({ firestore, day: firstDay, evidence: firstEvidence,
    asOf: first.asOf, previewId: first.previewId, operator: "finance" });
  await record(nextDay, "second");
  const nextEvidence = evidence(nextDay, "second", 201);
  const next = await generateWalletClose({ firestore, day: nextDay, evidence: nextEvidence });
  assert.equal(next.rounding.residualNgn, "0.010");
  assert.equal(next.balancedAgainstEvidence, false);
  const separatelyReviewed = await generateWalletClose({ firestore, day: nextDay, evidence: nextEvidence });
  assert.notEqual(separatelyReviewed.previewId, next.previewId);
  const input = { businessDate: nextDay, providerReference: "rounding_statement", evidenceReference: "statement_line",
    previewId: next.previewId, asOf: next.asOf, closeEvidence: nextEvidence, deltaKobo: -1 };
  await assert.rejects(recordRoundingAdjustment({ firestore, wallets, operator: "finance",
    input: { ...input, deltaKobo: -2 } }), /do not support/);
  const alternate = { ...input, evidenceReference: "separately_reviewed_statement",
    previewId: separatelyReviewed.previewId, asOf: separatelyReviewed.asOf };
  const apply = (source) => recordRoundingAdjustment({ firestore, wallets, operator: "finance", input: source });
  const submissions = [input, input, alternate];
  const results = await Promise.allSettled(submissions.map(apply));
  const winners = results.map((result, index) => ({ result, index })).filter(({ result }) =>
    result.status === "fulfilled" && result.value.alreadyRecorded === false);
  assert.equal(winners.length, 1);
  assert.ok(results.some((result) => result.status === "rejected"));
  assert.equal((await apply(submissions[winners[0].index])).alreadyRecorded, true);
  await assert.rejects(recordRoundingAdjustment({ firestore, wallets, operator: "finance",
    input: { ...input, evidenceReference: "another_statement_line" } }), /checkpoint changed/);
  const verified = await generateWalletClose({ firestore, day: nextDay, evidence: nextEvidence });
  assert.equal(verified.rounding.residualNgn, "0.000");
  assert.equal(verified.balancedAgainstEvidence, true);
  assert.equal(verified.totalsKobo["expense:platform:currency_rounding:NGN"], 1);
  await commitWalletClose({ firestore, day: nextDay, evidence: nextEvidence,
    asOf: verified.asOf, previewId: verified.previewId, operator: "finance" });
});

test("daily close reconciles verified movements and holds unresolved deductions in an exception account", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const id = "demo-wallet-close-" + randomUUID().slice(0, 8);
  const app = initializeApp({ projectId: id }, id);
  const firestore = getFirestore(app);
  const wallets = createWalletStore({ firestore });
  const day = "2026-01-21";
  const deposit = {
    journalId: "deposit_1", sourceType: "wallet_deposit_credit", sourceId: "dep_1",
    currency: "NGN", occurredAt: new Date(day + "T12:00:00Z"),
    metadata: { providerTransactionId: "charge_1", grossAmountKobo: 100_000 },
  };
  try {
    await wallets.postAccountingJournal({ journal: deposit, entries: [
      { accountId: "asset:provider:flutterwave:clearing:NGN", accountType: "asset",
        ownerType: "provider", currency: "NGN", debitMinor: 100_000 },
      { accountId: "liability:user:student_1:available:NGN", accountType: "liability",
        ownerType: "user", currency: "NGN", creditMinor: 100_000 },
    ] });
    const settlement = {
      kind: "settlement", businessDate: day, providerReference: "settlement_1",
      evidenceReference: "flutterwave_report_1", bankReference: "bank_credit_1",
      bankEvidenceReference: "bank_report_1", amountKobo: 97_000,
    };
    const record = (input) => recordProviderMovement({ firestore, wallets, input, operator: "operator_1" });
    const records = await Promise.all([record(settlement), record(settlement)]);
    assert.deepEqual(records.map((record) => record.alreadyRecorded).sort(), [false, true]);
    await assert.rejects(record({ ...settlement, amountKobo: 96_000 }), /different evidence/);
    await assert.rejects(record({ ...settlement, providerReference: "settlement_2" }), /already belongs/);
    const deduction = await record({
      kind: "deduction", businessDate: day, providerReference: "deduction_1",
      evidenceReference: "flutterwave_report_1", amountKobo: 3_000, owner: "finance",
    });
    const evidence = {
      businessDate: day,
      coverage: ["native", "hosted", "permanent"],
      closingBalances: { flutterwaveKobo: 0, operatingBankKobo: 97_000,
        bankEvidence: "bank_statement", providerEvidence: "flutterwave_statement" },
      funding: [{ reference: "charge_1", amountKobo: 100_000 }, { reference: "late_charge", amountKobo: 10_000 }],
      carryForward: [{ kind: "funding", reference: "late_charge", owner: "finance",
        reason: "Provider statement received before corresponding wallet credit.", evidenceReference: "ps_1" }],
      payouts: [], payoutReversals: [],
      providerMovements: [
        { reference: "settlement_1", amountKobo: 97_000 },
        { reference: "deduction_1", amountKobo: 3_000 },
      ],
      bank: [{ reference: "bank_credit_1", amountKobo: 97_000 }],
    };
    const close = await generateWalletClose({ firestore, day, evidence });
    assert.equal(close.balancedAgainstEvidence, true);
    assert.equal(close.totalsKobo.available, 100_000);
    assert.equal(close.totalsKobo["asset:provider:flutterwave:clearing:NGN"], 0);
    assert.equal(close.openCases[0].amountKobo, 3_000);
    assert.equal(close.openCases[0].owner, "finance");
    assert.equal(close.outstandingCount, 2);
    const commit = () => commitWalletClose({ firestore, day, evidence, operator: "operator_1",
      asOf: close.asOf, previewId: close.previewId });
    const committed = await Promise.all([commit(), commit()]);
    assert.deepEqual(committed.map((row) => row.alreadyCommitted).sort(), [false, true]);
    await wallets.postAccountingJournal({ journal: {
      ...deposit, journalId: "deposit_late", sourceId: "deposit_late",
      metadata: { providerTransactionId: "late_charge", grossAmountKobo: 10_000 },
    }, entries: [
      { accountId: "asset:provider:flutterwave:clearing:NGN", accountType: "asset",
        ownerType: "provider", currency: "NGN", debitMinor: 10_000 },
      { accountId: "liability:user:student_1:available:NGN", accountType: "liability",
        ownerType: "user", currency: "NGN", creditMinor: 10_000 },
    ] });
    const resolve = () => resolveDeductionCase({ firestore, wallets, operator: "operator_2",
      input: { caseId: deduction.id, evidenceReference: "verified_expense_1",
        resolution: "verified_expense", businessDate: "2026-01-22" } });
    assert.equal((await resolve()).alreadyResolved, false);
    assert.equal((await resolve()).alreadyResolved, true);
    const nextEvidence = { ...evidence, businessDate: "2026-01-22", funding: [], providerMovements: [], bank: [],
      carryForward: [], closingBalances: { ...evidence.closingBalances, flutterwaveKobo: 10_000 } };
    const next = await generateWalletClose({ firestore, day: "2026-01-22", evidence: nextEvidence });
    assert.equal(next.openCases.length, 0);
    assert.equal(next.balancedAgainstEvidence, true);
    assert.equal(next.totalsKobo.available, 110_000);
    assert.deepEqual(next.scanned, { journal: 2, qr: 0, outstanding: 2 });
    assert.deepEqual(next.lateAdjustments, [{ journalId: "deposit_late", businessDate: day }]);
    assert.equal(next.totalsKobo["asset:platform:unexplained_provider_deductions:NGN"], 0);
    assert.equal(next.totalsKobo["expense:platform:verified_provider_deduction:NGN"], 3_000);
    assert.equal((await commitWalletClose({ firestore, day: next.day, evidence: nextEvidence,
      asOf: next.asOf, previewId: next.previewId, operator: "operator_2" })).alreadyCommitted, false);
  } finally {
    await deleteApp(app);
  }
});

test("a future posting is carried forward and a failed close cannot move the checkpoint", {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async (context) => {
  const projectId = "demo-close-deferred-" + randomUUID().slice(0, 8);
  const app = initializeApp({ projectId }, projectId);
  context.after(() => deleteApp(app));
  const firestore = getFirestore(app);
  const wallets = createWalletStore({ firestore });
  const start = "2026-01-21";
  const next = "2026-01-22";
  await recordProviderMovement({ firestore, wallets, operator: "finance", input: {
    kind: "opening_bank_float", businessDate: next, providerReference: "opening",
    amountKobo: 2000, evidenceReference: "provider_export", bankReference: "bank_opening",
    bankEvidenceReference: "bank_export",
  } });
  const evidence = (businessDate, bank, operatingBankKobo) => ({
    businessDate, bank, funding: [], payouts: [], payoutReversals: [], providerMovements: [],
    closingBalances: { operatingBankKobo, flutterwaveKobo: 0, providerEvidence: "provider", bankEvidence: "bank" },
    coverage: ["native", "hosted", "permanent"],
  });
  async function close(day, source) {
    const preview = await generateWalletClose({ firestore, day, evidence: source });
    const result = await commitWalletClose({ firestore, day, evidence: source, operator: "finance",
      asOf: preview.asOf, previewId: preview.previewId });
    return { preview, result };
  }
  const first = await close(start, evidence(start, [], 0));
  assert.equal(first.preview.outstanding[0].type, "future_posting");
  const flawed = await close(next, evidence(next, [{ reference: "bank_opening", amountKobo: 1900 }], 2000));
  assert.equal(flawed.result.committed, false);
  assert.equal((await firestore.doc("wallet_close_state/current").get()).get("day"), start);
  const repaired = await close(next, evidence(next, [{ reference: "bank_opening", amountKobo: 2000 }], 2000));
  assert.equal(repaired.preview.outstandingCount, 0);
  assert.deepEqual(repaired.preview.scanned, { journal: 0, qr: 0, outstanding: 1 });
  const cases = await firestore.collection("wallet_close_cases").get();
  assert.equal(cases.size, 1);
  assert.equal(cases.docs[0].get("status"), "resolved");
});

