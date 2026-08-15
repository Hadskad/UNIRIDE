import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';

String friendlyAuthError(Object error) {
  if (error is FirebaseFunctionsException) {
    return switch (error.code) {
      'unauthenticated' => 'Please sign in and try again.',
      'permission-denied' =>
        'This account is not allowed to perform that action.',
      'resource-exhausted' => 'Too many attempts. Try again later.',
      'unavailable' || 'deadline-exceeded' =>
        'The service is temporarily unavailable. Please try again.',
      _ => error.message ?? 'The account request could not be completed.',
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
      'network-request-failed' =>
        'Network error. Check your internet connection.',
      'invalid-verification-code' => 'Invalid SMS code. Try again.',
      'invalid-verification-id' => 'Verification expired. Resend the code.',
      'session-expired' => 'Verification expired. Resend the code.',
      _ => error.message ?? 'Authentication failed ($code).',
    };
  }
  return 'Authentication failed. Please try again.';
}
