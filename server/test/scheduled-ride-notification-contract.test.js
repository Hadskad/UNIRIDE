const test = require("node:test");
const assert = require("node:assert/strict");

const {
  HIGH_URGENCY_ANDROID_CHANNEL_ID,
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  buildScheduledRideNotificationPayload,
  getScheduledRideNotificationSpec,
  isHighUrgencyScheduledRideNotification,
  scheduledRideNotificationAndroidChannelId,
  scheduledRideNotificationAndroidTag,
  scheduledRideNotificationDedupeKey,
} = require("../services/scheduledRideNotificationContract");

test("scheduled notification contract builds persistent status-screen payloads", () => {
  const payload = buildScheduledRideNotificationPayload({
    rideId: "ride_123",
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    scheduledDepartureAt: 1_780_548_000_000,
  });

  assert.deepEqual(payload, {
    rideId: "ride_123",
    type: "scheduled_ride_status",
    route: "ScheduledRideStatusScreen",
    status: "pickup_approaching_10m",
    studentStatusDetail: "pickup_approaching_10m",
    scheduledEvent: "scheduled.pickup_approaching_10m",
    graceWindowEndsAt: "",
    scheduledDepartureAt: "1780548000000",
  });
  assert.equal(
    scheduledRideNotificationDedupeKey({
      rideId: "ride_123",
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    }),
    "ride.scheduled.pickup_approaching_10m:ride_123"
  );
  assert.equal(
    scheduledRideNotificationAndroidTag({
      rideId: "ride_123",
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    }),
    "ride_update_ride_123_scheduled_pickup_approaching_10m"
  );
});

test("scheduled notification contract owns short user-facing copy", () => {
  assert.equal(
    getScheduledRideNotificationSpec(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
      { reminderLeadMinutes: 30 }
    )?.title,
    "Pickup is in 30 minutes"
  );
  assert.equal(
    getScheduledRideNotificationSpec(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
      { reminderLeadMinutes: 5 }
    )?.title,
    "Pickup is in 5 minutes"
  );
  assert.equal(
    getScheduledRideNotificationSpec(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
      { reminderLeadMinutes: 1 }
    )?.title,
    "Pickup is in 1 minute"
  );
  assert.equal(
    getScheduledRideNotificationSpec(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED
    )?.notificationPriority,
    "high"
  );
  assert.equal(
    getScheduledRideNotificationSpec(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED
    )?.body,
    "We couldn't find a driver yet. Check your ride status for next steps."
  );
  assert.equal(
    isHighUrgencyScheduledRideNotification(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED
    ),
    true
  );
  assert.equal(
    scheduledRideNotificationAndroidChannelId(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED
    ),
    "ride_requests_v2"
  );
  assert.equal(
    scheduledRideNotificationAndroidChannelId(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED
    ),
    "ride_updates_v2"
  );
});

test("early reminder payload preserves its compatibility event and carries actual timing", () => {
  const payload = buildScheduledRideNotificationPayload({
    rideId: "ride_t30",
    eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
    scheduledDepartureAt: 1_780_548_000_000,
    reminderLeadMinutes: 30,
    notificationExpiresAt: 1_780_547_400_000,
  });

  assert.equal(payload.scheduledEvent, "scheduled.pickup_approaching_20m");
  assert.equal(payload.reminderLeadMinutes, "30");
  assert.equal(payload.notificationExpiresAt, "1780547400000");
});

test("every interruptive scheduled event uses the high-urgency Android channel", () => {
  const interruptiveEvents = [
    SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_20M,
    SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    SCHEDULED_RIDE_NOTIFICATION_EVENTS.MATCHING_FAILED,
    SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNMENT_FAILED,
  ];

  for (const eventType of interruptiveEvents) {
    assert.equal(isHighUrgencyScheduledRideNotification(eventType), true);
    assert.equal(
      scheduledRideNotificationAndroidChannelId(eventType),
      HIGH_URGENCY_ANDROID_CHANNEL_ID
    );
    assert.equal(getScheduledRideNotificationSpec(eventType)?.notificationPriority, "high");
  }
});
