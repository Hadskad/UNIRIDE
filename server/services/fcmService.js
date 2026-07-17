const firebase = require("../firebase");
const {
  processNotificationAttempt,
} = require("./notificationAttemptReconciler");
const {
  HIGH_URGENCY_ANDROID_CHANNEL_ID,
  buildScheduledRideNotificationPayload,
  getScheduledRideNotificationSpec,
  isHighUrgencyScheduledRideNotification,
  normalizeScheduledRideNotificationEvent,
  scheduledRideNotificationAndroidChannelId,
  scheduledRideNotificationAndroidTag,
  scheduledRideNotificationDedupeKey,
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
  ttlMs,
}) {
  return {
    ...(Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? { ttl: Math.trunc(Number(ttlMs)) }
      : {}),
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

function buildApnsNotificationConfig({ expiresAt, collapseId, highUrgency = false }) {
  const expirationSeconds = Number.isFinite(Number(expiresAt))
    ? Math.max(0, Math.trunc(Number(expiresAt) / 1000))
    : null;
  return {
    headers: {
      'apns-priority': '10',
      ...(expirationSeconds != null
        ? { 'apns-expiration': expirationSeconds.toString() }
        : {}),
      ...(collapseId ? { 'apns-collapse-id': collapseId.toString() } : {}),
    },
    payload: {
      aps: {
        sound: 'default',
        ...(highUrgency ? { interruptionLevel: 'time-sensitive' } : {}),
      },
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

function fcmErrorCode(error) {
  return (error?.code ?? error?.errorInfo?.code ?? "").toString();
}

function isPermanentTokenErrorCode(code) {
  const normalized = (code ?? "").toString().toLowerCase();
  return (
    normalized.includes("registration-token-not-registered") ||
    normalized.includes("invalid-registration-token")
  );
}

function isTransientFcmErrorCode(code) {
  const normalized = (code ?? "").toString().toLowerCase();
  return (
    normalized.includes("unavailable") ||
    normalized.includes("internal") ||
    normalized.includes("quota") ||
    normalized.includes("rate") ||
    normalized.includes("too-many") ||
    normalized.includes("timeout") ||
    normalized.includes("deadline") ||
    normalized.includes("resource-exhausted") ||
    normalized.includes("unknown")
  );
}

async function sendToTokens({ tokens, notification, data, logger, fcmTokens, android, apns }) {
  const cleanTokens = (tokens ?? []).map((token) => token.toString().trim()).filter(Boolean);
  if (cleanTokens.length === 0) {
    return { ok: true, sent: 0, failureCount: 0, failures: [], noTokens: true };
  }

  try {
    const response = await firebase.messaging().sendEachForMulticast({
      tokens: cleanTokens,
      notification,
      data,
      ...(apns ? { apns } : {}),
      android: android ?? { priority: "high" },
    });

    const failures = [];
    if (response.failureCount > 0) {
      response.responses.forEach((item, index) => {
        if (item.success) return;
        const token = cleanTokens[index];
        const code = fcmErrorCode(item.error);
        failures.push({
          token,
          code,
          message: item.error?.message ?? null,
          transient: isTransientFcmErrorCode(code),
          permanentTokenError: isPermanentTokenErrorCode(code),
        });
        if (isPermanentTokenErrorCode(code)) {
          try {
            void Promise.resolve(fcmTokens?.deleteToken?.(token)).catch(() => {});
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

    return {
      ok: true,
      sent: response.successCount,
      failureCount: response.failureCount,
      failures,
      noTokens: false,
    };
  } catch (error) {
    const code = fcmErrorCode(error);
    logger?.error?.({
      event: "fcm_send_failed",
      err: String(error),
      code: code || null,
      type: data?.type ?? null,
      eventId: data?.eventId ?? null,
      offerId: data?.offerId ?? null,
      rideId: data?.rideId ?? null,
      driverId: data?.driverId ?? null,
      notificationIdentity: data?.notificationIdentity ?? null,
    });
    return {
      ok: false,
      sent: 0,
      failureCount: cleanTokens.length,
      failures: [],
      errorCode: code || null,
      errorMessage: error?.message ?? String(error),
      transient: isTransientFcmErrorCode(code) || !code,
      noTokens: false,
    };
  }
}

async function sendToUser({ uid, notification, data, logger, fcmTokens, android, apns }) {
  if (!uid) return { ok: false, sent: 0 };
  const tokens = await fcmTokens?.tokensForUid?.(uid);
  return sendToTokens({ tokens, notification, data, logger, fcmTokens, android, apns });
}

function normalizeTargetTokens(tokens) {
  if (!Array.isArray(tokens)) return [];
  return [...new Set(tokens.map((token) => (token ?? "").toString().trim()).filter(Boolean))];
}

async function resolveUserTargetTokens({ uid, fcmTokens }) {
  if (!uid || typeof fcmTokens?.tokensForUid !== "function") return [];
  return normalizeTargetTokens(await fcmTokens.tokensForUid(uid));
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
  scheduledDepartureAt,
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
  const deliveryCreatedAt = Date.now();
  const scheduledAt = Number(scheduledDepartureAt);
  const expiresAt =
    Number.isFinite(scheduledAt) && scheduledAt > deliveryCreatedAt
      ? Math.trunc(scheduledAt)
      : deliveryCreatedAt + (60 * 60 * 1000);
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
      channelId: HIGH_URGENCY_ANDROID_CHANNEL_ID,
      collapseKey: notificationKey,
      notificationPriority: "high",
      ticker: "New ride request",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: notificationKey,
      useDefaultVibration: true,
      ttlMs: Math.max(1_000, expiresAt - deliveryCreatedAt),
    }),
    apns: buildApnsNotificationConfig({
      expiresAt,
      collapseId: notificationKey,
      highUrgency: true,
    }),
  });
}

async function notifyStudentRideAccepted({
  logger,
  studentId,
  rideId,
  fcmTokens,
  notificationAttempts,
  nowMs,
  expiresAt: requestedExpiresAt,
  sendToUserForImmediateAttempt = sendToUser,
  sendToTokensForImmediateAttempt = sendToTokens,
}) {
  if (!studentId) return { ok: false, sent: 0 };
  if (notificationAttempts?.enqueueAttempt) {
    const createdAt =
      typeof nowMs === 'number' && Number.isFinite(nowMs)
        ? Math.trunc(nowMs)
        : Date.now();
    const requested = Number(requestedExpiresAt);
    const expiresAt =
      Number.isFinite(requested) && requested > createdAt
        ? Math.trunc(requested)
        : createdAt + (4 * 60 * 60 * 1000);
    const notification = {
      title: 'Ride accepted',
      body: 'A rider is heading to your pickup point',
    };
    const data = {
      rideId: rideId.toString(),
      type: 'ride_accepted',
      status: 'accepted',
    };
    const notificationKey = `ride_update_${rideId}_accepted`;
    const android = buildAndroidNotificationConfig({
      channelId: HIGH_URGENCY_ANDROID_CHANNEL_ID,
      collapseKey: notificationKey,
      notificationPriority: 'high',
      sound: 'ride_request_alert',
      useDefaultSound: false,
      tag: notificationKey,
      useDefaultVibration: true,
      ttlMs: Math.max(1_000, expiresAt - createdAt),
    });
    const apns = buildApnsNotificationConfig({
      expiresAt,
      collapseId: notificationKey,
      highUrgency: true,
    });
    const targetTokens = await resolveUserTargetTokens({ uid: studentId, fcmTokens });
    const dedupeKey = `ride.accepted:${rideId}:student:${studentId}`;
    const result = await notificationAttempts.enqueueAttempt({
      recipientId: studentId,
      notificationType: 'ride_accepted',
      rideId,
      eventType: 'ride.accepted',
      dedupeKey,
      notification,
      data,
      android,
      apns,
      targetTokens,
      expiresAt,
      availableAt: createdAt,
      createdAt,
      maxAttempts: 20,
    });
    let immediate = null;
    if (result?.ok === true && result?.duplicate !== true && targetTokens.length > 0) {
      immediate = await processHighUrgencyAttemptImmediately({
        notificationAttempts,
        fcmTokens,
        logger,
        dedupeKey,
        nowMs: createdAt,
        sendToUserForAttempt: sendToUserForImmediateAttempt,
        sendToTokensForAttempt: sendToTokensForImmediateAttempt,
      });
    }
    return {
      ok: result?.ok === true,
      enqueued: result?.ok === true,
      duplicate: result?.duplicate === true,
      sent: Number(immediate?.sent ?? 0),
      immediate,
      attemptId: result?.attemptId ?? null,
    };
  }
  return sendToUserForImmediateAttempt({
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
      channelId: HIGH_URGENCY_ANDROID_CHANNEL_ID,
      notificationPriority: "high",
      sound: "ride_request_alert",
      useDefaultSound: false,
      tag: `ride_update_${rideId}_accepted`,
      useDefaultVibration: true,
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

async function processHighUrgencyAttemptImmediately({
  notificationAttempts,
  fcmTokens,
  logger,
  dedupeKey,
  nowMs,
  sendToUserForAttempt = sendToUser,
  sendToTokensForAttempt = sendToTokens,
  random,
}) {
  if (
    !notificationAttempts?.claimByDedupeKey ||
    !dedupeKey
  ) {
    return null;
  }

  const currentNow =
    typeof nowMs === "number" && Number.isFinite(nowMs)
      ? Math.trunc(nowMs)
      : Date.now();
  const workerId = "scheduled-notification-immediate";
  const claimed = await notificationAttempts.claimByDedupeKey({
    dedupeKey,
    workerId,
    now: currentNow,
    processingLeaseMs: 120_000,
  });
  if (!claimed) {
    return {
      claimed: false,
      sent: 0,
      retried: 0,
      failed: 0,
    };
  }

  const summary = await processNotificationAttempt({
    attempt: claimed,
    attemptsStore: notificationAttempts,
    fcmService: {
      sendToUser: sendToUserForAttempt,
      sendToTokens: sendToTokensForAttempt,
    },
    fcmTokens,
    logger,
    workerId,
    now: () => currentNow,
    random,
  });

  return {
    claimed: true,
    ...summary,
  };
}

async function notifyDriverRideRequest({
  logger,
  driverId,
  rideId,
  offerId,
  eventId,
  pickupName,
  destinationName,
  createdAt,
  scheduledDepartureAt,
  fcmTokens,
  notificationAttempts,
  nowMs,
  sendToUserForImmediateAttempt = sendToUser,
  sendToTokensForImmediateAttempt = sendToTokens,
  immediateAttemptRandom,
}) {
  if (!driverId) return { ok: false, sent: 0 };

  const notificationIdentity = offerNotificationIdentity({
    rideId,
    offerId,
    driverId,
  });
  const notificationKey = androidSafeNotificationKey(
    "driver_offer",
    notificationIdentity
  );
  const notification = buildRideRequestNotification({ pickupName, destinationName });
  const targetTokens = await resolveUserTargetTokens({ uid: driverId, fcmTokens });
  const data = buildRideRequestData({
    rideId,
    offerId,
    driverId,
    eventId,
    pickupName,
    destinationName,
    createdAt,
  });
  const deliveryCreatedAt =
    typeof nowMs === 'number' && Number.isFinite(nowMs)
      ? Math.trunc(nowMs)
      : Date.now();
  const scheduledAt = Number(scheduledDepartureAt);
  const expiresAt =
    Number.isFinite(scheduledAt) && scheduledAt > deliveryCreatedAt
      ? Math.trunc(scheduledAt)
      : deliveryCreatedAt + (60 * 60 * 1000);
  const android = buildAndroidNotificationConfig({
    channelId: HIGH_URGENCY_ANDROID_CHANNEL_ID,
    collapseKey: notificationKey,
    notificationPriority: "high",
    ticker: "New ride request",
    sound: "ride_request_alert",
    useDefaultSound: false,
    tag: notificationKey,
    useDefaultVibration: true,
    ttlMs: Math.max(1_000, expiresAt - deliveryCreatedAt),
  });
  const apns = buildApnsNotificationConfig({
    expiresAt,
    collapseId: notificationKey,
    highUrgency: true,
  });

  if (notificationAttempts?.enqueueAttempt) {
    const attemptCreatedAt =
      typeof nowMs === "number" && Number.isFinite(nowMs)
        ? Math.trunc(nowMs)
        : Date.now();
    const dedupeKey = `driver_ride_request:${notificationIdentity}`;
    const result = await notificationAttempts.enqueueAttempt({
      recipientId: driverId,
      notificationType: "driver_ride_request",
      rideId,
      eventType: "offer.created",
      dedupeKey,
      notification,
      data,
      android,
      apns,
      targetTokens,
      expiresAt,
      availableAt: attemptCreatedAt,
      createdAt: attemptCreatedAt,
      maxAttempts: 20,
    });
    let immediate = null;
    if (result?.ok === true && result?.duplicate !== true && targetTokens.length > 0) {
      immediate = await processHighUrgencyAttemptImmediately({
        notificationAttempts,
        fcmTokens,
        logger,
        dedupeKey,
        nowMs: attemptCreatedAt,
        sendToUserForAttempt: sendToUserForImmediateAttempt,
        sendToTokensForAttempt: sendToTokensForImmediateAttempt,
        random: immediateAttemptRandom,
      });
    }
    logger?.info?.({
      event: "driver_ride_request_notification_attempt_enqueued",
      rideId: rideId?.toString?.() ?? null,
      driverId,
      offerId: offerId?.toString?.() ?? null,
      attemptId: result?.attemptId ?? null,
      duplicate: result?.duplicate === true,
      status: result?.status ?? null,
      immediate,
    });
    return {
      ok: result?.ok === true,
      enqueued: result?.ok === true,
      duplicate: result?.duplicate === true,
      sent: Number(immediate?.sent ?? 0),
      immediate,
      attemptId: result?.attemptId ?? null,
    };
  }

  if (targetTokens.length > 0) {
    return sendToTokens({
      tokens: targetTokens,
      notification,
      data,
      logger,
      fcmTokens,
      android,
      apns,
    });
  }

  return sendToUser({
    uid: driverId,
    notification,
    data,
    logger,
    fcmTokens,
    android,
    apns,
  });
}

async function notifyStudentScheduledRideEvent({
  logger,
  studentId,
  rideId,
  eventType,
  graceWindowEndsAt,
  scheduledDepartureAt,
  reminderLeadMinutes,
  notificationExpiresAt,
  fcmTokens,
  notificationAttempts,
  nowMs,
  sendToUserForImmediateAttempt = sendToUser,
  sendToTokensForImmediateAttempt = sendToTokens,
  immediateAttemptRandom,
}) {
  if (!studentId) return { ok: false, sent: 0 };

  const normalizedEvent = normalizeScheduledRideNotificationEvent(eventType);
  const spec = getScheduledRideNotificationSpec(normalizedEvent, {
    reminderLeadMinutes,
  });
  const data = buildScheduledRideNotificationPayload({
    rideId,
    eventType: normalizedEvent,
    graceWindowEndsAt,
    scheduledDepartureAt,
    reminderLeadMinutes,
    notificationExpiresAt,
  });
  const targetTokens = await resolveUserTargetTokens({ uid: studentId, fcmTokens });

  if (!spec || !data) return { ok: false, sent: 0 };

  const deliveryCreatedAt =
    typeof nowMs === 'number' && Number.isFinite(nowMs)
      ? Math.trunc(nowMs)
      : Date.now();
  const scheduledAt = Number(scheduledDepartureAt);
  const explicitExpiresAt =
    notificationExpiresAt == null || notificationExpiresAt === ""
      ? Number.NaN
      : Number(notificationExpiresAt);
  const expiresAt = Number.isFinite(explicitExpiresAt)
    ? Math.trunc(explicitExpiresAt)
    : normalizedEvent === 'scheduled.pickup_approaching_20m'
      ? (Number.isFinite(scheduledAt)
          ? scheduledAt - (10 * 60 * 1000)
          : deliveryCreatedAt + (10 * 60 * 1000))
      : normalizedEvent === 'scheduled.pickup_approaching_10m'
        ? (Number.isFinite(scheduledAt)
            ? scheduledAt
            : deliveryCreatedAt + (10 * 60 * 1000))
        : Number.isFinite(scheduledAt) && scheduledAt > deliveryCreatedAt
          ? scheduledAt
          : deliveryCreatedAt + (4 * 60 * 60 * 1000);
  const notificationTag = scheduledRideNotificationAndroidTag({
    rideId,
    eventType: normalizedEvent,
  });
  const android = buildAndroidNotificationConfig({
    channelId: scheduledRideNotificationAndroidChannelId(normalizedEvent),
    collapseKey: scheduledRideNotificationAndroidTag({ rideId, eventType: normalizedEvent }),
    notificationPriority: spec.notificationPriority,
    sound: "ride_request_alert",
    useDefaultSound: false,
    tag: scheduledRideNotificationAndroidTag({ rideId, eventType: normalizedEvent }),
    useDefaultVibration: isHighUrgencyScheduledRideNotification(normalizedEvent),
    ttlMs: Math.max(1_000, expiresAt - deliveryCreatedAt),
  });
  const apns = buildApnsNotificationConfig({
    expiresAt,
    collapseId: notificationTag,
    highUrgency: isHighUrgencyScheduledRideNotification(normalizedEvent),
  });
  const notification = {
    title: spec.title,
    body: spec.body,
  };

  if (notificationAttempts?.enqueueAttempt) {
    const createdAt =
      typeof nowMs === "number" && Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
    const baseDedupeKey = scheduledRideNotificationDedupeKey({
      rideId,
      eventType: normalizedEvent,
    });
    const dedupeKey = `${baseDedupeKey}:student:${studentId}`;
    const result = await notificationAttempts.enqueueAttempt({
      recipientId: studentId,
      notificationType: "scheduled_ride_status",
      rideId,
      eventType: normalizedEvent,
      dedupeKey,
      notification,
      data,
      android,
      apns,
      targetTokens,
      expiresAt,
      availableAt: createdAt,
      createdAt,
      maxAttempts: 20,
    });
    let immediate = null;
    if (
      result?.ok === true &&
      result?.duplicate !== true &&
      isHighUrgencyScheduledRideNotification(normalizedEvent) &&
      targetTokens.length > 0
    ) {
      immediate = await processHighUrgencyAttemptImmediately({
        notificationAttempts,
        fcmTokens,
        logger,
        dedupeKey,
        nowMs: createdAt,
        sendToUserForAttempt: sendToUserForImmediateAttempt,
        sendToTokensForAttempt: sendToTokensForImmediateAttempt,
        random: immediateAttemptRandom,
      });
    }
    logger?.info?.({
      event: "student_scheduled_notification_attempt_enqueued",
      rideId: rideId?.toString?.() ?? null,
      studentId,
      scheduledEvent: normalizedEvent,
      attemptId: result?.attemptId ?? null,
      duplicate: result?.duplicate === true,
      status: result?.status ?? null,
      immediate,
    });
    return {
      ok: result?.ok === true,
      enqueued: result?.ok === true,
      duplicate: result?.duplicate === true,
      sent: Number(immediate?.sent ?? 0),
      immediate,
      attemptId: result?.attemptId ?? null,
    };
  }

  if (targetTokens.length > 0) {
    return sendToTokens({
      tokens: targetTokens,
      notification,
      data,
      logger,
      fcmTokens,
      android,
      apns,
    });
  }

  return sendToUser({
    uid: studentId,
    notification,
    data,
    logger,
    fcmTokens,
    android,
    apns,
  });
}

module.exports = {
  buildAndroidNotificationConfig,
  buildApnsNotificationConfig,
  buildRideRequestData,
  buildRideRequestNotification,
  notifyDriverRideRequest,
  offerNotificationIdentity,
  notifyStudentScheduledRideEvent,
  notifyStudentRideAccepted,
  notifyStudentGraceWindowStarted,
  notifyStudentRideStatus,
  sendRideRequestNotificationToDriver,
  sendToTokens,
  sendToUser,
  isPermanentTokenErrorCode,
  isTransientFcmErrorCode,
};
