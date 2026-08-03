const firebase = require("../firebase");
const {
  buildAndroidNotificationConfig,
  buildApnsNotificationConfig,
} = require("../services/fcmService");
const {
  STUDENT_DAILY_CAMPAIGNS,
  buildCampaignNotification,
  lagosParts,
} = require("../services/studentCampaignNotificationService");

const DEFAULT_TTL_MS = 180 * 60 * 1000;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

function argValue(flagName) {
  const prefix = `${flagName}=`;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return null;
}

function resolveValue({ flag, env, fallback = null }) {
  return (
    asNonEmptyString(argValue(flag)) ??
    asNonEmptyString(process.env[env]) ??
    fallback
  );
}

function resolveCampaignTemplate(slot) {
  const normalizedSlot = asNonEmptyString(slot);
  if (!normalizedSlot) {
    return STUDENT_DAILY_CAMPAIGNS[0];
  }
  return (
    STUDENT_DAILY_CAMPAIGNS.find((campaign) => campaign.slot === normalizedSlot) ??
    null
  );
}

function printUsage() {
  console.log(`Direct campaign FCM test sender

Usage:
  node server/scripts/send-direct-campaign-fcm-test.js --token=<FCM_TOKEN>

Required:
  --token=<FCM_TOKEN>                  or DIRECT_CAMPAIGN_FCM_TEST_TOKEN

Optional:
  --slot=<CAMPAIGN_SLOT>              or DIRECT_CAMPAIGN_FCM_TEST_SLOT
  --local-date=<YYYY-MM-DD>           or DIRECT_CAMPAIGN_FCM_TEST_LOCAL_DATE
  --ttl-ms=<MILLISECONDS>             or DIRECT_CAMPAIGN_FCM_TEST_TTL_MS

Supported slots:
${STUDENT_DAILY_CAMPAIGNS.map((campaign) => `  - ${campaign.slot}`).join("\n")}

What it sends:
  - exact student campaign notification + data payload shape
  - Android channel: student_campaigns_v1
  - Android priority: high
  - APNs collapse/expiry headers
  - notification + data payload

Credential source:
  Uses the same Firebase Admin credential resolution as the API/worker:
  FIREBASE_SERVICE_ACCOUNT_JSON
  GOOGLE_APPLICATION_CREDENTIALS_JSON
  GOOGLE_APPLICATION_CREDENTIALS
`);
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printUsage();
    return;
  }

  const token = resolveValue({
    flag: "--token",
    env: "DIRECT_CAMPAIGN_FCM_TEST_TOKEN",
  });
  if (!token) {
    printUsage();
    throw new Error(
      "Missing FCM token. Provide --token or DIRECT_CAMPAIGN_FCM_TEST_TOKEN."
    );
  }

  const slot = resolveValue({
    flag: "--slot",
    env: "DIRECT_CAMPAIGN_FCM_TEST_SLOT",
    fallback: STUDENT_DAILY_CAMPAIGNS[0].slot,
  });
  const template = resolveCampaignTemplate(slot);
  if (!template) {
    printUsage();
    throw new Error(`Unsupported campaign slot: ${slot}`);
  }

  const nowMs = Date.now();
  const localDate =
    resolveValue({
      flag: "--local-date",
      env: "DIRECT_CAMPAIGN_FCM_TEST_LOCAL_DATE",
    }) ?? lagosParts(nowMs).localDate;
  const ttlMs = positiveInteger(
    resolveValue({
      flag: "--ttl-ms",
      env: "DIRECT_CAMPAIGN_FCM_TEST_TTL_MS",
    }),
    DEFAULT_TTL_MS
  );

  const campaign = {
    ...template,
    localDate,
  };
  const payload = buildCampaignNotification({
    campaign,
    nowMs,
    ttlMs,
  });
  const android = buildAndroidNotificationConfig(payload.android);
  const apns = buildApnsNotificationConfig(payload.apns);

  const messageId = await firebase.messaging().send({
    token,
    notification: payload.notification,
    data: payload.data,
    android,
    apns,
  });

  console.log("[direct-campaign-fcm-test] SENT");
  console.log(`[direct-campaign-fcm-test] messageId=${messageId}`);
  console.log(`[direct-campaign-fcm-test] campaignKey=${campaign.campaignKey}`);
  console.log(`[direct-campaign-fcm-test] slot=${campaign.slot}`);
  console.log(`[direct-campaign-fcm-test] localDate=${campaign.localDate}`);
  console.log(
    `[direct-campaign-fcm-test] channelId=${android.notification.channelId}`
  );
  console.log(
    `[direct-campaign-fcm-test] collapseId=${payload.apns.collapseId}`
  );
  console.log(`[direct-campaign-fcm-test] ttlMs=${ttlMs}`);
  console.log(`[direct-campaign-fcm-test] tokenSuffix=${token.slice(-12)}`);
}

main().catch((error) => {
  console.error(
    `[direct-campaign-fcm-test] FAILED: ${error?.stack ?? error?.message ?? String(error)}`
  );
  process.exitCode = 1;
});
