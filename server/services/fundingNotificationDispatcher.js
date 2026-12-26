const { FieldValue } = require("firebase-admin/firestore");

const {
  FUNDING_NOTIFICATION_OUTBOX_COLLECTION,
} = require("../fundingStore");
const { toErrorLogFields } = require("../errorUtils");

const PERMANENT_TOKEN_ERRORS = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

function notificationFor(event) {
  if (event.status === "CREDITED") {
    return {
      title: "Top-up completed",
      body: "Your reviewed top-up has been added to your wallet.",
    };
  }
  return {
    title: "Top-up review completed",
    body: "No payment was found for this top-up. Open DigiCamp for details.",
  };
}

function backoffMs(attempts) {
  return Math.min(6 * 60 * 60_000, 30_000 * 2 ** Math.min(attempts, 10));
}

function createFundingNotificationDispatcher({
  firestore,
  messaging,
  fcmTokens,
  workerId,
  batchSize = 25,
  leaseMs = 60_000,
  maxAttempts = 10,
  enabled = true,
} = {}) {
  if (!firestore) throw new Error("firestore is required.");
  if (!messaging) throw new Error("messaging is required.");
  if (!fcmTokens) throw new Error("fcmTokens is required.");
  if (!workerId) throw new Error("workerId is required.");
  const outbox = firestore.collection(FUNDING_NOTIFICATION_OUTBOX_COLLECTION);

  async function claimDue(nowMs) {
    const snapshot = await outbox
      .where("state", "==", "pending")
      .where("nextAttemptAt", "<=", new Date(nowMs))
      .orderBy("nextAttemptAt", "asc")
      .limit(batchSize)
      .get();
    const claimed = [];
    for (const document of snapshot.docs) {
      const value = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(document.ref);
        const data = fresh.data() ?? {};
        const leaseExpiry = data.leaseExpiresAt?.toDate?.()?.getTime?.() ?? 0;
        if (!fresh.exists || data.state !== "pending") return null;
        if (leaseExpiry > nowMs && data.leaseOwner !== workerId) return null;
        transaction.update(document.ref, {
          leaseOwner: workerId,
          leaseExpiresAt: new Date(nowMs + leaseMs),
          attempts: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { eventId: fresh.id, ...data, attempts: Number(data.attempts ?? 0) + 1 };
      });
      if (value) claimed.push(value);
    }
    return claimed;
  }

  async function markSent(event, nowMs, extra = {}) {
    await outbox.doc(event.eventId).set(
      {
        state: "sent",
        sentAt: new Date(nowMs),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: FieldValue.serverTimestamp(),
        ...extra,
      },
      { merge: true }
    );
  }

  async function retry(event, error, nowMs) {
    const exhausted = event.attempts >= maxAttempts;
    await outbox.doc(event.eventId).set(
      {
        state: exhausted ? "dead" : "pending",
        nextAttemptAt: exhausted
          ? null
          : new Date(nowMs + backoffMs(event.attempts)),
        deadAt: exhausted ? new Date(nowMs) : null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: String(error?.message ?? error).slice(0, 300),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return exhausted;
  }

  async function dispatch(event, nowMs) {
    const tokenRecords = await fcmTokens.listTokensForUid(event.userId);
    if (tokenRecords.length === 0) {
      await markSent(event, nowMs, { noRegisteredDevices: true });
      return { sent: 0, failed: 0, pruned: 0 };
    }
    const copy = notificationFor(event);
    const response = await messaging.sendEachForMulticast({
      tokens: tokenRecords.map((entry) => entry.token),
      notification: copy,
      data: {
        type: "funding_review_resolution",
        intentId: String(event.intentId),
        depositId: String(event.depositId),
        status: String(event.status),
        schemaVersion: "1",
      },
      android: {
        priority: "high",
        notification: {
          channelId: "wallet_updates_v1",
          visibility: "private",
          tag: `funding_${event.intentId}`,
        },
      },
      apns: { payload: { aps: { sound: "default" } } },
    });
    const invalidHashes = [];
    response.responses.forEach((result, index) => {
      if (!result.success && PERMANENT_TOKEN_ERRORS.has(result.error?.code)) {
        invalidHashes.push(tokenRecords[index].tokenHash);
      }
    });
    if (invalidHashes.length > 0) {
      await fcmTokens.deleteTokenHashesForUid({
        uid: event.userId,
        tokenHashes: invalidHashes,
      });
    }
    if (response.successCount === 0 && response.failureCount > invalidHashes.length) {
      const transient = response.responses.find(
        (item) => !item.success && !PERMANENT_TOKEN_ERRORS.has(item.error?.code)
      )?.error;
      throw transient ?? new Error("Notification delivery failed.");
    }
    await markSent(event, nowMs, {
      successCount: response.successCount,
      failureCount: response.failureCount,
      prunedTokenCount: invalidHashes.length,
    });
    return {
      sent: response.successCount,
      failed: response.failureCount,
      pruned: invalidHashes.length,
    };
  }

  return async function runFundingNotificationDispatch({ logger, now = Date.now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const summary = { claimed: 0, sent: 0, failed: 0, pruned: 0, retried: 0, dead: 0 };
    if (!enabled) return { ...summary, disabled: true };
    const events = await claimDue(currentNow);
    summary.claimed = events.length;
    for (const event of events) {
      try {
        const result = await dispatch(event, currentNow);
        summary.sent += result.sent;
        summary.failed += result.failed;
        summary.pruned += result.pruned;
      } catch (error) {
        const dead = await retry(event, error, currentNow);
        if (dead) summary.dead += 1;
        else summary.retried += 1;
        logger?.error?.({
          event: "funding_notification_dispatch_failed",
          eventId: event.eventId,
          intentId: event.intentId,
          ...toErrorLogFields(error),
        });
      }
    }
    logger?.info?.({ event: "funding_notification_dispatch_completed", ...summary });
    return summary;
  };
}

module.exports = {
  PERMANENT_TOKEN_ERRORS,
  backoffMs,
  createFundingNotificationDispatcher,
  notificationFor,
};
