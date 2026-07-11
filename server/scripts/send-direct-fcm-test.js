const { randomUUID } = require("crypto");

const firebase = require("../firebase");
const {
  buildAndroidNotificationConfig,
  buildRideRequestData,
  buildRideRequestNotification,
} = require("../services/fcmService");

const DEFAULT_PICKUP_NAME = "Female Hostel";
const DEFAULT_DESTINATION_NAME = "Library";

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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

function printUsage() {
  console.log(`Direct FCM test sender

Usage:
  node server/scripts/send-direct-fcm-test.js --token=<FCM_TOKEN>

Required:
  --token=<FCM_TOKEN>               or DIRECT_FCM_TEST_TOKEN

Optional:
  --ride-id=<RIDE_ID>              or DIRECT_FCM_TEST_RIDE_ID
  --driver-id=<DRIVER_UID>         or DIRECT_FCM_TEST_DRIVER_ID
  --offer-id=<OFFER_ID>            or DIRECT_FCM_TEST_OFFER_ID
  --pickup-name=<NAME>             or DIRECT_FCM_TEST_PICKUP_NAME
  --destination-name=<NAME>        or DIRECT_FCM_TEST_DESTINATION_NAME

What it sends:
  - exact driver ride-request notification shape
  - Android channel: ride_requests_v2
  - Android priority: high
  - Android sound: ride_request_alert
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
    env: "DIRECT_FCM_TEST_TOKEN",
  });
  if (!token) {
    printUsage();
    throw new Error("Missing FCM token. Provide --token or DIRECT_FCM_TEST_TOKEN.");
  }

  const rideId =
    resolveValue({
      flag: "--ride-id",
      env: "DIRECT_FCM_TEST_RIDE_ID",
    }) ?? `direct_fcm_test_ride_${Date.now()}`;
  const driverId =
    resolveValue({
      flag: "--driver-id",
      env: "DIRECT_FCM_TEST_DRIVER_ID",
    }) ?? "direct_fcm_test_driver";
  const offerId =
    resolveValue({
      flag: "--offer-id",
      env: "DIRECT_FCM_TEST_OFFER_ID",
    }) ?? `direct_fcm_test_offer_${randomUUID()}`;
  const pickupName =
    resolveValue({
      flag: "--pickup-name",
      env: "DIRECT_FCM_TEST_PICKUP_NAME",
    }) ?? DEFAULT_PICKUP_NAME;
  const destinationName =
    resolveValue({
      flag: "--destination-name",
      env: "DIRECT_FCM_TEST_DESTINATION_NAME",
    }) ?? DEFAULT_DESTINATION_NAME;
  const createdAt = Date.now();

  const notification = buildRideRequestNotification({
    pickupName,
    destinationName,
  });
  const data = buildRideRequestData({
    rideId,
    offerId,
    driverId,
    eventId: `direct_fcm_test:${offerId}`,
    pickupName,
    destinationName,
    createdAt,
  });
  const android = buildAndroidNotificationConfig({
    channelId: "ride_requests_v2",
    collapseKey: `driver_offer_${offerId}`,
    notificationPriority: "high",
    ticker: "New ride request",
    sound: "ride_request_alert",
    useDefaultSound: false,
    tag: `driver_offer_${offerId}`,
    useDefaultVibration: true,
  });

  const message = await firebase.messaging().send({
    token,
    notification,
    data,
    android,
  });

  console.log("[direct-fcm-test] SENT");
  console.log(`[direct-fcm-test] messageId=${message}`);
  console.log(`[direct-fcm-test] rideId=${rideId}`);
  console.log(`[direct-fcm-test] offerId=${offerId}`);
  console.log(`[direct-fcm-test] driverId=${driverId}`);
  console.log(`[direct-fcm-test] channelId=${android.notification.channelId}`);
  console.log(`[direct-fcm-test] sound=${android.notification.sound}`);
  console.log(`[direct-fcm-test] tokenSuffix=${token.slice(-12)}`);
}

main().catch((error) => {
  console.error(`[direct-fcm-test] FAILED: ${error?.stack ?? error?.message ?? String(error)}`);
  process.exitCode = 1;
});
