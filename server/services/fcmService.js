const firebase = require("../firebase");
const {
  buildScheduledRideNotificationPayload,
  getScheduledRideNotificationSpec,
  normalizeScheduledRideNotificationEvent,
  scheduledRideNotificationAndroidTag,
} = require("./scheduledRideNotificationContract");

function buildAndroidNotificationConfig({
  channelId,
  collapseKey,
  notificationPriority,
  tag,
  ticker,
  sound,
  useDefaultSound = true,
  useDefaultVibration = false,
}) {
  return {
    priority: "high",
    ...(collapseKey ? { collapseKey } : {}),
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

function offerNotificationIdentity({ rideId, offerId, driverId }) {
  const normalizedOfferId = (offerId ?? "").toString().trim();
  if (normalizedOfferId) return normalizedOfferId;
  const normalizedDriverId = (driverId ?? "").toString().trim();
  const normalizedRideId = (rideId ?? "").toString().trim();
  if (normalizedDriverId && normalizedRideId) {
    return `${normalizedDriverId}:${normalizedRideId}`;
  }
  return normalizedRideId;
}

function androidSafeNotificationKey(prefix, identity) {
  const normalized = (identity ?? "")
    .toString()
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, "_");
  return `${prefix}_${normalized || "unknown"}`;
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
      notificationIdentity: data?.notificationIdentity ?? null,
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
      notificationIdentity: data?.notificationIdentity ?? null,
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
  const notificationIdentity = offerNotificationIdentity({
    rideId,
    offerId,
    driverId,
  });
  return {
    rideId: rideId.toString(),
    offerId: (offerId ?? rideId).toString(),
    driverId: (driverId ?? "").toString(),
    eventId: (eventId ?? `offer.created:${offerId ?? rideId}`).toString(),
    notificationIdentity,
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
  const notificationIdentity = offerNotificationIdentity({
    rideId,
    offerId,
    driverId,
  });
  const notificationKey = androidSafeNotificationKey(
    "driver_offer",
    notificationIdentity
  );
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
      collapseKey: notificationKey,
      notificationPriority: "high",
      ticker: "New ride request",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: notificationKey,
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

async function notifyStudentGraceWindowStarted({
  logger,
  studentId,
  rideId,
  graceWindowEndsAt,
  fcmTokens,
}) {
  if (!studentId) return { ok: false, sent: 0 };

  return sendToUser({
    uid: studentId,
    notification: {
      title: "Pickup grace window started",
      body: "Your driver is waiting. Board within 5 minutes to avoid missing the ride.",
    },
    data: {
      rideId: rideId.toString(),
      type: "ride_status",
      status: "grace_window",
      graceWindowEndsAt: graceWindowEndsAt == null ? "" : graceWindowEndsAt.toString(),
    },
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      notificationPriority: "high",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_grace_window`,
    }),
  });
}

async function notifyStudentRideStatus({ logger, studentId, rideId, status, fcmTokens }) {
  if (!studentId) return { ok: false, sent: 0 };
  const normalizedStatus = (status ?? "").toString().trim().toLowerCase();
  if (
    normalizedStatus !== "completed" &&
    normalizedStatus !== "cancelled" &&
    normalizedStatus !== "missed"
  ) {
    return { ok: false, sent: 0 };
  }

  const title =
    normalizedStatus === "completed"
      ? "Ride completed"
      : normalizedStatus === "missed"
        ? "Ride missed"
        : "Ride cancelled";
  const body =
    normalizedStatus === "completed"
      ? "Your trip has been marked completed"
      : normalizedStatus === "missed"
        ? "Your pickup grace window expired before boarding"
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

async function notifyStudentScheduledRideEvent({
  logger,
  studentId,
  rideId,
  eventType,
  graceWindowEndsAt,
  scheduledDepartureAt,
  fcmTokens,
}) {
  if (!studentId) return { ok: false, sent: 0 };

  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  const spec = getScheduledRideNotificationSpec(normalizedEvent);
  const data = buildScheduledRideNotificationPayload({
    rideId,
    eventType: normalizedEvent,
    graceWindowEndsAt,
    scheduledDepartureAt,
  });

  if (!spec || !data) return { ok: false, sent: 0 };

  return sendToUser({
    uid: studentId,
    notification: {
      title: spec.title,
      body: spec.body,
    },
    data,
    logger,
    fcmTokens,
    android: buildAndroidNotificationConfig({
      channelId: "ride_updates_v2",
      collapseKey: scheduledRideNotificationAndroidTag({ rideId, eventType: normalizedEvent }),
      notificationPriority: spec.notificationPriority,
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: scheduledRideNotificationAndroidTag({ rideId, eventType: normalizedEvent }),
    }),
  });
}

module.exports = {
  buildAndroidNotificationConfig,
  buildRideRequestData,
  buildRideRequestNotification,
  offerNotificationIdentity,
  notifyStudentScheduledRideEvent,
  notifyStudentRideAccepted,
  notifyStudentGraceWindowStarted,
  notifyStudentRideStatus,
  sendRideRequestNotificationToDriver,
  sendToTokens,
  sendToUser,
};
