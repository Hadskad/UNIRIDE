import '../models/realtime/recovery_reason.dart';

class RideRecoveryCachePolicy {
  const RideRecoveryCachePolicy._();

  static const Duration automaticRecoveryFreshnessWindow = Duration(seconds: 5);

  static bool shouldUseCachedStudentSnapshot({
    required RecoveryReason reason,
    required bool hasCachedRide,
    required bool refreshedRecently,
  }) {
    if (!hasCachedRide || !refreshedRecently) return false;

    return switch (reason) {
      RecoveryReason.manualRefresh ||
      RecoveryReason.notification ||
      RecoveryReason.staleTimeout ||
      RecoveryReason.workerLagSuspicion => false,
      RecoveryReason.appResume ||
      RecoveryReason.reconnect ||
      RecoveryReason.coldStart ||
      RecoveryReason.authRefresh => true,
    };
  }
}
