import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';

const bool exposesRawAuthDiagnostics =
    String.fromEnvironment('APP_ENV') == 'staging';

String emailAuthErrorForDisplay(Object error, {StackTrace? stackTrace}) {
  if (exposesRawAuthDiagnostics) {
    return authErrorForDisplay(error, stackTrace: stackTrace);
  }
  if (error is FirebaseAuthException) {
    return switch (_canonicalFirebaseCode(error.code)) {
      'invalid-email' => 'Enter a valid email address.',
      'email-already-in-use' =>
        'Could not create an account with these details. If you have an account, sign in or reset your password.',
      'invalid-credential' ||
      'invalid-login-credentials' ||
      'user-not-found' ||
      'wrong-password' ||
      'invalid-password' => 'Email or password is incorrect. Please try again.',
      'weak-password' => 'Choose a stronger password.',
      'too-many-requests' => 'Too many attempts. Try again later.',
      'missing-email' => 'Enter your email address.',
      'missing-password' => 'Enter your password.',
      _ => friendlyAuthError(error),
    };
  }
  if (error is FirebaseFunctionsException) {
    return switch (_canonicalFirebaseCode(error.code)) {
      'already-exists' =>
        'These account details are already in use. Check the contact number or plate and try again.',
      'failed-precondition' =>
        'This account needs support to finish setup. Please contact support.',
      _ => friendlyAuthError(error),
    };
  }
  return friendlyAuthError(error);
}

String authErrorForDisplay(Object error, {StackTrace? stackTrace}) {
  if (!exposesRawAuthDiagnostics) return friendlyAuthError(error);

  final lines = <String>[error.runtimeType.toString()];
  if (error is FirebaseAuthException) {
    lines.add('plugin: ${error.plugin}');
    lines.add('code: ${error.code}');
    lines.add('message: ${error.message ?? '<null>'}');
  } else if (error is FirebaseFunctionsException) {
    lines.add('plugin: ${error.plugin}');
    lines.add('code: ${error.code}');
    lines.add('message: ${error.message ?? '<null>'}');
    lines.add('details: ${error.details ?? '<null>'}');
  }
  lines.add('raw: $error');
  if (stackTrace != null) lines.add('stackTrace:\n$stackTrace');
  return lines.join('\n');
}

String friendlyAuthError(Object error) {
  if (error is FirebaseFunctionsException) {
    return switch (_canonicalFirebaseCode(error.code)) {
      'unauthenticated' => 'Please sign in and try again.',
      'permission-denied' =>
        'This account is not allowed to perform that action.',
      'invalid-argument' => 'Check the information you entered and try again.',
      'resource-exhausted' => 'Too many attempts. Try again later.',
      'already-exists' =>
        'This phone number is already associated with an account. Sign in instead.',
      'cancelled' => 'The request was cancelled. Please try again.',
      'aborted' => 'The request was interrupted. Please try again.',
      'unavailable' || 'deadline-exceeded' =>
        'The service is temporarily unavailable. Please try again.',
      'failed-precondition' =>
        'This request cannot be completed in the account’s current state. Please restart the flow.',
      'not-found' => 'The requested account information could not be found.',
      'internal' ||
      'unknown' ||
      'data-loss' ||
      'unimplemented' ||
      'out-of-range' =>
        'The authentication service encountered a problem. Please try again.',
      _ =>
        'The authentication service could not complete the request. Please try again.',
    };
  }
  if (error is FirebaseAuthException) {
    final code = _canonicalFirebaseCode(error.code);
    return switch (code) {
      'invalid-email' ||
      'invalid-credential' ||
      'invalid-login-credentials' ||
      'user-not-found' ||
      'wrong-password' ||
      'invalid-password' =>
        'Phone number or password is incorrect. Please try again.',
      'user-disabled' => 'This account has been disabled.',
      'email-already-in-use' =>
        'An account already exists for this phone number. Sign in instead.',
      'weak-password' => 'Password is too weak.',
      'missing-email' ||
      'missing-password' => 'Enter your phone number and password to continue.',
      'too-many-requests' => 'Too many attempts. Try again later.',
      'quota-exceeded' =>
        'SMS verification is temporarily unavailable. Please try again later.',
      'network-request-failed' || 'web-network-request-failed' || 'timeout' =>
        'Unable to reach the sign-in service. Check your connection and try again.',
      'internal-error' || 'web-internal-error' =>
        'The sign-in service could not complete the request. Check your connection and try again.',
      'operation-not-allowed' ||
      'invalid-api-key' ||
      'project-not-found' ||
      'api-not-available' ||
      'app-deleted' =>
        'Sign-in is temporarily unavailable. Please update the app or contact support.',
      'invalid-user-token' || 'user-token-expired' || 'user-mismatch' =>
        'Your session is no longer valid. Please sign in again.',
      'account-exists-with-different-credential' =>
        'This account uses a different sign-in method. Contact support for help.',
      'invalid-verification-code' => 'Invalid SMS code. Try again.',
      'invalid-verification-id' => 'Verification expired. Resend the code.',
      'session-expired' => 'Verification expired. Resend the code.',
      'captcha-check-failed' ||
      'missing-app-credential' ||
      'invalid-app-credential' ||
      'app-not-authorized' =>
        'Phone verification could not confirm this app. Please try again.',
      'credential-already-in-use' =>
        'This phone number is already attached to another account. Sign in instead or contact support.',
      'provider-already-linked' =>
        'A phone number is already linked to this account.',
      'requires-recent-login' =>
        'For your security, sign in again before changing your password.',
      'web-context-cancelled' ||
      'popup-closed-by-user' ||
      'cancelled-popup-request' => 'Sign-in was cancelled. Please try again.',
      _ => 'Authentication could not be completed. Please try again.',
    };
  }
  if (error is UnsupportedError) {
    return error.message ?? 'This authentication flow is not supported.';
  }
  if (error is StateError) return error.message;
  return 'Authentication failed. Please try again.';
}

String _canonicalFirebaseCode(String code) {
  final normalized = code.trim().toLowerCase().replaceAll('_', '-');
  final separator = normalized.lastIndexOf('/');
  return separator < 0 ? normalized : normalized.substring(separator + 1);
}
