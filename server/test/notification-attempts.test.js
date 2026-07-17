const test = require("node:test");
const assert = require("node:assert/strict");

const { createTempSqliteStores, createTestLogger } = require("../test-support/helpers");
const {
  createNotificationAttemptReconciler,
  retryDelayMs,
} = require("../services/notificationAttemptReconciler");
const {
  notifyDriverRideRequest,
  notifyStudentRideAccepted,
  notifyStudentScheduledRideEvent,
} = require("../services/fcmService");
const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  scheduledRideNotificationDedupeKey,
} = require("../services/scheduledRideNotificationContract");

test("scheduled student notification enqueues one durable per-recipient attempt", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "scheduled_attempt_ride";
  const studentId = "student_attempt_1";
  const eventType = SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M;
  const dedupeKey = `${scheduledRideNotificationDedupeKey({
    rideId,
    eventType,
  })}:student:${studentId}`;

  try {
    const first = await notifyStudentScheduledRideEvent({
      logger: createTestLogger(),
      studentId,
      rideId,
      eventType,
      scheduledDepartureAt: nowMs + 10 * 60_000,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      nowMs,
    });
    const duplicate = await notifyStudentScheduledRideEvent({
      logger: createTestLogger(),
      studentId,
      rideId,
      eventType,
      scheduledDepartureAt: nowMs + 10 * 60_000,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      nowMs,
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );
    assert.equal(first.enqueued, true);
    assert.equal(first.duplicate, false);
    assert.equal(duplicate.enqueued, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(attempt.recipientId, studentId);
    assert.equal(attempt.notificationType, "scheduled_ride_status");
    assert.equal(attempt.rideId, rideId);
    assert.equal(attempt.eventType, eventType);
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.data.type, "scheduled_ride_status");
    assert.equal(attempt.data.scheduledEvent, eventType);
    assert.equal(attempt.android.notification.channelId, "ride_requests_v2");
    assert.equal(attempt.android.notification.priority, "high");
    assert.equal(attempt.android.notification.sound, "ride_request_alert");
    assert.equal(attempt.android.notification.defaultVibrateTimings, true);
  } finally {
    ctx.cleanup();
  }
});

test("scheduled completed notification keeps the standard ride-updates channel", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "scheduled_attempt_completed";
  const studentId = "student_attempt_completed";
  const eventType = SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED;
  const dedupeKey = `${scheduledRideNotificationDedupeKey({
    rideId,
    eventType,
  })}:student:${studentId}`;

  try {
    await notifyStudentScheduledRideEvent({
      logger: createTestLogger(),
      studentId,
      rideId,
      eventType,
      scheduledDepartureAt: nowMs - 30 * 60_000,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      nowMs,
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );
    assert.equal(attempt.android.notification.channelId, "ride_updates_v2");
    assert.equal(attempt.android.notification.defaultVibrateTimings, false);
  } finally {
    ctx.cleanup();
  }
});

test("high-urgency scheduled notification sends immediately after durable enqueue", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "scheduled_attempt_immediate";
  const studentId = "student_attempt_immediate";
  const eventType = SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED;
  const dedupeKey = `${scheduledRideNotificationDedupeKey({
    rideId,
    eventType,
  })}:student:${studentId}`;
  const sent = [];

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: studentId,
      token: "token_immediate",
      platform: "android",
      updatedAt: nowMs,
    });

    const result = await notifyStudentScheduledRideEvent({
      logger: createTestLogger(),
      studentId,
      rideId,
      eventType,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      fcmTokens: ctx.stores.fcmTokens,
      nowMs,
      async sendToTokensForImmediateAttempt(payload) {
        sent.push(payload);
        return { ok: true, sent: 1, failureCount: 0, failures: [] };
      },
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(result.enqueued, true);
    assert.equal(result.sent, 1);
    assert.equal(result.immediate.claimed, true);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].tokens, ["token_immediate"]);
    assert.equal(sent[0].notification.title, "Shared ride update");
    assert.equal(sent[0].data.scheduledEvent, eventType);
    assert.equal(sent[0].android.notification.channelId, "ride_requests_v2");
    assert.equal(sent[0].android.notification.priority, "high");
    assert.equal(sent[0].android.notification.sound, "ride_request_alert");
    assert.equal(sent[0].android.notification.defaultVibrateTimings, true);
    assert.deepEqual(attempt.targetTokens, ["token_immediate"]);
    assert.equal(attempt.status, "sent");
    assert.equal(attempt.attemptCount, 1);
    assert.equal(attempt.sentAt, nowMs);
  } finally {
    ctx.cleanup();
  }
});

test("high-urgency scheduled notification remains retryable when immediate send is transient", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "scheduled_attempt_immediate_retry";
  const studentId = "student_attempt_immediate_retry";
  const eventType = SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M;
  const dedupeKey = `${scheduledRideNotificationDedupeKey({
    rideId,
    eventType,
  })}:student:${studentId}`;

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: studentId,
      token: "token_immediate_retry",
      platform: "android",
      updatedAt: nowMs,
    });

    const result = await notifyStudentScheduledRideEvent({
      logger: createTestLogger(),
      studentId,
      rideId,
      eventType,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      fcmTokens: ctx.stores.fcmTokens,
      nowMs,
      immediateAttemptRandom: () => 0,
      async sendToTokensForImmediateAttempt() {
        return {
          ok: false,
          sent: 0,
          errorCode: "messaging/unavailable",
          errorMessage: "FCM temporarily unavailable",
          transient: true,
        };
      },
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(result.enqueued, true);
    assert.equal(result.sent, 0);
    assert.equal(result.immediate.claimed, true);
    assert.equal(result.immediate.retried, 1);
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.attemptCount, 1);
    assert.equal(attempt.availableAt, nowMs + 60_000);
    assert.equal(attempt.lastErrorCode, "messaging/unavailable");
  } finally {
    ctx.cleanup();
  }
});

test("driver ride request notification enqueues one durable attempt and sends immediately", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "driver_attempt_ride";
  const driverId = "driver_attempt_1";
  const offerId = "offer_attempt_1";
  const dedupeKey = `driver_ride_request:${offerId}`;
  const sent = [];

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: driverId,
      token: "driver_token_immediate",
      platform: "android",
      updatedAt: nowMs,
    });

    const result = await notifyDriverRideRequest({
      logger: createTestLogger(),
      driverId,
      rideId,
      offerId,
      eventId: `offer.created:${offerId}`,
      pickupName: "Female Hostel",
      destinationName: "Library",
      createdAt: nowMs,
      scheduledDepartureAt: nowMs + 30 * 60_000,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      fcmTokens: ctx.stores.fcmTokens,
      nowMs,
      async sendToTokensForImmediateAttempt(payload) {
        sent.push(payload);
        return { ok: true, sent: 1, failureCount: 0, failures: [] };
      },
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(result.enqueued, true);
    assert.equal(result.duplicate, false);
    assert.equal(result.sent, 1);
    assert.equal(result.immediate.claimed, true);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].tokens, ["driver_token_immediate"]);
    assert.equal(sent[0].data.type, "new_ride_request");
    assert.equal(sent[0].android.notification.channelId, "ride_requests_v2");
    assert.equal(attempt.recipientId, driverId);
    assert.equal(attempt.notificationType, "driver_ride_request");
    assert.equal(attempt.rideId, rideId);
    assert.equal(attempt.eventType, "offer.created");
    assert.deepEqual(attempt.targetTokens, ["driver_token_immediate"]);
    assert.equal(attempt.expiresAt, nowMs + 30 * 60_000);
    assert.equal(attempt.status, "sent");
    assert.equal(attempt.attemptCount, 1);
    assert.equal(attempt.sentAt, nowMs);
  } finally {
    ctx.cleanup();
  }
});

test("driver ride request notification remains retryable when the immediate send is transient", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const rideId = "driver_attempt_retry_ride";
  const driverId = "driver_attempt_retry";
  const offerId = "offer_attempt_retry";
  const dedupeKey = `driver_ride_request:${offerId}`;

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: driverId,
      token: "driver_token_retry",
      platform: "android",
      updatedAt: nowMs,
    });

    const result = await notifyDriverRideRequest({
      logger: createTestLogger(),
      driverId,
      rideId,
      offerId,
      eventId: `offer.created:${offerId}`,
      pickupName: "Female Hostel",
      destinationName: "Library",
      createdAt: nowMs,
      scheduledDepartureAt: nowMs + 25 * 60_000,
      notificationAttempts: ctx.stores.workflow.notificationAttempts,
      fcmTokens: ctx.stores.fcmTokens,
      nowMs,
      immediateAttemptRandom: () => 0,
      async sendToTokensForImmediateAttempt() {
        return {
          ok: false,
          sent: 0,
          errorCode: "messaging/unavailable",
          errorMessage: "FCM temporarily unavailable",
          transient: true,
        };
      },
    });

    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(result.enqueued, true);
    assert.equal(result.sent, 0);
    assert.equal(result.immediate.claimed, true);
    assert.equal(result.immediate.retried, 1);
    assert.equal(attempt.expiresAt, nowMs + 25 * 60_000);
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.attemptCount, 1);
    assert.equal(attempt.availableAt, nowMs + 60_000);
    assert.equal(attempt.lastErrorCode, "messaging/unavailable");
  } finally {
    ctx.cleanup();
  }
});

test("notification attempt reconciler marks successful sends as sent", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const dedupeKey = "notification:success";
  const sent = [];

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: 'student_success',
      token: 'student_success_token',
      platform: 'android',
      updatedAt: nowMs,
    });
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: "student_success",
      notificationType: "scheduled_ride_status",
      rideId: "ride_success",
      eventType: "scheduled.completed",
      dedupeKey,
      notification: { title: "Ride completed", body: "Done" },
      data: { rideId: "ride_success", type: "scheduled_ride_status" },
      android: { priority: "high" },
      targetTokens: ["student_success_token"],
      availableAt: nowMs,
      createdAt: nowMs,
      maxAttempts: 3,
    });

    const reconcile = createNotificationAttemptReconciler({
      fcmService: {
        async sendToTokens(payload) {
          sent.push(payload);
          return { ok: true, sent: 1, failureCount: 0, failures: [] };
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      batchSize: 10,
      concurrency: 1,
      baseBackoffMs: 1_000,
      random: () => 0,
    });

    const summary = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_test",
      now: () => nowMs + 100,
    });
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(summary.claimed, 1);
    assert.equal(summary.sent, 1);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].tokens, ["student_success_token"]);
    assert.deepEqual(attempt.targetTokens, ["student_success_token"]);
    assert.equal(attempt.status, "sent");
    assert.equal(attempt.sentAt, nowMs + 100);
    assert.equal(attempt.attemptCount, 1);
  } finally {
    ctx.cleanup();
  }
});

test("notification attempt reconciler retries transient FCM failures with backoff and jitter", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const dedupeKey = "notification:transient";

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: 'student_retry',
      token: 'student_retry_token',
      platform: 'android',
      updatedAt: nowMs,
    });
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: "student_retry",
      notificationType: "scheduled_ride_status",
      rideId: "ride_retry",
      eventType: "scheduled.pickup_approaching_10m",
      dedupeKey,
      notification: { title: "Pickup soon", body: "Move now" },
      data: { rideId: "ride_retry", type: "scheduled_ride_status" },
      android: { priority: "high" },
      targetTokens: ["student_retry_token"],
      availableAt: nowMs,
      createdAt: nowMs,
      maxAttempts: 3,
    });

    const reconcile = createNotificationAttemptReconciler({
      fcmService: {
        async sendToTokens() {
          return {
            ok: false,
            sent: 0,
            errorCode: "messaging/unavailable",
            errorMessage: "FCM temporarily unavailable",
            transient: true,
          };
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      batchSize: 10,
      concurrency: 1,
      baseBackoffMs: 1_000,
      maxBackoffMs: 60_000,
      random: () => 0.5,
    });

    const summary = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_test",
      now: () => nowMs + 100,
    });
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(summary.claimed, 1);
    assert.equal(summary.retried, 1);
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.attemptCount, 1);
    assert.equal(attempt.availableAt, nowMs + 100 + 1_250);
    assert.equal(attempt.lastErrorCode, "messaging/unavailable");
  } finally {
    ctx.cleanup();
  }
});

test('notification attempt reconciler keeps no-token attempts retryable', async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const dedupeKey = "notification:no_tokens";

  try {
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: "student_no_tokens",
      notificationType: "scheduled_ride_status",
      rideId: "ride_no_tokens",
      eventType: "scheduled.cancelled",
      dedupeKey,
      notification: { title: "Ride cancelled", body: "Cancelled" },
      data: { rideId: "ride_no_tokens", type: "scheduled_ride_status" },
      android: { priority: "high" },
      availableAt: nowMs,
      createdAt: nowMs,
      maxAttempts: 3,
    });

    const reconcile = createNotificationAttemptReconciler({
      fcmService: {
        async sendToUser() {
          return { ok: true, sent: 0, noTokens: true };
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      batchSize: 10,
      concurrency: 1,
    });

    const summary = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_test",
      now: () => nowMs + 100,
    });
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(summary.retried, 1);
    assert.equal(attempt.status, 'pending');
    assert.equal(attempt.lastErrorCode, "no_tokens");
  } finally {
    ctx.cleanup();
  }
});

test("token registration reactivates a pending no-token attempt immediately", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const dedupeKey = "notification:late_token";
  const sends = [];

  try {
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: "student_late_token",
      notificationType: "ride_accepted",
      rideId: "ride_late_token",
      eventType: "ride.accepted",
      dedupeKey,
      notification: { title: "Driver accepted", body: "Your ride was accepted." },
      data: { rideId: "ride_late_token", type: "ride_accepted" },
      availableAt: nowMs,
      expiresAt: nowMs + 60_000,
      createdAt: nowMs,
    });

    const reconcile = createNotificationAttemptReconciler({
      fcmService: {
        async sendToUser() {
          return { ok: false, sent: 0, failed: 0, noTokens: true, transient: true };
        },
        async sendToTokens(input) {
          sends.push(input);
          return { ok: true, sent: input.tokens.length, failed: 0, transient: false };
        },
      },
      fcmTokens: ctx.stores.fcmTokens,
      baseBackoffMs: 1_000,
      random: () => 0,
    });
    await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_late_token",
      now: () => nowMs,
    });
    const waitingAttempt =
      await ctx.stores.workflow.notificationAttempts.getByDedupeKey(dedupeKey);
    assert.equal(waitingAttempt.status, "pending");
    assert.equal(waitingAttempt.lastErrorCode, "no_tokens");

    await ctx.stores.fcmTokens.upsertToken({
      uid: "student_late_token",
      token: "late_token",
      platform: "android",
      updatedAt: nowMs + 100,
    });
    const reactivated =
      await ctx.stores.workflow.notificationAttempts.reactivateRecipient({
        recipientId: "student_late_token",
        now: nowMs + 100,
      });
    const summary = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_late_token",
      now: () => nowMs + 100,
    });
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(reactivated.reactivatedCount, 1);
    assert.equal(summary.sent, 1);
    assert.equal(attempt.status, "sent");
    assert.deepEqual(sends[0].tokens, ["late_token"]);
  } finally {
    ctx.cleanup();
  }
});

test("notification attempts are never delivered after their event expiry", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const dedupeKey = "notification:expired";
  let sendCount = 0;

  try {
    await ctx.stores.fcmTokens.upsertToken({
      uid: "student_expired",
      token: "expired_token",
      platform: "android",
      updatedAt: nowMs,
    });
    await ctx.stores.workflow.notificationAttempts.enqueueAttempt({
      recipientId: "student_expired",
      notificationType: "scheduled_ride_status",
      rideId: "ride_expired",
      eventType: "scheduled.pickup_approaching_10m",
      dedupeKey,
      notification: { title: "Driver arriving", body: "Your driver is nearby." },
      data: { rideId: "ride_expired", type: "scheduled_ride_status" },
      availableAt: nowMs,
      expiresAt: nowMs + 50,
      createdAt: nowMs,
    });
    const reconcile = createNotificationAttemptReconciler({
      fcmService: {
        async sendToTokens() {
          sendCount += 1;
          return { ok: true, sent: 1, failed: 0, transient: false };
        },
      },
    });
    const summary = await reconcile({
      stores: ctx.stores,
      logger: createTestLogger(),
      workerId: "worker_expired",
      now: () => nowMs + 100,
    });
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      dedupeKey
    );

    assert.equal(summary.expired, 1);
    assert.equal(sendCount, 0);
    assert.equal(attempt.status, "expired");
  } finally {
    ctx.cleanup();
  }
});

test("ride accepted notification is durable and deduplicated per passenger", async () => {
  const ctx = createTempSqliteStores();
  const nowMs = 1_780_900_000_000;
  const input = {
    logger: createTestLogger(),
    studentId: "student_accepted",
    rideId: "ride_accepted",
    driverId: "driver_accepted",
    notificationAttempts: ctx.stores.workflow.notificationAttempts,
    nowMs,
  };

  try {
    const first = await notifyStudentRideAccepted(input);
    const duplicate = await notifyStudentRideAccepted(input);
    const attempt = await ctx.stores.workflow.notificationAttempts.getByDedupeKey(
      "ride.accepted:ride_accepted:student:student_accepted"
    );

    assert.equal(first.ok, true);
    assert.equal(first.enqueued, true);
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.enqueued, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.maxAttempts, 20);
    assert.equal(attempt.expiresAt, nowMs + 4 * 60 * 60_000);
    assert.equal(attempt.android.notification.channelId, "ride_requests_v2");
    assert.equal(attempt.android.notification.priority, "high");
    assert.equal(attempt.android.notification.sound, "ride_request_alert");
    assert.equal(attempt.android.notification.defaultVibrateTimings, true);
  } finally {
    ctx.cleanup();
  }
});

test("ride accepted fallback remains high urgency without the durable store", async () => {
  const sent = [];
  const result = await notifyStudentRideAccepted({
    logger: createTestLogger(),
    studentId: "student_accepted_fallback",
    rideId: "ride_accepted_fallback",
    async sendToUserForImmediateAttempt(payload) {
      sent.push(payload);
      return { ok: true, sent: 1 };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].android.notification.channelId, "ride_requests_v2");
  assert.equal(sent[0].android.notification.priority, "high");
  assert.equal(sent[0].android.notification.sound, "ride_request_alert");
  assert.equal(sent[0].android.notification.defaultVibrateTimings, true);
});

test("retryDelayMs applies exponential backoff with jitter cap", () => {
  assert.equal(
    retryDelayMs({
      attemptCount: 1,
      baseBackoffMs: 1_000,
      maxBackoffMs: 60_000,
      random: () => 0,
    }),
    1_000
  );
  assert.equal(
    retryDelayMs({
      attemptCount: 4,
      baseBackoffMs: 1_000,
      maxBackoffMs: 60_000,
      random: () => 0.5,
    }),
    10_000
  );
  assert.equal(
    retryDelayMs({
      attemptCount: 20,
      baseBackoffMs: 1_000,
      maxBackoffMs: 60_000,
      random: () => 1,
    }),
    60_000
  );
});
