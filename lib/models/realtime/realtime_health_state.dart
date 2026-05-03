enum RealtimeHealthState {
  disconnected,
  connecting,
  connected,
  stale,
  degraded,
  recovering,
}

extension RealtimeHealthStateX on RealtimeHealthState {
  bool get isConnected => this == RealtimeHealthState.connected;

  bool get canTrustFreshDelivery =>
      this == RealtimeHealthState.connected || this == RealtimeHealthState.recovering;
}
