const { createHash } = require("node:crypto");
const { FieldPath, FieldValue, Timestamp } = require("firebase-admin/firestore");
const {
  buildFlutterwaveClearingAccountId,
  buildOperatingBankAccountId,
  buildOpeningBalanceOffsetAccountId,
  platformAccountingLine,
} = require("./walletStore");
const { assertCanonicalPosting, readCanonicalJournal, readCanonicalQr } = require("./walletIntegrityVerifier");
const money = require("./money");

const CASES = "wallet_close_cases";
const SOURCES = {
  journal: { collection: "accounting_journals", commitField: "createdAt" },
  qr: { collection: "wallet_payment_attempts", commitField: "completedAt" },
};
const STATE = "wallet_close_state";
const ROUNDING_STATE = "wallet_close_rounding_state";
const CLOSES = "wallet_closes";
const PLANS = "wallet_close_plans";
const CLEARED = "provider_settlements";
const BANK_CLAIMS = "wallet_close_bank_claims";
const FUNDING_RAILS = ["permanent", "native", "hosted"];
const CLEARING = buildFlutterwaveClearingAccountId();
const BANK = buildOperatingBankAccountId();
const EXCEPTIONS = "asset:platform:unexplained_provider_deductions:NGN";
const PROVIDER_EXPENSE = "expense:provider:flutterwave:settlement_fee:NGN";

function required(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 240) {
    throw new Error(field + " is required and must contain at most 240 characters.");
  }
  return value.trim();
}

function kobo(amount, field) {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error(field + " must be a positive integer in kobo.");
  }
  return amount;
}

function dateWindow(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) {
    throw new Error("Use a Lagos business date in YYYY-MM-DD format.");
  }
  const midnightUtc = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(midnightUtc.getTime()) || midnightUtc.toISOString().slice(0, 10) !== day) {
    throw new Error("Invalid Lagos business date.");
  }
  const start = new Date(midnightUtc.getTime() - 60 * 60 * 1000);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

function movementId(kind, reference) {
  return createHash("sha256").update(JSON.stringify([kind, reference])).digest("hex");
}

function normalizeMovement(input) {
  const kind = required(input?.kind, "kind");
  if (!["settlement", "treasury_funding", "opening_bank_float", "provider_fee", "deduction"].includes(kind)) {
    throw new Error("Unrecognized provider movement.");
  }
  const providerReference = required(input.providerReference, "providerReference");
  const needsBankEvidence = ["settlement", "treasury_funding", "opening_bank_float"].includes(kind);
  return {
    kind,
    businessDate: required(input.businessDate, "businessDate"),
    providerReference,
    evidenceReference: required(input.evidenceReference, "evidenceReference"),
    amountKobo: kobo(input.amountKobo, "amountKobo"),
    bankReference: needsBankEvidence ? required(input.bankReference, "bankReference") : null,
    bankEvidenceReference: needsBankEvidence
      ? required(input.bankEvidenceReference, "bankEvidenceReference") : null,
    ...(kind === "deduction" ? { owner: required(input.owner, "owner") } : {}),
  };
}

async function recordProviderMovement({ firestore, wallets, input, operator }) {
  const movement = normalizeMovement(input);
  const { start } = dateWindow(movement.businessDate);
  if (start > new Date()) throw new Error("Movement business date is in the future.");
  const actor = required(operator, "operator");
  const id = movementId("provider_movement", movement.providerReference);
  const evidence = firestore.collection(CLEARED).doc(id);
  const bankClaim = movement.bankReference == null ? null
    : firestore.collection(BANK_CLAIMS).doc(movementId("bank", movement.bankReference));
  return firestore.runTransaction(async (transaction) => {
    const previous = await transaction.get(evidence);
    if (previous.exists) {
      const data = previous.data();
      if (Object.keys(movement).some((key) => movement[key] !== data[key])) {
        throw new Error("Provider reference already has different evidence. Open an operator case.");
      }
      return { id, alreadyRecorded: true };
    }
    if (bankClaim && (await transaction.get(bankClaim)).exists) {
      throw new Error("Bank statement reference already belongs to a provider movement.");
    }
    const accounts = {
      settlement: [BANK, "asset", CLEARING, "asset"],
      treasury_funding: [CLEARING, "asset", BANK, "asset"],
      opening_bank_float: [BANK, "asset", buildOpeningBalanceOffsetAccountId(), "equity"],
      provider_fee: [PROVIDER_EXPENSE, "expense", CLEARING, "asset"],
      deduction: [EXCEPTIONS, "asset", CLEARING, "asset"],
    };
    const [debitAccount, debitType, creditAccount, creditType] = accounts[movement.kind];
    const line = (accountId, accountType, debitMinor, creditMinor) => {
      if (accountId === CLEARING) {
        return { accountId, accountType, ownerType: "provider", provider: "flutterwave",
          currency: "NGN", debitMinor, creditMinor };
      }
      if (accountId === BANK) {
        return { accountId, accountType, ownerType: "bank",
          currency: "NGN", debitMinor, creditMinor };
      }
      return platformAccountingLine(accountId, accountType, debitMinor, creditMinor);
    };
    await wallets.postAccountingJournalInTransaction({
      transaction,
      journal: {
        journalId: "provider_" + id,
        idempotencyKey: id,
        sourceType: "provider_" + movement.kind,
        sourceId: id,
        currency: "NGN",
        occurredAt: start,
        metadata: { ...movement, operator: actor },
      },
      entries: [
        line(debitAccount, debitType, movement.amountKobo, 0),
        line(creditAccount, creditType, 0, movement.amountKobo),
      ],
    });
    const createdAt = FieldValue.serverTimestamp();
    transaction.create(evidence, { ...movement, operator: actor, createdAt });
    if (bankClaim) transaction.create(bankClaim, { movementId: id, createdAt });
    if (movement.kind === "deduction") {
      transaction.create(firestore.collection(CASES).doc(id), {
        ...movement, movementId: id, operator: actor, status: "open", createdAt,
      });
    }
    return { id, alreadyRecorded: false };
  });
}


async function resolveDeductionCase({ firestore, wallets, input, operator }) {
  const caseId = required(input.caseId, "caseId");
  if (!/^[a-f0-9]{64}$/.test(caseId)) throw new Error("Invalid deduction case ID.");
  const evidenceReference = required(input.evidenceReference, "evidenceReference");
  const resolution = required(input.resolution, "resolution");
  if (!["provider_recovered", "verified_expense"].includes(resolution)) {
    throw new Error("Unsupported deduction resolution.");
  }
  const businessDate = required(input.businessDate, "businessDate");
  const { start } = dateWindow(businessDate);
  const actor = required(operator, "operator");
  const caseRef = firestore.collection(CASES).doc(caseId);
  const claimRef = firestore.collection(CLEARED).doc(movementId("case_resolution", evidenceReference));
  return firestore.runTransaction(async (transaction) => {
    const [snapshot, claim] = await Promise.all([transaction.get(caseRef), transaction.get(claimRef)]);
    if (!snapshot.exists) throw new Error("Deduction case not found.");
    const deduction = snapshot.data();
    if (deduction.status === "resolved") {
      if (deduction.resolution !== resolution || deduction.resolutionEvidence !== evidenceReference ||
          deduction.resolutionDate !== businessDate) throw new Error("Case already resolved differently.");
      return { caseId, alreadyResolved: true };
    }
    if (deduction.status !== "open" || claim.exists || businessDate < deduction.businessDate ||
        start > new Date()) throw new Error("Invalid or already claimed case evidence.");
    const amount = kobo(deduction.amountKobo, "case amount");
    const debit = resolution === "provider_recovered"
      ? { accountId: CLEARING, accountType: "asset", ownerType: "provider",
        provider: "flutterwave", currency: "NGN", debitMinor: amount }
      : platformAccountingLine("expense:platform:verified_provider_deduction:NGN", "expense", amount, 0);
    await wallets.postAccountingJournalInTransaction({
      transaction,
      journal: {
        journalId: "resolve_" + caseId,
        sourceType: "provider_deduction_resolution",
        sourceId: caseId,
        idempotencyKey: caseId,
        occurredAt: start,
        currency: "NGN",
        metadata: { businessDate, resolution, evidenceReference, operator: actor },
      },
      entries: [debit, platformAccountingLine(EXCEPTIONS, "asset", 0, amount)],
    });
    const resolvedAt = FieldValue.serverTimestamp();
    transaction.create(claimRef, { caseId, resolution, evidenceReference, operator: actor, resolvedAt });
    transaction.update(caseRef, { status: "resolved", resolution, resolutionDate: businessDate,
      resolutionEvidence: evidenceReference, resolvedBy: actor, resolvedAt });
    return { caseId, alreadyResolved: false };
  });
}

function evidenceIndex(rows, field) {
  if (!Array.isArray(rows)) throw new Error("Evidence must contain a " + field + " array.");
  const indexed = new Map();
  for (const row of rows) {
    const ref = required(row.reference, field + ".reference");
    if (indexed.has(ref)) throw new Error("Duplicate evidence reference in " + field + ".");
    indexed.set(ref, kobo(row.amountKobo, field + ".amountKobo"));
  }
  return indexed;
}

function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value != null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + stableJson(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function digest(value) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function encodeTime(time) {
  return [time.seconds, time.nanoseconds];
}

function decodeTime(time) {
  if (!Array.isArray(time) || time.length !== 2 || !time.every(Number.isSafeInteger)) {
    throw new Error("Use the asOf timestamp from the close preview.");
  }
  return new Timestamp(...time);
}

function businessDate(time) {
  if (typeof time?.toMillis !== "function") throw new Error("Canonical posting has no business timestamp.");
  return new Date(time.toMillis() + 3_600_000).toISOString().slice(0, 10);
}

function isBefore(a, b) {
  return a.seconds < b.seconds || a.seconds === b.seconds && a.nanoseconds < b.nanoseconds;
}

function outstandingCollection(firestore, previewId) {
  return firestore.collection(PLANS).doc(previewId).collection("outstanding");
}

async function loadOutstanding(firestore, state) {
  if (!state || state.outstandingCount === 0) return [];
  const rows = [];
  for await (const row of outstandingCollection(firestore, state.previewId).orderBy(FieldPath.documentId()).stream()) {
    rows.push({ id: row.id, ...row.data() });
  }
  if (rows.length !== state.outstandingCount || digest(rows) !== state.outstandingDigest) {
    throw new Error("Outstanding records do not match the last verified close.");
  }
  return rows;
}

async function readPosting(firestore, kind, snapshot) {
  if (kind === "qr" && snapshot.exists && snapshot.get("status") !== "successful") return null;
  const posting = kind === "journal"
    ? await readCanonicalJournal({ firestore, reader: firestore, snapshot })
    : readCanonicalQr(snapshot);
  assertCanonicalPosting(posting);
  return posting;
}

function carryForwardIndex(evidence) {
  const carry = new Map();
  if (evidence.carryForward != null && !Array.isArray(evidence.carryForward)) {
    throw new Error("carryForward must be an array.");
  }
  for (const entry of evidence.carryForward ?? []) {
    const kind = required(entry.kind, "carryForward.kind");
    const reference = required(entry.reference, "carryForward.reference");
    if (!["funding", "payout", "payout_reversal", "provider_movement", "bank"].includes(kind)) {
      throw new Error("This discrepancy cannot be carried forward.");
    }
    const id = movementId("outstanding_" + kind, reference);
    if (carry.has(id)) throw new Error("Duplicate carry-forward reference.");
    carry.set(id, {
      owner: required(entry.owner, "carryForward.owner"), reason: required(entry.reason, "carryForward.reason"),
      evidenceReference: required(entry.evidenceReference, "carryForward.evidenceReference"),
    });
  }
  return carry;
}

async function prepareClose({ firestore, day, evidence, asOf }) {
  const { start, end } = dateWindow(day);
  const [checkpoint, roundingState] = await firestore.runTransaction((tx) => Promise.all([
    tx.get(firestore.collection(STATE).doc("current")),
    tx.get(firestore.collection(ROUNDING_STATE).doc("current")),
  ]), { readOnly: true });
  const prior = checkpoint.data();
  const cutoff = asOf == null ? checkpoint.readTime : decodeTime(asOf);
  const roundingRevision = money.kobo(roundingState.get("revision") ?? 0);
  const lastAdjustmentAt = roundingState.get("adjustedAt");
  if (lastAdjustmentAt && isBefore(cutoff, lastAdjustmentAt)) {
    throw new Error("The rounding checkpoint changed. Generate and review a new preview.");
  }
  if (isBefore(checkpoint.readTime, cutoff)) throw new Error("The close preview time cannot be in the future.");
  if (cutoff.toMillis() < end.getTime()) throw new Error("The Lagos business date has not ended.");
  if (prior && dateWindow(prior.day).end.getTime() !== start.getTime()) {
    throw new Error("Close the next consecutive Lagos business date.");
  }
  if (prior && !isBefore(decodeTime(prior.asOf), cutoff)) {
    throw new Error("The next close must use a later read cutoff.");
  }
  if (evidence?.businessDate !== day) throw new Error("Evidence date does not match the Lagos business date.");
  const closingBalances = evidence.closingBalances;
  for (const key of ["flutterwaveKobo", "operatingBankKobo"]) {
    if (!Number.isSafeInteger(closingBalances?.[key]) || closingBalances[key] < 0) {
      throw new Error("A verified closing balance is required for " + key + ".");
    }
  }
  const evidenceRefs = {
    provider: required(closingBalances.providerEvidence, "closingBalances.providerEvidence"),
    bank: required(closingBalances.bankEvidence, "closingBalances.bankEvidence"),
  };
  const evidenceRows = new Map([
    ["funding", evidenceIndex(evidence.funding, "funding")],
    ["payout", evidenceIndex(evidence.payouts, "payouts")],
    ["payout_reversal", evidenceIndex(evidence.payoutReversals, "payoutReversals")],
    ["provider_movement", evidenceIndex(evidence.providerMovements, "providerMovements")],
    ["bank", evidenceIndex(evidence.bank, "bank")],
  ]);
  const carry = carryForwardIndex(evidence);
  const findings = [];
  for (const rail of FUNDING_RAILS) {
    if (!Array.isArray(evidence.coverage) || !evidence.coverage.includes(rail)) findings.push({ kind: "funding_coverage_missing", rail });
  }
  const totals = { ...prior?.totalsKobo };
  let roundingDifferenceNgn = "0";
  let roundingAdjustmentKobo = 0;
  const outstanding = new Map();
  const fromPrior = await loadOutstanding(firestore, prior);
  let postings = prior?.postings ?? 0;
  let dayPostings = 0;
  const lateAdjustments = [];
  const cursors = { journal: null, qr: null, ...prior?.cursors };
  const scanned = { journal: 0, qr: 0, outstanding: fromPrior.length };
  const compared = new Set();
  const resolvedCases = new Set();
  const settledWithdrawals = new Set();

  function discrepancy(kind, rawReference, ledgerKobo, evidenceKobo, originDate, priorApproval) {
    const reference = required(rawReference, kind + ".reference");
    const id = movementId("outstanding_" + kind, reference);
    const approval = carry.get(id) ?? priorApproval;
    if (carry.has(id)) carry.delete(id);
    if (approval && (ledgerKobo == null || evidenceKobo == null)) {
      outstanding.set(id, { id, type: "unmatched", kind, reference, ledgerKobo, evidenceKobo,
        businessDate: originDate, approval });
    } else {
      findings.push({ kind, reference, ledgerKobo, evidenceKobo });
    }
  }

  function compare(kind, rawReference, amount, originDate) {
    const reference = required(rawReference, kind + ".reference");
    kobo(amount, kind + ".ledgerAmount");
    const id = movementId("outstanding_" + kind, reference);
    if (compared.has(id)) throw new Error("Duplicate ledger evidence reference: " + reference);
    compared.add(id);
    const index = evidenceRows.get(kind);
    const other = index.get(reference) ?? null;
    index.delete(reference);
    const past = outstanding.get(id);
    outstanding.delete(id);
    if ((other ?? past?.evidenceKobo ?? null) !== amount) {
      discrepancy(kind, reference, amount, other ?? past?.evidenceKobo ?? null,
        past?.businessDate ?? originDate, past?.approval);
    } else {
      carry.delete(id);
    }
  }

  function accumulate(posting, originDate) {
    for (const line of posting.entries) {
      const [type, owner, , component] = line.accountId.split(":");
      const key = type === "liability" && owner === "user" ? component : line.accountId;
      const delta = ["asset", "expense"].includes(type)
        ? money.subtract(line.debitMinor, line.creditMinor) : money.subtract(line.creditMinor, line.debitMinor);
      const total = money.add(totals[key] ?? 0, delta);
      if (!Number.isSafeInteger(total)) throw new Error("Closing total exceeds safe integer range.");
      totals[key] = total;
    }
    postings++;
    if (originDate === day) dayPostings++;
    if (originDate < day) lateAdjustments.push({ journalId: posting.journalId, businessDate: originDate });
    const info = posting.metadata;
    if (info.normalization != null) {
      const normalized = money.validateFundingNormalization(info.normalization);
      if (normalized.principal.amountKobo !== info.grossAmountKobo ||
          normalized.providerFees.amountKobo !== info.providerFeeKobo) {
        throw new Error("Posting normalization does not match its recorded amounts.");
      }
      roundingDifferenceNgn = money.addDecimalText(roundingDifferenceNgn, normalized.clearingRoundingDifferenceNgn);
    }
    if (posting.sourceType === "provider_rounding_adjustment") {
      roundingAdjustmentKobo = money.add(roundingAdjustmentKobo, money.integer(info.deltaKobo));
    }
    if (info.providerAmountNormalization != null) {
      const normalized = money.normalizeTransferMoney(info.netAmount, info.providerAmountNormalization);
      if (normalized.amount == null || !["wallet_withdrawal_success", "wallet_withdrawal_provider_reversal"]
        .includes(posting.sourceType)) throw new Error("Invalid payout rounding evidence.");
      const difference = normalized.normalization.roundingDifferenceNgn;
      roundingDifferenceNgn = posting.sourceType === "wallet_withdrawal_success"
        ? money.subtractDecimalText(roundingDifferenceNgn, difference)
        : money.addDecimalText(roundingDifferenceNgn, difference);
    }
    if (["wallet_deposit_credit", "permanent_funding_deposit"].includes(posting.sourceType)) {
      compare("funding", info.providerTransactionId ?? info.providerChargeId, info.grossAmountKobo, originDate);
    }
    if (posting.sourceType === "wallet_withdrawal_success") {
      compare("payout", info.providerReference, money.wholeNairaToKobo(info.netAmount), originDate);
    }
    if (posting.sourceType === "wallet_withdrawal_lock" && !settledWithdrawals.has(posting.sourceId)) {
      const held = posting.entries.find((line) => line.accountId.endsWith(":pending_withdrawal:NGN"));
      const id = movementId("pending_payout", posting.sourceId);
      outstanding.set(id, { id, type: "pending_payout", withdrawalId: posting.sourceId,
        businessDate: originDate, amountKobo: kobo(held?.creditMinor, "payout hold amount") });
    }
    if (["wallet_withdrawal_success", "wallet_withdrawal_reversal"].includes(posting.sourceType)) {
      settledWithdrawals.add(posting.sourceId);
      outstanding.delete(movementId("pending_payout", posting.sourceId));
    }
    if (posting.sourceType === "wallet_withdrawal_provider_reversal") {
      compare("payout_reversal", info.providerReference, money.wholeNairaToKobo(info.netAmount), originDate);
    }
    if (["provider_settlement", "provider_treasury_funding", "provider_provider_fee", "provider_deduction"].includes(posting.sourceType)) {
      compare("provider_movement", info.providerReference, info.amountKobo, originDate);
      if (info.bankReference) compare("bank", info.bankReference, info.amountKobo, originDate);
    }
    if (posting.sourceType === "provider_opening_bank_float") compare("bank", info.bankReference, info.amountKobo, originDate);
    if (posting.sourceType === "provider_deduction" && !resolvedCases.has(posting.sourceId)) {
      const id = movementId("deduction_case", posting.sourceId);
      outstanding.set(id, { id, type: "deduction_case", caseId: posting.sourceId, businessDate: originDate,
        owner: required(info.owner, "deduction.owner"), reference: info.providerReference, amountKobo: info.amountKobo });
    }
    if (posting.sourceType === "provider_deduction_resolution") {
      if (info.resolution === "provider_recovered") {
        const returned = posting.entries.find((line) => line.accountId === CLEARING)?.debitMinor;
        compare("provider_movement", info.evidenceReference, returned, originDate);
      }
      resolvedCases.add(posting.sourceId);
      outstanding.delete(movementId("deduction_case", posting.sourceId));
    }
  }

  // Seed deferrals and cases first. Match all newly posted evidence, then
  // retry outstanding references that did not receive a new canonical posting.
  for (const row of fromPrior) outstanding.set(row.id, row);
  const ready = [];
  for (const row of fromPrior) {
    if (row.type === "future_posting" && row.businessDate <= day) {
      const snapshot = await firestore.collection(SOURCES[row.kind].collection).doc(row.documentId).get();
      const posting = await readPosting(firestore, row.kind, snapshot);
      if (!posting || posting.journalId !== row.journalId) throw new Error("Deferred canonical posting is missing.");
      outstanding.delete(row.id);
      ready.push({ posting, originDate: row.businessDate });
    }
  }
  for (const [kind, source] of Object.entries(SOURCES)) {
    let query = firestore.collection(source.collection).where(source.commitField, "<", cutoff)
      .orderBy(source.commitField).orderBy(FieldPath.documentId());
    const cursor = cursors[kind];
    if (cursor) query = query.startAfter(decodeTime(cursor.at), cursor.id);
    for await (const row of query.stream()) {
      scanned[kind]++;
      cursors[kind] = { at: encodeTime(row.get(source.commitField)), id: row.id };
      const posting = await readPosting(firestore, kind, row);
      if (!posting) continue;
      const originDate = businessDate(posting.occurredAt);
      if (originDate > day) {
        const id = movementId("future_" + kind, row.id);
        outstanding.set(id, { id, type: "future_posting", kind, documentId: row.id,
          journalId: posting.journalId, businessDate: originDate });
      } else {
        accumulate(posting, originDate);
      }
    }
  }
  // Sort deferred deductions before their resolutions, even if commit order and
  // business date differ.
  ready.sort((a, b) => a.originDate.localeCompare(b.originDate) ||
    Number(a.posting.sourceType === "provider_deduction_resolution") -
    Number(b.posting.sourceType === "provider_deduction_resolution"));
  for (const { posting, originDate } of ready) accumulate(posting, originDate);

  for (const row of fromPrior) {
    if (row.type !== "unmatched" || !outstanding.has(row.id) || compared.has(row.id)) continue;
    const newEvidence = evidenceRows.get(row.kind).get(row.reference);
    if (newEvidence == null) continue;
    evidenceRows.get(row.kind).delete(row.reference);
    if (row.ledgerKobo === newEvidence) outstanding.delete(row.id);
    else if (row.ledgerKobo !== null || row.evidenceKobo !== newEvidence) {
      findings.push({ kind: row.kind, reference: row.reference, ledgerKobo: row.ledgerKobo, evidenceKobo: newEvidence });
    }
  }
  for (const [kind, index] of evidenceRows) {
    for (const [reference, evidenceKobo] of index) discrepancy(kind, reference, null, evidenceKobo, day, null);
  }
  for (const id of carry.keys()) findings.push({ kind: "unused_carry_forward", reference: id });
  for (const [account, evidenceKobo] of [[CLEARING, closingBalances.flutterwaveKobo], [BANK, closingBalances.operatingBankKobo]]) {
    const ledgerKobo = totals[account] ?? 0;
    if (ledgerKobo !== evidenceKobo) findings.push({ kind: "closing_balance", reference: account, ledgerKobo, evidenceKobo });
  }

  const pending = [...outstanding.values()].sort((a, b) => a.id.localeCompare(b.id));
  const openCases = pending.filter((item) => item.type === "deduction_case").map((item) => ({
    id: item.caseId, owner: item.owner, reference: item.reference, amountKobo: item.amountKobo,
    ageDays: Math.floor((start - dateWindow(item.businessDate).start) / 86_400_000),
  }));
  const preview = {
    day, currency: "NGN", previousCloseId: prior?.previewId ?? null, asOf: encodeTime(cutoff),
    evidenceDigest: digest(evidence), evidenceRefs, cursors, postings, dayPostings, scanned,
    totalsKobo: totals, lateAdjustments, balancedAgainstEvidence: findings.length === 0,
    findings, openCases, outstandingCount: pending.length, outstandingDigest: digest(pending),
    rounding: {
      periodDifferenceNgn: roundingDifferenceNgn,
      cumulativeDifferenceNgn: money.addDecimalText(prior?.rounding?.cumulativeDifferenceNgn ?? "0", roundingDifferenceNgn),
      periodAdjustmentKobo: roundingAdjustmentKobo,
      cumulativeAdjustmentKobo: money.add(prior?.rounding?.cumulativeAdjustmentKobo ?? 0, roundingAdjustmentKobo),
    },
    roundingRevision,
  };
  const signedAdjustment = money.decimalText({
    coefficient: BigInt(preview.rounding.cumulativeAdjustmentKobo), scale: 2,
  });
  preview.rounding.residualNgn = money.addDecimalText(preview.rounding.cumulativeDifferenceNgn, signedAdjustment);
  return { report: { ...preview, previewId: digest(preview) }, pending };
}

async function generateWalletClose(options) {
  const { report, pending } = await prepareClose(options);
  return { ...report, outstanding: pending };
}

async function recordRoundingAdjustment({ firestore, wallets, input, operator }) {
  const actor = required(operator, "operator");
  const reference = required(input.providerReference, "providerReference");
  const evidenceReference = required(input.evidenceReference, "evidenceReference");
  const day = required(input.businessDate, "businessDate");
  dateWindow(day);
  const deltaKobo = money.integer(input.deltaKobo);
  if (deltaKobo === 0) throw new Error("A rounding adjustment must be nonzero.");
  const id = movementId("rounding_adjustment", evidenceReference);
  const ref = firestore.collection(CLEARED).doc(id);
  const previewClaim = firestore.collection("wallet_close_rounding_claims").doc(
    required(input.previewId, "previewId"));
  const details = { businessDate: day, deltaKobo, providerReference: reference, evidenceReference,
    previewId: required(input.previewId, "previewId") };
  function repeated(snapshot) {
    if (Object.entries(details).some(([key, value]) => snapshot.get(key) !== value)) {
      throw new Error("Rounding evidence has already been used differently.");
    }
    return { id, alreadyRecorded: true };
  }
  const previous = await ref.get();
  if (previous.exists) return repeated(previous);
  let report;
  try {
    report = await generateWalletClose({ firestore, day, evidence: input.closeEvidence, asOf: input.asOf });
  } catch (error) {
    const winner = await ref.get();
    if (winner.exists) return repeated(winner);
    throw error;
  }
  const difference = report.findings.find((item) => item.kind === "closing_balance" && item.reference === CLEARING);
  const residual = money.decimal(report.rounding.residualNgn, { signed: true });
  const absolute = residual.coefficient < 0n ? -residual.coefficient : residual.coefficient;
  const divisor = 10n ** BigInt(residual.scale);
  const maximum = (absolute * 100n + divisor - 1n) / divisor;
  if (report.previewId !== details.previewId || report.findings.length !== 1 || !difference ||
      deltaKobo !== money.subtract(difference.evidenceKobo, difference.ledgerKobo) ||
      BigInt(Math.abs(deltaKobo)) > maximum ||
      (residual.coefficient > 0n ? deltaKobo >= 0 : deltaKobo <= 0)) {
    throw new Error("The reviewed close and rounding evidence do not support this adjustment.");
  }
  return firestore.runTransaction(async (transaction) => {
    const roundingRef = firestore.collection(ROUNDING_STATE).doc("current");
    const [existing, state, closed, claimed, roundingState] = await Promise.all([
      transaction.get(ref), transaction.get(firestore.collection(STATE).doc("current")),
      transaction.get(firestore.collection(CLOSES).doc(day)),
      transaction.get(previewClaim),
      transaction.get(roundingRef),
    ]);
    if (existing.exists) return repeated(existing);
    if (claimed.exists || closed.exists || (state.get("previewId") ?? null) !== report.previousCloseId ||
        (roundingState.get("revision") ?? 0) !== report.roundingRevision) {
      throw new Error("The close checkpoint changed. Review a new preview.");
    }
    const amount = Math.abs(deltaKobo);
    await wallets.postAccountingJournalInTransaction({ transaction, journal: {
      journalId: "rounding_" + id, sourceType: "provider_rounding_adjustment", sourceId: id,
      idempotencyKey: id, currency: "NGN", occurredAt: dateWindow(day).start,
      metadata: { ...details, operator: actor },
    }, entries: [
      { accountId: CLEARING, accountType: "asset", ownerType: "provider", provider: "flutterwave",
        currency: "NGN", debitMinor: deltaKobo > 0 ? amount : 0, creditMinor: deltaKobo < 0 ? amount : 0 },
      platformAccountingLine(deltaKobo < 0 ? "expense:platform:currency_rounding:NGN" :
        "revenue:platform:currency_rounding:NGN", deltaKobo < 0 ? "expense" : "revenue",
        deltaKobo < 0 ? amount : 0, deltaKobo > 0 ? amount : 0),
    ] });
    transaction.create(ref, { ...details, evidenceDigest: report.evidenceDigest,
      operator: actor, createdAt: FieldValue.serverTimestamp() });
    transaction.create(previewClaim, { adjustmentId: id, createdAt: FieldValue.serverTimestamp() });
    transaction.set(roundingRef, { revision: money.add(report.roundingRevision, 1),
      adjustedAt: FieldValue.serverTimestamp(), adjustmentId: id });
    return { id, alreadyRecorded: false };
  });
}

async function stageRows(firestore, collection, rows) {
  for (let i = 0; i < rows.length; i += 350) {
    const batch = firestore.batch();
    for (const { id, ...data } of rows.slice(i, i + 350)) batch.set(collection.doc(id), data);
    await batch.commit();
  }
}

async function settleCloseDiscrepancies(firestore, close, pending) {
  const unresolved = new Set(pending.filter((row) => row.type === "unmatched").map((row) => row.id));
  for await (const item of firestore.collection(CASES).where("businessDate", "==", close.day).stream()) {
    const existing = item.data();
    if (existing.caseType !== "close_discrepancy" || existing.status !== "open" ||
        unresolved.has(movementId("outstanding_" + existing.finding.kind, existing.finding.reference))) continue;
    await firestore.runTransaction(async (tx) => {
      const current = await tx.get(item.ref);
      if (current.get("status") !== "open") return;
      tx.update(item.ref, { status: "resolved", verifiedCloseId: close.previewId,
        resolvedAt: FieldValue.serverTimestamp() });
    });
  }
}

async function commitWalletClose({ firestore, day, evidence, asOf, previewId, operator }) {
  dateWindow(day);
  const actor = required(operator, "operator");
  if (!/^[a-f0-9]{64}$/.test(previewId ?? "")) throw new Error("Supply the reviewed preview ID.");
  decodeTime(asOf);
  const closed = firestore.collection(CLOSES).doc(day);
  async function priorResult(previous) {
    if (previous.previewId !== previewId || previous.evidenceDigest !== digest(evidence)) {
      throw new Error("This Lagos day has already been committed with different evidence.");
    }
    await settleCloseDiscrepancies(firestore, previous, await loadOutstanding(firestore, previous));
    return { day, previewId, alreadyCommitted: true };
  }
  const previous = (await closed.get()).data();
  if (previous) return priorResult(previous);
  let preparation;
  try {
    preparation = await prepareClose({ firestore, day, evidence, asOf });
  } catch (error) {
    const winner = (await closed.get()).data();
    if (winner) return priorResult(winner);
    throw error;
  }
  const { report, pending } = preparation;
  if (report.previewId !== previewId) throw new Error("The preview changed. Generate and review a new preview.");
  if (!report.balancedAgainstEvidence) {
    const cases = report.findings.map((finding) => ({
      id: movementId("close_discrepancy", stableJson([day, finding.kind, finding.reference ?? finding.rail])),
      caseType: "close_discrepancy", businessDate: day, status: "open", owner: actor,
      finding, evidenceDigest: report.evidenceDigest, evidenceRefs: report.evidenceRefs,
      observedAt: FieldValue.serverTimestamp(),
    }));
    for (let i = 0; i < cases.length; i += 350) {
      await firestore.runTransaction(async (tx) => {
        if ((await tx.get(closed)).exists) return;
        for (const { id, ...data } of cases.slice(i, i + 350)) {
          tx.set(firestore.collection(CASES).doc(id), data);
        }
      });
    }
    return { ...report, committed: false };
  }
  await stageRows(firestore, outstandingCollection(firestore, previewId), pending);
  await stageRows(firestore, closed.collection("adjustment_manifests").doc(previewId).collection("entries"),
    report.lateAdjustments.map((item) => ({ ...item, id: movementId("late_adjustment", item.journalId) })));
  const state = firestore.collection(STATE).doc("current");
  const result = await firestore.runTransaction(async (tx) => {
    const [current, existing, roundingState] = await Promise.all([tx.get(state), tx.get(closed),
      tx.get(firestore.collection(ROUNDING_STATE).doc("current"))]);
    if (existing.exists && existing.get("previewId") === previewId) return { day, previewId, alreadyCommitted: true };
    if (existing.exists || (current.get("previewId") ?? null) !== report.previousCloseId ||
        (roundingState.get("revision") ?? 0) !== report.roundingRevision) {
      throw new Error("The prior verified close changed. Generate a new preview.");
    }
    const { asOf, cursors, evidenceDigest, evidenceRefs, postings, dayPostings, scanned,
      outstandingCount, outstandingDigest, totalsKobo, rounding } = report;
    const checkpoint = { day, previewId, asOf, cursors, evidenceDigest, evidenceRefs, postings,
      outstandingCount, outstandingDigest, totalsKobo, rounding };
    tx.create(closed, { ...checkpoint, previousCloseId: report.previousCloseId, dayPostings, scanned,
      lateAdjustmentsCount: report.lateAdjustments.length, lateAdjustmentsDigest: digest(report.lateAdjustments),
      operator: actor, committedAt: FieldValue.serverTimestamp() });
    tx.set(state, checkpoint);
    return { day, previewId, alreadyCommitted: false, balancedAgainstEvidence: true, postings, dayPostings, outstandingCount };
  });
  await settleCloseDiscrepancies(firestore, report, pending);
  return result;
}

module.exports = { commitWalletClose, dateWindow, generateWalletClose, normalizeMovement, recordProviderMovement, recordRoundingAdjustment,
  resolveDeductionCase };
