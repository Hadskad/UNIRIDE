import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/local_notification_service.dart';

void main() {
  test('urgent scheduled events map to the urgent ride-updates channel', () {
    expect(
      isHighUrgencyScheduledRideEvent('scheduled.driver_assigned'),
      isTrue,
    );
    expect(
      scheduledRideUpdateChannelIdForEvent('scheduled.driver_assigned'),
      kUrgentRideUpdatesChannelId,
    );
    expect(
      scheduledRideUpdateChannelIdForEvent('scheduled.pickup_approaching_10m'),
      kUrgentRideUpdatesChannelId,
    );
  });

  test(
    'standard scheduled events stay on the standard ride-updates channel',
    () {
      expect(isHighUrgencyScheduledRideEvent('scheduled.completed'), isFalse);
      expect(
        scheduledRideUpdateChannelIdForEvent('scheduled.completed'),
        kRideUpdatesChannelId,
      );
      expect(
        scheduledRideUpdateChannelIdForEvent('scheduled.cancelled'),
        kRideUpdatesChannelId,
      );
    },
  );
}
