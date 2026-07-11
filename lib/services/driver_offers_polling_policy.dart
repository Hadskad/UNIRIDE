class DriverOffersPollingPolicy {
  static const Duration fastInterval = Duration(seconds: 15);
  static const Duration mediumInterval = Duration(seconds: 30);
  static const Duration slowInterval = Duration(seconds: 60);
  static const Duration maxJitter = Duration(seconds: 3);
  static const double movementRefreshMeters = 150;

  static Duration nextDelayForEmptyStreak(int emptyResponseStreak) {
    if (emptyResponseStreak >= 10) {
      return slowInterval;
    }
    if (emptyResponseStreak >= 5) {
      return mediumInterval;
    }
    return fastInterval;
  }
}
