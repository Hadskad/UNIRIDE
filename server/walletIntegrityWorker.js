const { randomUUID } = require("node:crypto");
const { FieldPath, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { QUEUE, compareObservation, enqueueWalletObservation } = require("./walletIntegrityQueue");
const { sameSnapshot } = require("./walletIntegrityVerifier");

const LEASE_MS = 60_000;
const TARGET_MS = 60_000;
const PAGE_MS = 300_000;

async function concurrent(items, concurrency, handle) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    for (let next = i++; next < items.length; next = i++) await handle(items[next], next);
  }));
}

function createWalletIntegrityWorker({ firestore, verifier, seal, logger, now = Date.now,
  batchSize = 120, concurrency = 20, sweepSize = 100, sweepIntervalMs = 10_000 }) {
  const queue = firestore.collection(QUEUE);
  const runtime = firestore.collection("wallet_integrity_runtime").doc("verification");

  async function claim(ref) {
    const lease = randomUUID();
    return firestore.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      const nowMs = now();
      if (data?.firstPendingAt == null || data.dueAt.toMillis() > nowMs) return null;
      const leaseUntil = Timestamp.fromMillis(nowMs + LEASE_MS);
      tx.update(ref, { lease, leaseUntil, dueAt: leaseUntil });
      return { lease, generation: data.generation, firstPendingAt: data.firstPendingAt };
    });
  }

  async function finish(ref, lease, result, inspected, delayMs) {
    await firestore.runTransaction(async (tx) => {
      const entry = (await tx.get(ref)).data();
      if (entry?.lease !== lease.lease) return;
      const wallet = inspected?.wallet;
      const covered = wallet?.exists && (entry.recheckGeneration ?? 0) <= lease.generation &&
        compareObservation({ observedAt: wallet.updateTime, deleted: false }, entry) >= 0;
      const completed = !["retry", "progress", "error"].includes(result) &&
        (entry.generation === lease.generation || covered);
      tx.update(ref, {
        lease: null, leaseUntil: null,
        firstPendingAt: completed ? null : entry.firstPendingAt,
        dueAt: completed ? null : Timestamp.fromMillis(now() + delayMs),
        ...(completed ? { outcome: result, finishedAt: FieldValue.serverTimestamp() } : {}),
      });
    });
  }

  async function work(entry, summary) {
    const lease = await claim(entry.ref);
    if (!lease) return;
    const observedLagMs = Math.max(0, now() - lease.firstPendingAt.toMillis());
    summary.maxObservedLagMs = Math.max(observedLagMs, summary.maxObservedLagMs);
    let inspected;
    let result = "error";
    try {
      inspected = await verifier.inspect(entry.id);
      result = await verifier.commitInspection(entry.id, inspected);
      if (result === "held" || result === "repaired") {
        const log = result === "held" ? logger?.warn : logger?.info;
        log?.call(logger, { event: "wallet_integrity_case", outcome: result, walletId: entry.id,
          reason: inspected.reason ?? null, observedLagMs });
      }
    } catch (error) {
      logger?.error?.({ event: "wallet_integrity_verification_failed", walletId: entry.id, code: error.code ?? null });
    }
    await finish(entry.ref, lease, result, inspected, result === "error" ? 15_000 : 0);
    summary[result] = (summary[result] ?? 0) + 1;
  }

  async function sweep() {
    const snapshot = await runtime.get();
    const cursor = snapshot.data();
    if (cursor?.sweptAt && now() - cursor.sweptAt.toMillis() < sweepIntervalMs) return;
    const source = cursor?.source === "wallet_provisioning" ? cursor.source : "wallets";
    let query = firestore.collection(source).orderBy(FieldPath.documentId()).limit(sweepSize);
    if (cursor?.lastId) query = query.startAfter(cursor.lastId);
    const candidates = await query.get();
    if (!candidates.empty) {
      const wallets = source === "wallets" ? candidates.docs :
        await firestore.getAll(...candidates.docs.map((doc) => firestore.doc("wallets/" + doc.id)));
      const entries = await firestore.getAll(...wallets.map((doc) => queue.doc(doc.id)));
      await concurrent(wallets, concurrency, async (wallet, index) => {
        const previous = entries[index].data();
        if (source === "wallet_provisioning" && (wallet.exists || previous?.deleted)) return;
        const observation = {
          observedAt: wallet.exists ? wallet.updateTime : wallet.readTime,
          deleted: !wallet.exists,
          eventAt: wallet.exists ? wallet.updateTime : wallet.readTime,
        };
        const needsRotation = wallet.get("walletSealKeyId") !== seal.activeKeyId && previous?.outcome !== "held";
        const overdueReview = previous?.finishedAt && now() - previous.finishedAt.toMillis() >= 21_600_000;
        const force = wallet.exists && (needsRotation || overdueReview);
        const order = compareObservation(observation, previous);
        if (order > 0 || (order === 0 && force)) {
          // Discovery of a previously missed mutation retains its original lag.
          await enqueueWalletObservation(firestore, wallet.id, observation, { force });
        }
      });
    }
    await firestore.runTransaction(async (tx) => {
      if (!sameSnapshot(await tx.get(runtime), snapshot)) return;
      const nextSource = source === "wallets" ? "wallet_provisioning" : "wallets";
      tx.set(runtime, { sweptAt: FieldValue.serverTimestamp(),
        source: candidates.size < sweepSize ? nextSource : source,
        lastId: candidates.size < sweepSize ? null : candidates.docs.at(-1).id,
        ...(candidates.size < sweepSize && source === "wallet_provisioning"
          ? { completedSweepAt: FieldValue.serverTimestamp() } : {}) }, { merge: true });
    });
  }

  let lastWarningAt = -Infinity;
  let lastPageAt = -Infinity;
  let lastHeartbeatAt = -Infinity;
  return async function run() {
    const due = await queue.where("dueAt", "<=", Timestamp.fromMillis(now())).orderBy("dueAt").limit(batchSize).get();
    const summary = { due: due.size, maxObservedLagMs: 0 };
    await concurrent(due.docs, concurrency, (entry) => work(entry, summary));
    await sweep();
    const oldest = await queue.where("firstPendingAt", ">=", Timestamp.fromMillis(0))
      .orderBy("firstPendingAt").limit(1).get();
    const oldestAt = oldest.docs[0]?.get("firstPendingAt");
    const lagMs = oldestAt ? Math.max(0, now() - oldestAt.toMillis()) : 0;
    const observedMs = Math.max(lagMs, summary.maxObservedLagMs);
    if (observedMs >= PAGE_MS && now() - lastPageAt >= 30_000) {
      logger?.error?.({ event: "wallet_integrity_verifier_page", lagMs: observedMs });
      lastPageAt = now();
    } else if (observedMs >= TARGET_MS && observedMs < PAGE_MS && now() - lastWarningAt >= 30_000) {
      logger?.warn?.({ event: "wallet_integrity_verifier_lag", lagMs: observedMs });
      lastWarningAt = now();
    }
    if (now() - lastHeartbeatAt >= 30_000) {
      logger?.info?.({ event: "wallet_integrity_verifier_heartbeat", lagMs, inspected: due.size,
        held: summary.held ?? 0, repaired: summary.repaired ?? 0 });
      lastHeartbeatAt = now();
    }
    return { ...summary, lagMs };
  };
}

module.exports = { concurrent, createWalletIntegrityWorker };
