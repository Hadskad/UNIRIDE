// Deployment contract: keep this file identical to server/walletIntegrityQueue.js.
const { Timestamp } = require("firebase-admin/firestore");

const QUEUE = "wallet_integrity_queue";

function compareObservation(a, b) {
  if (!b?.observedAt) return 1;
  return (a.observedAt.seconds - b.observedAt.seconds) ||
    (a.observedAt.nanoseconds - b.observedAt.nanoseconds) ||
    (Number(a.deleted) - Number(b.deleted));
}

async function enqueueWalletObservation(firestore, uid, observation, { force = false } = {}) {
  const ref = firestore.collection(QUEUE).doc(uid);
  return firestore.runTransaction(async (tx) => {
    const old = (await tx.get(ref)).data();
    const order = compareObservation(observation, old);
    if (order < 0 || (order === 0 && (!force || old?.firstPendingAt != null))) return false;
    const now = Timestamp.now();
    tx.set(ref, {
      observedAt: observation.observedAt,
      deleted: observation.deleted,
      generation: (old?.generation ?? 0) + 1,
      firstPendingAt: old?.firstPendingAt ?? observation.eventAt ?? now,
      dueAt: old?.leaseUntil ?? now,
    }, { merge: true });
    return true;
  });
}

function observationFromChange(change, eventAt) {
  const after = change.after;
  const observedAt = after.exists ? after.updateTime : change.before.updateTime;
  return { observedAt, deleted: !after.exists, eventAt: after.exists ? observedAt : eventAt };
}

module.exports = { QUEUE, compareObservation, enqueueWalletObservation, observationFromChange };
