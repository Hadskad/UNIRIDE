const crypto = require("crypto");

const STUDENT_CAMPAIGN_ANDROID_CHANNEL_ID = "student_campaigns_v1";
const STUDENT_CAMPAIGN_TYPE = "student_daily_campaign";
const DEFAULT_TIME_ZONE = "Africa/Lagos";
const DEFAULT_RECIPIENT_PAGE_SIZE = 500;
const DEFAULT_SEND_CONCURRENCY = 5;
const DEFAULT_TOKEN_MAX_AGE_DAYS = 30;
const DEFAULT_SLOT_WINDOW_MINUTES = 180;
const DEFAULT_PROCESSING_LEASE_MS = 10 * 60 * 1000;

const STUDENT_DAILY_CAMPAIGNS = [
  {
    campaignKey: "student_daily_morning_schedule_v1",
    slot: "morning_0500",
    hour: 5,
    minute: 0,
    title: "Lectures this morning?",
    body: "Lectures this morning? Click to shedule your ride now! Avoid stress.",
  },
  {
    campaignKey: "student_daily_afternoon_schedule_v1",
    slot: "afternoon_1200",
    hour: 12,
    minute: 0,
    title: "Afternoon lectures?",
    body: "Afternoon lectures? Schedule now to get dropped directly at your lecture venue.",
  },
];

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

function chunk(items, size) {
  const safeSize = positiveInteger(size, 100);
  const chunks = [];
  for (let index = 0; index < items.length; index += safeSize) {
    chunks.push(items.slice(index, index + safeSize));
  }
  return chunks;
}

async function processWithConcurrency(items, limit, worker) {
  const queue = Array.isArray(items) ? items.slice() : [];
  if (queue.length === 0) return;
  const workerCount = Math.max(1, Math.min(positiveInteger(limit, 1), queue.length));

  async function run() {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) return;
      await worker(item);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, run));
}

function lagosParts(nowMs, timeZone = DEFAULT_TIME_ZONE) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(nowMs)).map((part) => [part.type, part.value])
  );
  return {
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

function dueCampaignsAt(nowMs, { timeZone = DEFAULT_TIME_ZONE, slotWindowMinutes = DEFAULT_SLOT_WINDOW_MINUTES } = {}) {
  const parts = lagosParts(nowMs, timeZone);
  const currentMinute = parts.hour * 60 + parts.minute;
  const windowMinutes = positiveInteger(slotWindowMinutes, DEFAULT_SLOT_WINDOW_MINUTES);
  return STUDENT_DAILY_CAMPAIGNS.filter((campaign) => {
    const dueMinute = campaign.hour * 60 + campaign.minute;
    return currentMinute >= dueMinute && currentMinute < dueMinute + windowMinutes;
  }).map((campaign) => ({
    ...campaign,
    localDate: parts.localDate,
  }));
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function buildCampaignNotification({ campaign, nowMs, ttlMs }) {
  const collapseId = `${campaign.campaignKey}:${campaign.localDate}`;
  return {
    notification: {
      title: campaign.title,
      body: campaign.body,
    },
    data: {
      type: STUDENT_CAMPAIGN_TYPE,
      campaignKey: campaign.campaignKey,
      slot: campaign.slot,
      localDate: campaign.localDate,
      createdAt: String(nowMs),
    },
    android: {
      channelId: STUDENT_CAMPAIGN_ANDROID_CHANNEL_ID,
      collapseKey: collapseId,
      notificationPriority: "high",
      tag: collapseId,
      ticker: campaign.title,
      useDefaultVibration: true,
      ttlMs,
    },
    apns: {
      expiresAt: ttlMs > 0 ? nowMs + ttlMs : null,
      collapseId,
      highUrgency: false,
    },
  };
}

function deliveryRowsForResult({ runId, recipients, result, nowMs }) {
  const failures = Array.isArray(result?.failures) ? result.failures : [];
  const aggregateFailure = result?.ok === false && failures.length === 0;
  const failuresByToken = new Map(failures.map((failure) => [failure.token, failure]));
  return recipients.map((recipient) => {
    const failure = failuresByToken.get(recipient.token);
    const failed = aggregateFailure || Boolean(failure);
    return {
      runId,
      uid: recipient.uid,
      tokenHash: tokenHash(recipient.token),
      status: failed
        ? failure?.permanentTokenError
          ? "permanent_failed"
          : "failed"
        : "sent",
      errorCode: failure?.code ?? (aggregateFailure ? "fcm_send_failed" : null),
      errorMessage: failure?.message ?? (aggregateFailure ? "Aggregate FCM send failed." : null),
      sentAt: failed ? null : nowMs,
      updatedAt: nowMs,
    };
  });
}

function createStudentCampaignNotificationService({
  stores,
  fcmService,
  logger,
  now = () => Date.now(),
  timeZone = DEFAULT_TIME_ZONE,
  recipientPageSize = DEFAULT_RECIPIENT_PAGE_SIZE,
  sendConcurrency = DEFAULT_SEND_CONCURRENCY,
  tokenMaxAgeDays = DEFAULT_TOKEN_MAX_AGE_DAYS,
  slotWindowMinutes = DEFAULT_SLOT_WINDOW_MINUTES,
  processingLeaseMs = DEFAULT_PROCESSING_LEASE_MS,
  ttlMs = DEFAULT_SLOT_WINDOW_MINUTES * 60 * 1000,
} = {}) {
  const fcmTokens = stores?.fcmTokens;
  const campaigns = stores?.campaignNotifications;
  const safePageSize = Math.min(500, positiveInteger(recipientPageSize, DEFAULT_RECIPIENT_PAGE_SIZE));
  const safeSendConcurrency = positiveInteger(sendConcurrency, DEFAULT_SEND_CONCURRENCY);
  const safeTokenAgeDays = positiveInteger(tokenMaxAgeDays, DEFAULT_TOKEN_MAX_AGE_DAYS);

  async function runCampaign(campaign, workerId) {
    const currentNow = now();
    const expiresAt = currentNow + positiveInteger(ttlMs, DEFAULT_SLOT_WINDOW_MINUTES * 60 * 1000);
    const run = await campaigns.upsertRun({
      campaignKey: campaign.campaignKey,
      slot: campaign.slot,
      localDate: campaign.localDate,
      dueAt: currentNow,
      expiresAt,
      now: currentNow,
    });

    if (!run || run.status === "completed") {
      return { campaignKey: campaign.campaignKey, slot: campaign.slot, skipped: true, reason: "completed" };
    }

    const claim = await campaigns.claimRun({
      runId: run.id,
      workerId,
      now: currentNow,
      processingLeaseMs,
    });
    if (!claim?.ok) {
      return { campaignKey: campaign.campaignKey, slot: campaign.slot, skipped: true, reason: claim?.reason ?? "not_claimed" };
    }

    const message = buildCampaignNotification({ campaign, nowMs: currentNow, ttlMs: positiveInteger(ttlMs, 0) });
    const android = fcmService.buildAndroidNotificationConfig(message.android);
    const apns = fcmService.buildApnsNotificationConfig(message.apns);
    const updatedAfter = currentNow - safeTokenAgeDays * 24 * 60 * 60 * 1000;
    const updatedBefore = currentNow;

    const summary = {
      campaignKey: campaign.campaignKey,
      slot: campaign.slot,
      localDate: campaign.localDate,
      runId: run.id,
      scanned: 0,
      skippedDuplicates: 0,
      attempted: 0,
      sent: 0,
      failed: 0,
    };

    try {
      let offset = 0;
      while (true) {
        const recipients = await fcmTokens.listCampaignRecipients({
          audience: "student",
          updatedAfter,
          updatedBefore,
          limit: safePageSize,
          offset,
        });
        if (!Array.isArray(recipients) || recipients.length === 0) break;
        summary.scanned += recipients.length;
        offset += recipients.length;

        const candidateHashes = recipients.map((recipient) => tokenHash(recipient.token));
        const sentHashes = await campaigns.listSentTokenHashes({
          runId: run.id,
          tokenHashes: candidateHashes,
        });
        const sentHashSet = new Set(sentHashes);
        const pendingRecipients = recipients.filter((recipient) => !sentHashSet.has(tokenHash(recipient.token)));
        summary.skippedDuplicates += recipients.length - pendingRecipients.length;

        await processWithConcurrency(chunk(pendingRecipients, 100), safeSendConcurrency, async (recipientChunk) => {
          const result = await fcmService.sendToTokens({
            tokens: recipientChunk.map((recipient) => recipient.token),
            notification: message.notification,
            data: message.data,
            android,
            apns,
            logger,
            fcmTokens,
          });
          const completedAt = now();
          const rows = deliveryRowsForResult({
            runId: run.id,
            recipients: recipientChunk,
            result,
            nowMs: completedAt,
          });
          await campaigns.upsertDeliveries(rows);
          summary.attempted += recipientChunk.length;
          summary.sent += Number(result?.sent ?? 0);
          summary.failed += Number(result?.failureCount ?? 0);
        });
      }

      await campaigns.completeRun({
        runId: run.id,
        workerId,
        now: now(),
        scannedCount: summary.scanned,
        sentCount: summary.sent,
        failedCount: summary.failed,
      });
      logger?.info?.({ event: "student_campaign_completed", workerId, ...summary });
      return summary;
    } catch (error) {
      await campaigns.failRun({
        runId: run.id,
        workerId,
        now: now(),
        error: error?.message ?? String(error),
      });
      logger?.error?.({
        event: "student_campaign_failed",
        workerId,
        runId: run.id,
        campaignKey: campaign.campaignKey,
        slot: campaign.slot,
        err: error?.message ?? String(error),
      });
      throw error;
    }
  }

  async function runDueCampaigns({ workerId }) {
    if (!fcmTokens?.listCampaignRecipients || !campaigns?.upsertRun) {
      throw new Error("Campaign notification stores are not available.");
    }
    const currentNow = now();
    const due = dueCampaignsAt(currentNow, { timeZone, slotWindowMinutes });
    const results = [];
    for (const campaign of due) {
      results.push(await runCampaign(campaign, workerId));
    }
    return {
      dueCount: due.length,
      results,
      sentCount: results.reduce((sum, item) => sum + Number(item?.sent ?? 0), 0),
      failedCount: results.reduce((sum, item) => sum + Number(item?.failed ?? 0), 0),
    };
  }

  return { runDueCampaigns };
}

module.exports = {
  STUDENT_CAMPAIGN_ANDROID_CHANNEL_ID,
  STUDENT_CAMPAIGN_TYPE,
  STUDENT_DAILY_CAMPAIGNS,
  buildCampaignNotification,
  createStudentCampaignNotificationService,
  dueCampaignsAt,
  lagosParts,
  tokenHash,
};
