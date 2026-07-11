import '../models/ride_request.dart';

enum StudentRideSurface { waiting, matched, scheduledStatus }

bool isLegacyStudentWaitingStatus(String status) {
  final normalized = status.trim().toLowerCase();
  return normalized == RideRequest.statusWaiting ||
      normalized == RideRequest.statusWaitingForMatch ||
      normalized == RideRequest.statusScheduledConfirmed ||
      normalized == RideRequest.statusScheduledDispatching;
}

bool isStudentTerminalStatus(String status) {
  final normalized = status.trim().toLowerCase();
  return normalized == RideRequest.statusCompleted ||
      normalized == RideRequest.statusCancelled ||
      normalized == RideRequest.statusMissed;
}

bool isScheduledStudentStatus(String status) {
  final normalized = status.trim().toLowerCase();
  return normalized == RideRequest.statusWaitingForMatch ||
      normalized == RideRequest.statusScheduledConfirmed ||
      normalized == RideRequest.statusScheduledDispatching ||
      normalized == RideRequest.statusWaiting ||
      normalized == RideRequest.statusAccepted ||
      normalized == RideRequest.statusArriving ||
      normalized == RideRequest.statusPickedUp ||
      normalized == RideRequest.statusInProgress ||
      normalized == RideRequest.statusCompleted ||
      normalized == RideRequest.statusCancelled ||
      normalized == RideRequest.statusMissed;
}

bool shouldUseScheduledRideStatusScreen(RideRequest request) {
  return request.isScheduled && isScheduledStudentStatus(request.status);
}

StudentRideSurface resolveStudentRideSurface(RideRequest request) {
  if (shouldUseScheduledRideStatusScreen(request)) {
    return StudentRideSurface.scheduledStatus;
  }
  if (isLegacyStudentWaitingStatus(request.status)) {
    return StudentRideSurface.waiting;
  }
  return StudentRideSurface.matched;
}
