import 'dart:async';
import 'dart:io';

class UserFacingMessages {
  static const String sharedRideMatchingBusy =
      'Shared ride matching is busy. We will keep retrying shortly.';

  static const String noInternet =
      'No internet connection. Check your data/Wi‑Fi and try again.';

  static const String backendUnavailable =
      'Cannot reach the server right now. Please try again in a moment.';

  static const String rideRequestQueued =
      'Your request was saved and will be sent when you’re back online.';

  static const String rideRequestSendFailed =
      'Could not send your request right now. We’ll keep trying in the background.';

  static const String locationPermissionDenied =
      'Location permission denied. Enable it to use driver mode.';

  static const String locationServicesDisabled =
      'Location services are off. Turn on location to use driver mode.';

  static const String locationBackgroundLimited =
      'Background location is not allowed yet. Allow "All the time" access to keep driver mode live when the app is minimized.';

  static const String locationAuthExpired =
      'Your session expired, so live driver location is paused. Sign in again to go live.';

  static const String locationPostingDelayed =
      'Location found, but the server cannot be reached. Riders may stop seeing you soon.';

  static const String mapMissing =
      'Offline map file is missing. Please reinstall the app or contact support.';

  static const String syncPending =
      'Sync pending. Changes will upload when the network is available.';

  static String forNetworkException(Object error) {
    if (error is StateError) {
      return 'Service is not available on this build. Please update the app.';
    }
    if (error is TimeoutException) {
      return 'Server is taking too long to respond. Please try again.';
    }
    if (error is SocketException) {
      return backendUnavailable;
    }
    if (error is HttpException) {
      return backendUnavailable;
    }
    return 'Something went wrong. Please try again.';
  }
}
