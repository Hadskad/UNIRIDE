const { createHash, randomUUID } = require("node:crypto");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { INTEGRITY_HOLD, integrityHold } = require("./walletSeal");
const { QUEUE } = require("./walletIntegrityQueue");

const COLLECTION = "wallet_integrity_provider_evidence";

function evidenceId(kind, uid, identity) {
  return createHash("sha256").update(JSON.stringify([kind, uid, ...identity])).digest("hex");
}

// Call only after upstream identity and amounts have been verified. This write
// commits in place of the blocked posting, so a crash cannot drop the outcome
// after acknowledging it to the already verified provider path.
async function retainProviderEvidence({ firestore, transaction, uid, kind, identity, input, error }) {
  if (error?.code !== INTEGRITY_HOLD) throw error;
  const ref = firestore.collection(COLLECTION).doc(evidenceId(kind, uid, identity));
  if (!(await transaction.get(ref)).exists) {
    const queue = firestore.collection(QUEUE).doc(uid);
    const previous = (await transaction.get(queue)).data();
    const now = Timestamp.now();
    const generation = (previous?.generation ?? 0) + 1;
    transaction.set(queue, { generation, recheckGeneration: generation,
      firstPendingAt: previous?.firstPendingAt ?? now, dueAt: previous?.leaseUntil ?? now }, { merge: true });
    transaction.create(ref, { uid, kind, input, reason: error.integrityReason, dueAt: now,
      receivedAt: FieldValue.serverTimestamp(), attempts: 0 });
  }
  return { deferredIntegrity: { uid, reason: error.integrityReason } };
}

function unwrapDeferredEvidence(result) {
  if (result?.deferredIntegrity) {
    throw integrityHold(result.deferredIntegrity.uid, result.deferredIntegrity.reason);
  }
  return result;
}

function createDeferredProviderEvidenceWorker({ firestore, wallets, permanentFunding, fundingConfig, logger, now = Date.now }) {
  const evidence = firestore.collection(COLLECTION);
  async function apply(record) {
    switch (record.kind) {
      case "deposit":
        return wallets.creditVerifiedDeposit(record.input);
      case "withdrawal":
        if (record.input.providerStatus === "reversed") {
          const { withdrawalId, attemptId, providerTransferId } = record.input;
          const successful = evidenceId("withdrawal", record.uid,
            [withdrawalId, attemptId, providerTransferId, "successful"]);
          if ((await evidence.doc(successful).get()).get("dueAt") != null) {
            throw integrityHold(record.uid, "waiting_for_prior_payout_outcome");
          }
        }
        return wallets.finalizeWithdrawal(record.input);
      case "withdrawal_return":
        return wallets.reverseWithdrawalPending(record.input);
      case "permanent_funding": {
        const account = await permanentFunding.getAccountByCustomerId(record.input.providerCustomerId);
        if (account?.uid !== record.uid) {
          throw new Error("Verified charge no longer matches the wallet funding account.");
        }
        const config = fundingConfig.limitsReady ? fundingConfig : {
          ...fundingConfig, processingMode: "hold_all", dailyLimitNaira: 1, monthlyLimitNaira: 1,
        };
        return permanentFunding.creditVerifiedCharge({ account, config, normalization: record.input.normalization ?? null, charge: {
          ...record.input.charge, customer_id: record.input.providerCustomerId,
        } });
      }
      default:
        throw new Error("Unknown verified provider evidence.");
    }
  }

  return async function run() {
    const due = await evidence.where("dueAt", "<=", Timestamp.fromMillis(now()))
      .orderBy("dueAt").limit(40).get();
    let applied = 0;
    for (const doc of due.docs) {
      const lease = randomUUID();
      const record = await firestore.runTransaction(async (tx) => {
        const current = (await tx.get(doc.ref)).data();
        if (!current?.dueAt || current.dueAt.toMillis() > now()) return null;
        tx.update(doc.ref, { lease, dueAt: Timestamp.fromMillis(now() + 60_000) });
        return current;
      });
      if (!record) continue;
      let error;
      try {
        const result = await apply(record);
        if (record.kind === "withdrawal" && result?.withdrawal?.status === "review_required") {
          throw new Error("Verified payout still requires withdrawal review.");
        }
      } catch (failure) {
        error = failure;
      }
      await firestore.runTransaction(async (tx) => {
        if ((await tx.get(doc.ref)).get("lease") !== lease) return;
        if (!error) {
          tx.update(doc.ref, { lease: null, dueAt: null, appliedAt: FieldValue.serverTimestamp() });
          return;
        }
        const attempts = record.attempts + 1;
        tx.update(doc.ref, { lease: null, attempts, lastErrorCode: error.code ?? "OPERATOR_REVIEW",
          dueAt: Timestamp.fromMillis(now() + Math.min(300_000, 5_000 * 2 ** Math.min(attempts, 6))) });
      });
      if (!error) applied++;
      else if (error.code !== INTEGRITY_HOLD) {
        logger?.error?.({ event: "wallet_integrity_provider_evidence_requires_review",
          evidenceId: doc.id, kind: record.kind, code: error.code ?? "OPERATOR_REVIEW" });
      }
    }
    return { due: due.size, applied };
  };
}

module.exports = { DEFERRED_PROVIDER_EVIDENCE_COLLECTION: COLLECTION,
  createDeferredProviderEvidenceWorker, retainProviderEvidence, unwrapDeferredEvidence };
