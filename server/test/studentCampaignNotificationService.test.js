const assert = require("node:assert/strict");
const test = require("node:test");

const {
  STUDENT_CAMPAIGN_ANDROID_CHANNEL_ID,
  createStudentCampaignNotificationService,
  dueCampaignsAt,
  tokenHash,
} = require("../services/studentCampaignNotificationService");

function createStores(tokens) {
  const runs = new Map();
  const deliveries = new Map();
  let nextRunId = 1;

  return {
    fcmTokens: {
      async listCampaignRecipients({ audience, updatedAfter, updatedBefore, limit, offset }) {
        return tokens
          .filter(
            (token) =>
              token.audience === audience &&
              token.updatedAt >= updatedAfter &&
              token.updatedAt <= updatedBefore
          )
          .slice(offset, offset + limit);
      },
      async deleteToken() {},
    },
    campaignNotifications: {
      async upsertRun({ campaignKey, slot, localDate, dueAt, expiresAt, now }) {
        const key = `${campaignKey}:${slot}:${localDate}`;
        const existing = runs.get(key);
        if (existing) return existing;
        const run = {
          id: `run-${nextRunId++}`,
          campaignKey,
          slot,
          localDate,
          status: "pending",
          dueAt,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        };
        runs.set(key, run);
        return run;
      },
      async claimRun({ runId, workerId, now }) {
        const run = [...runs.values()].find((item) => item.id === runId);
        if (!run || run.status === "completed") return { ok: false, reason: "not_claimed" };
        run.status = "processing";
        run.lockedBy = workerId;
        run.lockedAt = now;
        return { ok: true, run };
      },
      async completeRun({ runId, workerId, now, scannedCount, sentCount, failedCount }) {
        const run = [...runs.values()].find((item) => item.id === runId);
        assert.equal(run.lockedBy, workerId);
        Object.assign(run, {
          status: "completed",
          completedAt: now,
          scannedCount,
          sentCount,
          failedCount,
        });
        return { ok: true };
      },
      async failRun() {
        throw new Error("failRun should not be called");
      },
      async listSentTokenHashes({ runId, tokenHashes }) {
        const runDeliveries = deliveries.get(runId) ?? [];
        const sent = new Set(
          runDeliveries.filter((row) => row.status === "sent").map((row) => row.tokenHash)
        );
        return tokenHashes.filter((hash) => sent.has(hash));
      },
      async upsertDeliveries(rows) {
        for (const row of rows) {
          const existing = deliveries.get(row.runId) ?? [];
          const next = existing.filter((item) => item.tokenHash !== row.tokenHash);
          next.push(row);
          deliveries.set(row.runId, next);
        }
        return { ok: true, count: rows.length };
      },
    },
    _runs: runs,
    _deliveries: deliveries,
  };
}

test("campaign due windows use Lagos local time", () => {
  const morning = Date.parse("2026-08-03T04:00:00.000Z");
  const afternoon = Date.parse("2026-08-03T11:00:00.000Z");

  assert.equal(dueCampaignsAt(morning).map((item) => item.slot).includes("morning_0500"), true);
  assert.equal(dueCampaignsAt(afternoon).map((item) => item.slot).includes("afternoon_1200"), true);
});

test("student campaign sends only recent student tokens through campaign channel once", async () => {
  const now = Date.parse("2026-08-03T04:05:00.000Z");
  const stores = createStores([
    { uid: "student-1", token: "student-token", audience: "student", updatedAt: now - 60_000 },
    { uid: "rider-1", token: "rider-token", audience: "rider", updatedAt: now - 60_000 },
    { uid: "student-old", token: "old-token", audience: "student", updatedAt: now - 40 * 24 * 60 * 60 * 1000 },
  ]);
  const sends = [];
  const fcmService = {
    buildAndroidNotificationConfig(args) {
      assert.equal(args.channelId, STUDENT_CAMPAIGN_ANDROID_CHANNEL_ID);
      return { channelId: args.channelId };
    },
    buildApnsNotificationConfig(args) {
      assert.equal(args.highUrgency, false);
      return { headers: {}, payload: {} };
    },
    async sendToTokens(args) {
      sends.push(args);
      return { ok: true, sent: args.tokens.length, failureCount: 0, failures: [] };
    },
  };

  const service = createStudentCampaignNotificationService({
    stores,
    fcmService,
    now: () => now,
    recipientPageSize: 500,
    sendConcurrency: 5,
  });

  const first = await service.runDueCampaigns({ workerId: "worker-1" });
  const second = await service.runDueCampaigns({ workerId: "worker-1" });

  assert.equal(first.sentCount, 1);
  assert.equal(second.sentCount, 0);
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].tokens, ["student-token"]);
  assert.equal(sends[0].data.type, "student_daily_campaign");

  const run = [...stores._runs.values()][0];
  assert.equal(run.status, "completed");
  assert.equal(stores._deliveries.get(run.id)[0].tokenHash, tokenHash("student-token"));
});

test("aggregate FCM send failure is recorded as failed, not sent", async () => {
  const now = Date.parse("2026-08-03T04:05:00.000Z");
  const stores = createStores([
    { uid: "student-1", token: "student-token", audience: "student", updatedAt: now - 60_000 },
  ]);
  const fcmService = {
    buildAndroidNotificationConfig(args) {
      return { channelId: args.channelId };
    },
    buildApnsNotificationConfig() {
      return { headers: {}, payload: {} };
    },
    async sendToTokens() {
      return { ok: false, sent: 0, failureCount: 1, failures: [] };
    },
  };

  const service = createStudentCampaignNotificationService({
    stores,
    fcmService,
    now: () => now,
  });

  const result = await service.runDueCampaigns({ workerId: "worker-1" });
  const run = [...stores._runs.values()][0];
  const delivery = stores._deliveries.get(run.id)[0];

  assert.equal(result.sentCount, 0);
  assert.equal(result.failedCount, 1);
  assert.equal(delivery.status, "failed");
  assert.equal(delivery.sentAt, null);
});