import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/services/driver_offers_polling_policy.dart';

void main() {
  group('DriverOffersPollingPolicy', () {
    test('uses fast interval before five empty responses', () {
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(0),
        DriverOffersPollingPolicy.fastInterval,
      );
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(4),
        DriverOffersPollingPolicy.fastInterval,
      );
    });

    test('uses medium interval after five empty responses', () {
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(5),
        DriverOffersPollingPolicy.mediumInterval,
      );
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(9),
        DriverOffersPollingPolicy.mediumInterval,
      );
    });

    test('uses slow interval after ten empty responses', () {
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(10),
        DriverOffersPollingPolicy.slowInterval,
      );
      expect(
        DriverOffersPollingPolicy.nextDelayForEmptyStreak(20),
        DriverOffersPollingPolicy.slowInterval,
      );
    });
  });
}
