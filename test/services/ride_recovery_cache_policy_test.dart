import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/models/realtime/recovery_reason.dart';
import 'package:uniride/services/ride_recovery_cache_policy.dart';

void main() {
  group('RideRecoveryCachePolicy', () {
    test('uses a five second automatic recovery freshness window', () {
      expect(
        RideRecoveryCachePolicy.automaticRecoveryFreshnessWindow,
        const Duration(seconds: 5),
      );
    });

    test('allows low-priority automatic recoveries to use fresh cache', () {
      for (final reason in const [
        RecoveryReason.appResume,
        RecoveryReason.reconnect,
        RecoveryReason.coldStart,
        RecoveryReason.authRefresh,
      ]) {
        expect(
          RideRecoveryCachePolicy.shouldUseCachedStudentSnapshot(
            reason: reason,
            hasCachedRide: true,
            refreshedRecently: true,
          ),
          isTrue,
          reason: reason.label,
        );
      }
    });

    test('forces backend fetch for high-priority recovery reasons', () {
      for (final reason in const [
        RecoveryReason.manualRefresh,
        RecoveryReason.notification,
        RecoveryReason.staleTimeout,
        RecoveryReason.workerLagSuspicion,
      ]) {
        expect(
          RideRecoveryCachePolicy.shouldUseCachedStudentSnapshot(
            reason: reason,
            hasCachedRide: true,
            refreshedRecently: true,
          ),
          isFalse,
          reason: reason.label,
        );
      }
    });

    test('does not use cache without a cached ride or recent refresh', () {
      expect(
        RideRecoveryCachePolicy.shouldUseCachedStudentSnapshot(
          reason: RecoveryReason.coldStart,
          hasCachedRide: false,
          refreshedRecently: true,
        ),
        isFalse,
      );
      expect(
        RideRecoveryCachePolicy.shouldUseCachedStudentSnapshot(
          reason: RecoveryReason.coldStart,
          hasCachedRide: true,
          refreshedRecently: false,
        ),
        isFalse,
      );
    });
  });
}
