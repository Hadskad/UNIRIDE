const { fromBigInt, add, wholeNairaToKobo } = require("./money");
const { FieldPath, FieldValue } = require("firebase-admin/firestore");
const { buildAccountingPosting } = require("./walletStore");
const { validProjection, validReference, ZERO_PROJECTION } = require("./walletSeal");

const CHECKPOINTS = "wallet_integrity_checkpoints";
const CASES = "wallet_integrity_cases";
const AUDITS = "wallet_integrity_audit";
const REPLAY_PAGE = 24;
const ZERO = Object.freeze({ ...ZERO_PROJECTION, heldWithdrawalId: null });

class LedgerMismatch extends Error {}

function fail(reason) {
  throw new LedgerMismatch(reason);
}

function equalTime(a, b) {
  return (a == null && b == null) || (a != null && b != null && a.isEqual(b));
}

function sameSnapshot(a, b) {
  return a.id === b.id && a.exists === b.exists && equalTime(a.updateTime, b.updateTime);
}

function sameBalances(a, b) {
  return a != null && b != null && ["walletVersion", "availableKobo", "heldKobo",
    "fractionalKobo", "walletPostingRef"].every((k) => a[k] === b[k]);
}

function assertCanonicalPosting(posting) {
  let normalized;
  try {
    normalized = buildAccountingPosting({ journal: posting, entries: posting.entries, createdAt: posting.createdAt });
  } catch {
    fail("invalid_canonical_posting");
  }
  if (posting.currency !== "NGN" || posting.entryCount !== normalized.entryCount ||
    posting.totalDebitsMinor !== normalized.totalDebitsMinor ||
    posting.totalCreditsMinor !== normalized.totalCreditsMinor) fail("invalid_canonical_totals");
  return normalized;
}

function accountingEntryRefs(firestore, journalId, count) {
  if (!Number.isSafeInteger(count) || count < 2 || count > 50) fail("invalid_canonical_entry_count");
  return Array.from({ length: count }, (_, i) =>
    firestore.collection("accounting_entries").doc(journalId + "_entry_" + String(i + 1).padStart(3, "0")));
}

async function readCanonicalJournal({ firestore, reader, snapshot }) {
  const journal = snapshot.data();
  if (!journal || journal.journalId !== snapshot.id) fail("missing_canonical_journal");
  const rows = await reader.getAll(...accountingEntryRefs(firestore, snapshot.id, journal.entryCount));
  const entries = rows.map((row, i) => {
    const line = row.data();
    if (!line || line.journalId !== snapshot.id || line.entryId !== row.id ||
      line.lineNumber !== i + 1 || line.sourceId !== journal.sourceId ||
      line.sourceType !== journal.sourceType || !equalTime(line.createdAt, journal.createdAt)) {
      fail("canonical_journal_line_mismatch");
    }
    return line;
  });
  return { ...journal, entries };
}

function readCanonicalQr(snapshot) {
  const data = snapshot.data();
  if (!data || data.status !== "successful" || data.posting?.sourceType !== "wallet_qr_payment" ||
    data.posting.sourceId !== data.transactionId || data.posting.journalId !== "qr_" + data.transactionId ||
    !equalTime(data.posting.createdAt, data.completedAt)) fail("invalid_canonical_qr_payment");
  return data.posting;
}

async function resolvePage(firestore, reader, rows) {
  const references = rows.map((row) => {
    const reference = row.get("walletPostingRef");
    if (!validReference(reference)) fail("invalid_wallet_posting_reference");
    const [kind, id, journal] = reference.split("/");
    return { kind, journal, ref: firestore.collection(
      kind === "journal" ? "accounting_journals" : "wallet_payment_attempts").doc(id) };
  });
  const snapshots = await reader.getAll(...references.map((entry) => entry.ref));
  return Promise.all(snapshots.map(async (snapshot, i) => {
    const { kind, journal } = references[i];
    const data = kind === "qr" ? readCanonicalQr(snapshot) :
      await readCanonicalJournal({ firestore, reader, snapshot });
    if (data.journalId !== journal || !equalTime(rows[i].get("createdAt"), data.createdAt)) {
      fail("wallet_row_posting_mismatch");
    }
    return assertCanonicalPosting(data);
  }));
}

// Deliberately independent of the writer's projection arithmetic.
function replayRow(uid, current, row, posting) {
  if (!Number.isSafeInteger(current.walletVersion) || current.walletVersion >= Number.MAX_SAFE_INTEGER ||
    row.userId !== uid || row.currency !== "NGN" || row.walletVersion !== add(current.walletVersion, 1) ||
    row.previousWalletPostingRef !== current.walletPostingRef ||
    row.walletPostingRef === current.walletPostingRef) fail("wallet_ledger_sequence");
  const amounts = { available: 0n, pending_withdrawal: 0n, fractional: 0n };
  for (const line of posting.entries) {
    const [kind, owner, ownerId, component, currency] = line.accountId.split(":");
    if (kind !== "liability" || owner !== "user" || ownerId !== uid) continue;
    if (!Object.hasOwn(amounts, component) || currency !== "NGN" || line.userId !== uid ||
      line.ownerType !== "user" || line.accountType !== "liability") fail("wallet_liability_line_mismatch");
    amounts[component] += BigInt(line.creditMinor) - BigInt(line.debitMinor);
  }
  if (Object.values(amounts).every((amount) => amount === 0n)) fail("wallet_posting_has_no_change");
  let heldWithdrawalId = current.heldWithdrawalId;
  if (amounts.pending_withdrawal > 0n) {
    if (heldWithdrawalId || posting.sourceType !== "wallet_withdrawal_lock") fail("unexpected_withdrawal_hold");
    heldWithdrawalId = posting.sourceId;
  } else if (amounts.pending_withdrawal < 0n) {
    if (heldWithdrawalId !== posting.sourceId || !["wallet_withdrawal_success", "wallet_withdrawal_reversal"]
      .includes(posting.sourceType)) fail("unexpected_withdrawal_release");
    heldWithdrawalId = null;
  }
  let next;
  try {
    next = {
      availableKobo: fromBigInt(BigInt(current.availableKobo) + amounts.available),
      heldKobo: fromBigInt(BigInt(current.heldKobo) + amounts.pending_withdrawal),
      fractionalKobo: fromBigInt(BigInt(current.fractionalKobo) + amounts.fractional),
      walletVersion: row.walletVersion, walletPostingRef: row.walletPostingRef, heldWithdrawalId,
    };
  } catch {
    fail("invalid_replayed_balance");
  }
  if (!validProjection(next) || (next.heldKobo === 0) !== (heldWithdrawalId == null)) fail("invalid_replayed_balance");
  if (row.balanceBefore != null && row.balanceBefore !== current.availableKobo / 100 ||
      row.balanceAfter != null && row.balanceAfter !== next.availableKobo / 100) fail("wallet_row_balance_mismatch");
  return next;
}

function createWalletVerifier({ firestore, seal }) {
  const walletRef = (uid) => firestore.collection("wallets").doc(uid);
  const checkpointRef = (uid) => firestore.collection(CHECKPOINTS).doc(uid);
  const caseRef = (uid) => firestore.collection(CASES).doc(uid);
  const mirrorRef = (uid) => firestore.collection("permanent_funding_remainders").doc(uid);
  const history = (uid) => firestore.collection("wallet_ledger").where("userId", "==", uid);
  const headQuery = (uid) => history(uid).orderBy("walletVersion", "desc").limit(2);

  async function inspect(uid, { fullReplay = false, replayFrom = ZERO } = {}) {
    return firestore.runTransaction(async (tx) => {
      const [wallet, checkpoint, mirror, head, witness] = await Promise.all([
        tx.get(walletRef(uid)), tx.get(checkpointRef(uid)), tx.get(mirrorRef(uid)),
        tx.get(headQuery(uid)), tx.get(firestore.collection("wallet_provisioning").doc(uid)),
      ]);
      const stored = checkpoint.data();
      const live = seal.readWallet(uid, wallet.data());
      const version = head.docs[0]?.get("walletVersion") ?? 0;
      const shape = { wallet, checkpoint, mirror, head: head.docs, version };
      let expected = fullReplay ? replayFrom : seal.verifyCheckpoint(uid, stored) ? stored : ZERO;
      try {
        if (!Number.isSafeInteger(version) || version < 0 ||
          (head.size === 2 && head.docs[1].get("walletVersion") === version)) fail("ambiguous_wallet_ledger_head");
        if (!wallet.exists && !witness.exists && head.empty && !checkpoint.exists) return { ...shape, status: "unknown" };
        if (!wallet.exists) fail("missing_wallet");
        const rawVersion = wallet.get("walletVersion");
        if (version < expected.walletVersion || (Number.isSafeInteger(rawVersion) && version < rawVersion)) {
          fail("wallet_history_behind_projection");
        }
        if (version > expected.walletVersion) {
          const rows = await tx.get(history(uid).where("walletVersion", ">", expected.walletVersion)
            .orderBy("walletVersion").orderBy(FieldPath.documentId()).limit(REPLAY_PAGE));
          if (rows.empty) fail("missing_wallet_ledger_history");
          const postings = await resolvePage(firestore, tx, rows.docs);
          for (let i = 0; i < rows.size; i++) expected = replayRow(uid, expected, rows.docs[i].data(), postings[i]);
        }
        if (expected.walletVersion < version) {
          return { ...shape, status: "progress", expected,
            hold: !live || live.walletVersion !== version || wallet.get("integrityHold") === true };
        }
        if ((head.docs[0]?.get("walletPostingRef") ?? null) !== expected.walletPostingRef) fail("wallet_checkpoint_fork");
        const mirrorMatches = (mirror.exists ? mirror.get("amountKobo") : 0) === expected.fractionalKobo;
        const pointerMatches = (wallet.get("activeWithdrawalId") ?? null) === expected.heldWithdrawalId;
        if (sameBalances(live, expected) && mirrorMatches && pointerMatches && wallet.get("integrityHold") !== true) {
          return { ...shape, status: "healthy", expected, needsReseal: wallet.get("walletSealKeyId") !== seal.activeKeyId };
        }
        return { ...shape, status: "mismatch", expected,
          reason: !live ? "invalid_seal" : !sameBalances(live, expected) ? "balance_or_version_mismatch"
            : !mirrorMatches ? "fractional_mirror_mismatch" : !pointerMatches ? "withdrawal_pointer_mismatch" : "active_hold" };
      } catch (error) {
        if (!(error instanceof LedgerMismatch)) throw error;
        return { ...shape, status: "blocked", reason: error.message };
      }
    }, { readOnly: true });
  }

  function checkpointFields(uid, result, fullyVerified) {
    const { walletVersion, availableKobo, heldKobo, fractionalKobo, walletPostingRef, heldWithdrawalId } = result.expected;
    const state = { walletVersion, availableKobo, heldKobo, fractionalKobo, walletPostingRef, heldWithdrawalId };
    return { ...state, ...seal.sealCheckpoint(uid, state), fullyVerified, verifiedAt: FieldValue.serverTimestamp() };
  }

  async function checkPendingWithdrawal(tx, uid, state, wallet) {
    const pointer = wallet.get("activeWithdrawalId") ?? null;
    if (pointer !== null && pointer !== state.heldWithdrawalId) {
      // A mismatched pointer might represent money already in flight. Leave it for an operator.
      return false;
    }
    if (state.heldWithdrawalId == null) return true;
    const withdrawal = (await tx.get(firestore.collection("withdrawals").doc(state.heldWithdrawalId))).data();
    let heldKobo;
    try {
      heldKobo = wholeNairaToKobo(withdrawal?.amount);
    } catch {
      return false;
    }
    if (!withdrawal || withdrawal.driverId !== uid || heldKobo !== state.heldKobo ||
        !["processing", "review_required", "needs_retry"].includes(withdrawal.status) ||
        typeof withdrawal.activeAttemptId !== "string") return false;
    const attempt = (await tx.get(firestore.collection("withdrawal_attempts").doc(withdrawal.activeAttemptId))).data();
    return !!attempt && attempt.driverId === uid && attempt.withdrawalId === state.heldWithdrawalId &&
      (["pending", "failed_before_provider"].includes(attempt.dispatchStatus) ||
        typeof attempt.providerTransferId === "string");
  }

  async function commitInspection(uid, result) {
    if (result.status === "unknown") return "unknown";
    // Healthy replay never locks the payment documents. A checkpoint can lag the
    // wallet safely. CAS only prevents a second verifier from rolling it back.
    if ((result.status === "healthy" && !result.needsReseal) ||
        (result.status === "progress" && !result.hold)) {
      return firestore.runTransaction(async (tx) => {
        const checkpoint = await tx.get(checkpointRef(uid));
        if (!sameSnapshot(checkpoint, result.checkpoint)) return "retry";
        const current = checkpoint.data();
        const complete = result.status === "healthy";
        if (!sameBalances(current, result.expected) || !seal.verifyCheckpoint(uid, current) ||
            current.walletSealKeyId !== seal.activeKeyId || current.fullyVerified !== complete) {
          tx.set(checkpoint.ref, checkpointFields(uid, result, complete));
        }
        return complete ? "verified" : "progress";
      });
    }

    return firestore.runTransaction(async (tx) => {
      const [wallet, mirror, checkpoint, head, incident] = await Promise.all([
        tx.get(walletRef(uid)), tx.get(mirrorRef(uid)), tx.get(checkpointRef(uid)),
        tx.get(headQuery(uid)), tx.get(caseRef(uid)),
      ]);
      if (!sameSnapshot(wallet, result.wallet) || !sameSnapshot(mirror, result.mirror) ||
          !sameSnapshot(checkpoint, result.checkpoint) || head.size !== result.head.length ||
          head.docs.some((doc, i) => !sameSnapshot(doc, result.head[i]))) return "retry";
      const now = FieldValue.serverTimestamp();
      const open = incident.data()?.status === "open";
      if (result.status === "healthy") {
        tx.update(wallet.ref, seal.walletFields(uid, result.expected));
        tx.set(checkpoint.ref, checkpointFields(uid, result, true));
        return "resealed";
      }
      const canRepair = result.status === "mismatch" && await checkPendingWithdrawal(tx, uid, result.expected, wallet);
      const reason = result.reason ?? "wallet_replay_incomplete";
      const audit = firestore.collection(AUDITS).doc();
      const amount = (key) => Number.isSafeInteger(wallet.get(key)) ? wallet.get(key) : null;
      const posting = wallet.get("walletPostingRef");
      const before = {
        version: amount("walletVersion"), available: amount("availableBalance"),
        held: amount("pendingWithdrawalBalance"), fractional: amount("fractionalRemainderKobo"),
        posting: validReference(posting) ? posting : null,
      };
      if (canRepair) {
        const state = result.expected;
        tx.update(wallet.ref, { ...seal.walletFields(uid, state), integrityHold: FieldValue.delete(),
          activeWithdrawalId: state.heldWithdrawalId, updatedAt: now });
        if ((mirror.exists ? mirror.get("amountKobo") : 0) !== state.fractionalKobo) {
          tx.set(mirror.ref, { uid, currency: "NGN", amountKobo: state.fractionalKobo, updatedAt: now }, { merge: true });
        }
        tx.set(checkpoint.ref, checkpointFields(uid, result, true));
        tx.set(incident.ref, { uid, status: "resolved", reason, closedAt: now,
          openedAt: open ? incident.get("openedAt") : now, auditId: audit.id });
        tx.create(audit, { uid, action: "repaired", reason, before, after: state, createdAt: now });
        return "repaired";
      }
      if (wallet.exists && wallet.get("integrityHold") !== true) tx.update(wallet.ref, { integrityHold: true });
      if (!open || incident.get("reason") !== reason) {
        tx.set(incident.ref, { uid, status: "open", reason, openedAt: open ? incident.get("openedAt") : now,
          observedVersion: result.version });
        tx.create(audit, { uid, action: "held", reason, before, createdAt: now });
      }
      if (result.status === "progress") tx.set(checkpoint.ref, checkpointFields(uid, result, false));
      return result.status === "progress" ? "progress" : "held";
    });
  }

  return { inspect, commitInspection, async verify(uid) { return commitInspection(uid, await inspect(uid)); } };
}

module.exports = { CASES, CHECKPOINTS, assertCanonicalPosting, createWalletVerifier, readCanonicalJournal,
  readCanonicalQr, sameSnapshot };
