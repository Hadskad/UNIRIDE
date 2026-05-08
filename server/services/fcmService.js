const firebase = require("../firebase");

function buildAndroidNotificationConfig({
  channelId,
  notificationPriority,
  tag,
  ticker,
  sound,
  useDefaultSound = true,
  useDefaultVibration = false,
}) {
  return {
    priority: "high",
    notification: {
      channelId,
      priority: notificationPriority,
      defaultSound: useDefaultSound,
      ...(sound ? { sound } : {}),
      defaultVibrateTimings: useDefaultVibration,
      visibility: "public",
      icon: "ic_stat_uniride",
      ...(ticker ? { ticker } : {}),
      ...(tag ? { tag } : {}),
    },
  };
}

async function sendToTokens({ tokens, notification, data, logger, fcmTokens, android }) {
  const cleanTokens = (tokens ?? []).map((token) => token.toString().trim()).filter(Boolean);
  if (cleanTokens.length === 0) return { ok: true, sent: 0 };

  try {
    const response = await firebase.messaging().sendEachForMulticast({
      tokens: cleanTokens,
      notification,
      data,
      android: android ?? { priority: "high" },
    });

    if (response.failureCount > 0) {
      response.responses.forEach((item, index) => {
        if (item.success) return;
        const token = cleanTokens[index];
        const code = item.error?.code ?? "";
        if (
          code.includes("registration-token-not-registered") ||
          code.includes("invalid-registration-token")
        ) {
          try {
            fcmTokens?.deleteToken?.(token);
          } catch (_) {}
        }
      });
    }

    logger?.info?.({
      event: "fcm_multicast_sent",
      successCount: response.successCount,
      failureCount: response.failureCount,
      type: data?.type ?? null,
      eventId: data?.eventId ?? null,
      offerId: data?.offerId ?? null,
      rideId: data?.rideId ?? null,
      driverId: data?.driverId ?? null,
    });

    return { ok: true, sent: response.successCount };
  } catch (error) {
    logger?.error?.({
      event: "fcm_send_failed",
      err: String(error),
      type: data?.type ?? null,
      eventId: data?.eventId ?? null,
      offerId: data?.offerId ?? null,
      rideId: data?.rideId ?? null,
      driverId: data?.driverId ?? null,
    });
    return { ok: false, sent: 0 };
  }
}

async function sendToUser({ uid, notification, data, logger, fcmTokens, android }) {
  if (!uid) return { ok: false, sent: 0 };
  const tokens = await fcmTokens?.tokensForUid?.(uid);
  return sendToTokens({ tokens, notification, data, logger, fcmTokens, android });
}

function buildRideRequestNotification({ pickupName, destinationName }) {
  const pickup = (pickupName ?? "").toString().trim() || "Pickup";
  const destination = (destinationName ?? "").toString().trim() || "Destination";
  return {
    title: "New ride request",
    body: `Pickup at ${pickup} to ${destination}`,
  };
}

function buildRideRequestData({
  rideId,
  offerId,
  driverId,
  eventId,
  pickupName,
  destinationName,
  createdAt,
}) {
  return {
    rideId: rideId.toString(),
    offerId: (offerId ?? rideId).toString(),
    driverId: (driverId ?? "").toString(),
    eventId: (eventId ?? `offer.created:${offerId ?? rideId}`).toString(),
    pickupName: (pickupName ?? "").toString(),
    destinationName: (destinationName ?? "").toString(),
    createdAt: (createdAt ?? "").toString(),
    type: "new_ride_request",
  };
}

async function sendRideRequestNotificationToDriver({
  driverId,
  rideId,
  offerId,
  eventId,
  pickupName,
  destinationName,
  createdAt,
  logger,
  fcmTokens,
}) {
  return sendToUser({
    uid: driverId,
    notification: buildRideRequestNotification({ pickupName, destinationName }),
    data: buildRideRequestData({
      rideId,
      offerId,
      driverId,
      eventId,
      pickupName,
      destinationName,
      createdAt,
    }),
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_requests_v2",
      notificationPriority: "high",
      ticker: "New ride request",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_request_${rideId}`,
      useDefaultVibration: true,
    }),
  });
}

async function notifyStudentRideAccepted({ logger, studentId, rideId, fcmTokens }) {
  if (!studentId) return { ok: false, sent: 0 };
  return sendToUser({
    uid: studentId,
    notification: {
      title: "Ride accepted",
      body: "A rider is heading to your pickup point",
    },
    data: {
      rideId: rideId.toString(),
      type: "ride_accepted",
      status: "accepted",
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      notificationPriority: "default",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_accepted`,
    }),
  });
}

async function notifyStudentRideStatus({ logger, studentId, rideId, status, fcmTokens }) {
  if (!studentId) return { ok: false, sent: 0 };
  const normalizedStatus = (status ?? "").toString().trim().toLowerCase();
  if (normalizedStatus !== "completed" && normalizedStatus !== "cancelled") {
    return { ok: false, sent: 0 };
  }

  const title = normalizedStatus === "completed" ? "Ride completed" : "Ride cancelled";
  const body =
    normalizedStatus === "completed"
      ? "Your trip has been marked completed"
      : "Your trip has been cancelled";

  return sendToUser({
    uid: studentId,
    notification: { title, body },
    data: {
      rideId: rideId.toString(),
      type: "ride_status",
      status: normalizedStatus,
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      notificationPriority: "default",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_${normalizedStatus}`,
    }),
  });
}

module.exports = {
  buildAndroidNotificationConfig,
  buildRideRequestData,
  buildRideRequestNotification,
  notifyStudentRideAccepted,
  notifyStudentRideStatus,
  sendRideRequestNotificationToDriver,
  sendToTokens,
  sendToUser,
};
