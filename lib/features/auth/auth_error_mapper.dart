import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';

const bool exposesRawAuthDiagnostics =
    String.fromEnvironment('APP_ENV') == 'staging';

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
    return switch (error.code) {
      'unauthenticated' => 'Please sign in and try again.',
      'permission-denied' =>
        'This account is not allowed to perform that action.',
      'resource-exhausted' => 'Too many attempts. Try again later.',
      'already-exists' =>
        'This phone number is already associated with an account. Sign in instead.',
      'unavailable' || 'deadline-exceeded' =>
        'The service is temporarily unavailable. Please try again.',
      _ => error.message ?? 'The account could not be completed.',
    };
  }
  if (error is FirebaseAuthException) {
    final code = error.code;
    return switch (code) {
      'invalid-email' => 'That email address is not valid.',
      'invalid-credential' =>
        'Sign-in details are incorrect. Please try again, or Create an account instead',
      'invalid-login-credentials' =>
        'Sign-in details are incorrect. Please try again, or Create an account instead',
      'user-disabled' => 'This account has been disabled.',
      'user-not-found' => 'No account found for that email.',
      'wrong-password' => 'Incorrect password.',
      'email-already-in-use' => 'That email is already in use.',
      'weak-password' => 'Password is too weak.',
      'operation-not-allowed' =>
        'This sign-in method is not enabled in Firebase.',
      'too-many-requests' => 'Too many attempts. Try again later.',
      'quota-exceeded' =>
        'SMS verification is temporarily unavailable. Please try again later.',
      'network-request-failed' =>
        'Network error. Check your internet connection.',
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
      _ => error.message ?? 'Authentication failed ($code).',
    };
  }
  if (error is UnsupportedError) {
    return error.message ?? 'This authentication flow is not supported.';
  }
  if (error is StateError) return error.message;
  return 'Authentication failed. Please try again.';
}
