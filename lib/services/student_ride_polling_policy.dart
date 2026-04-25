import '../models/ride_request.dart';

class StudentRidePollingPolicy {
  static const Duration freshnessWindow = Duration(seconds: 12);

  static bool isTerminalStatus(String status) {
    return status == RideRequest.statusCompleted ||
        status == RideRequest.statusCancelled;
  }

  static Duration nextDelay({
    required RideRequest? request,
    required DateTime now,
    required DateTime? unchangedSince,
  }) {
    if (request == null || !request.synced) {
      return const Duration(seconds: 10);
    }

    final effectiveUnchangedSince =
        unchangedSince ?? fallbackStatusChangedAt(request, now);
    final unchangedFor = now.difference(effectiveUnchangedSince);

    switch (request.status) {
      case RideRequest.statusWaiting:
        if (unchangedFor < const Duration(minutes: 2)) {
          return const Duration(seconds: 10);
        }
        if (unchangedFor < const Duration(minutes: 3)) {
          return const Duration(seconds: 15);
        }
        return const Duration(seconds: 30);
      case RideRequest.statusAccepted:
      case RideRequest.statusArriving:
      case RideRequest.statusPickedUp:
      case RideRequest.statusInProgress:
        if (unchangedFor < const Duration(minutes: 1)) {
          return const Duration(seconds: 10);
        }
        return const Duration(seconds: 15);
      default:
        return const Duration(seconds: 15);
    }
  }

  static DateTime fallbackStatusChangedAt(RideRequest request, DateTime now) {
    if (request.status == RideRequest.statusWaiting) {
      return request.createdAt.isAfter(now) ? now : request.createdAt;
    }

    // When the app opens directly into a non-waiting ride, we do not have a
    // durable local timestamp for when that remote status transition happened.
    // Defaulting to now preserves responsiveness and avoids under-polling.
    return now;
  }
}
