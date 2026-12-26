const test = require("node:test");
const assert = require("node:assert/strict");

const {
  backoffMs,
  createFundingNotificationDispatcher,
  notificationFor,
} = require("../services/fundingNotificationDispatcher");

function fakeFirestore(event) {
  const documents = new Map([[`funding_notification_outbox/${event.eventId}`, event]]);

  function snapshot(path) {
    const data = documents.get(path);
    return {
      id: path.split("/").at(-1),
      ref: reference(path),
      exists: data != null,
      data: () => data,
    };
  }

  function reference(path) {
    return {
      path,
      id: path.split("/").at(-1),
      async set(value, options) {
        documents.set(
          path,
          options?.merge ? { ...(documents.get(path) ?? {}), ...value } : value
        );
      },
    };
  }

  const query = {
    where() { return this; },
    orderBy() { return this; },
    limit() { return this; },
    async get() {
      const docs = [...documents.keys()]
        .filter((path) => path.startsWith("funding_notification_outbox/"))
        .map(snapshot)
        .filter((item) => item.data().state === "pending");
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  };

  return {
    documents,
    collection() {
      return {
        ...query,
        doc(id) { return reference(`funding_notification_outbox/${id}`); },
      };
    },
    async runTransaction(callback) {
      return callback({
        async get(ref) { return snapshot(ref.path); },
        update(ref, value) {
          const current = documents.get(ref.path);
          documents.set(ref.path, {
            ...current,
            ...value,
            attempts: Number(current.attempts ?? 0) + 1,
          });
        },
      });
    },
  };
}

function event(overrides = {}) {
  return {
    eventId: "funding_fund_123_credited",
    type: "funding_review_resolution",
    schemaVersion: 1,
    userId: "student_1",
    intentId: "fund_123",
    depositId: "deposit_123",
    status: "CREDITED",
    state: "pending",
    attempts: 0,
    nextAttemptAt: new Date(0),
    ...overrides,
  };
}

test("review-resolution notification copy is safe and status-specific", () => {
  assert.deepEqual(notificationFor(event()), {
    title: "Top-up completed",
    body: "Your reviewed top-up has been added to your wallet.",
  });
  assert.match(notificationFor(event({ status: "FAILED" })).body, /No payment was found/);
  assert.equal(backoffMs(100), 6 * 60 * 60_000);
});

test("dispatcher sends a private wallet notification and marks outbox sent", async () => {
  const source = event();
  const firestore = fakeFirestore(source);
  const messages = [];
  const dispatcher = createFundingNotificationDispatcher({
    firestore,
    messaging: {
      async sendEachForMulticast(message) {
        messages.push(message);
        return {
          successCount: 1,
          failureCount: 0,
          responses: [{ success: true }],
        };
      },
    },
    fcmTokens: {
      async listTokensForUid(uid) {
        assert.equal(uid, "student_1");
        return [{ token: "device-token", tokenHash: "hash_1" }];
      },
      async deleteTokenHashesForUid() {
        assert.fail("valid tokens must not be pruned");
      },
    },
    workerId: "worker_1",
  });

  const summary = await dispatcher({ now: () => 10_000 });

  assert.equal(summary.claimed, 1);
  assert.equal(summary.sent, 1);
  assert.equal(messages[0].android.notification.visibility, "private");
  assert.equal(messages[0].android.notification.channelId, "wallet_updates_v1");
  assert.deepEqual(messages[0].data, {
    type: "funding_review_resolution",
    intentId: "fund_123",
    depositId: "deposit_123",
    status: "CREDITED",
    schemaVersion: "1",
  });
  assert.equal(
    firestore.documents.get(`funding_notification_outbox/${source.eventId}`).state,
    "sent"
  );
});
