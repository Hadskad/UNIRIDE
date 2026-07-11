enum RecoveryReason {
  appResume,
  reconnect,
  notification,
  coldStart,
  staleTimeout,
  authRefresh,
  manualRefresh,
  workerLagSuspicion,
}

extension RecoveryReasonX on RecoveryReason {
  String get label => switch (this) {
    RecoveryReason.appResume => 'app_resume',
    RecoveryReason.reconnect => 'reconnect',
    RecoveryReason.notification => 'notification',
    RecoveryReason.coldStart => 'cold_start',
    RecoveryReason.staleTimeout => 'stale_timeout',
    RecoveryReason.authRefresh => 'auth_refresh',
    RecoveryReason.manualRefresh => 'manual_refresh',
    RecoveryReason.workerLagSuspicion => 'worker_lag_suspicion',
  };
}
