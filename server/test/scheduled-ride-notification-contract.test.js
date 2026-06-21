const test = require("node:test");
const assert = require("node:assert/strict");

const {
  SCHEDULED_RIDE_NOTIFICATION_EVENTS,
  buildScheduledRideNotificationPayload,
  getScheduledRideNotificationSpec,
  isHighUrgencyScheduledRideNotification,
  isScheduledRideNotificationCurrent,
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
    "ride_updates_urgent_v2"
  );
  assert.equal(
    scheduledRideNotificationAndroidChannelId(
      SCHEDULED_RIDE_NOTIFICATION_EVENTS.COMPLETED
    ),
    "ride_updates_v2"
  );
});

test("scheduled notification current-state guard rejects stale lifecycle events", () => {
  assert.equal(
    isScheduledRideNotificationCurrent({
      ride: {
        scheduleType: "scheduled",
        status: "accepted",
        studentStatusDetail: "pickup_approaching_10m",
      },
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    }),
    true
  );

  assert.equal(
    isScheduledRideNotificationCurrent({
      ride: {
        scheduleType: "scheduled",
        status: "accepted",
        studentStatusDetail: "grace_window",
      },
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.PICKUP_APPROACHING_10M,
    }),
    false
  );

  assert.equal(
    isScheduledRideNotificationCurrent({
      ride: {
        scheduleType: "scheduled",
        status: "accepted",
        studentStatusDetail: null,
      },
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    }),
    true
  );

  assert.equal(
    isScheduledRideNotificationCurrent({
      ride: {
        scheduleType: "scheduled",
        status: "accepted",
        studentStatusDetail: "pickup_approaching_20m",
      },
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    }),
    false
  );

  assert.equal(
    isScheduledRideNotificationCurrent({
      ride: {
        scheduleType: "scheduled",
        status: "completed",
        studentStatusDetail: "ride_completed",
      },
      eventType: SCHEDULED_RIDE_NOTIFICATION_EVENTS.DRIVER_ASSIGNED,
    }),
    false
  );
});
