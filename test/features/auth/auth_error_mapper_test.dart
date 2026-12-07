import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_error_mapper.dart';

void main() {
  test('auth error display follows the compile-time environment boundary', () {
    final error = FirebaseAuthException(
      code: 'app-not-authorized',
      message: 'The app is not authorized for Firebase Authentication.',
    );

    final display = authErrorForDisplay(error);
    if (exposesRawAuthDiagnostics) {
      expect(display, contains('FirebaseAuthException'));
      expect(display, contains('plugin: firebase_auth'));
      expect(display, contains('code: app-not-authorized'));
      expect(
        display,
        contains('The app is not authorized for Firebase Authentication.'),
      );
      expect(display, contains('raw:'));
    } else {
      expect(
        display,
        'Phone verification could not confirm this app. Please try again.',
      );
      expect(display, isNot(contains('app-not-authorized')));
    }
  });

  test('friendly production mapping never includes raw exception metadata', () {
    final error = FirebaseAuthException(
      code: 'app-not-authorized',
      message: 'Sensitive native diagnostic.',
    );

    final display = friendlyAuthError(error);

    expect(
      display,
      'Phone verification could not confirm this app. Please try again.',
    );
    expect(display, isNot(contains('app-not-authorized')));
    expect(display, isNot(contains('Sensitive native diagnostic')));
  });

  test('existing phone conflicts have a stable sign-in instruction', () {
    final error = FirebaseFunctionsException(
      code: 'already-exists',
      message: 'Backend-specific conflict text.',
      details: const {'reason': 'PHONE_ACCOUNT_CONFLICT'},
    );

    expect(
      friendlyAuthError(error),
      'This phone number is already associated with an account. Sign in instead.',
    );
  });

  test('internal Firebase Auth transport details are never shown', () {
    final error = FirebaseAuthException(
      code: 'internal-error',
      message:
          'An internal error has occurred. [ Failed to connect to www.googleapis.com/172.217.114.4:443 ]',
    );

    final display = friendlyAuthError(error);

    expect(
      display,
      'The sign-in service could not complete the request. Check your connection and try again.',
    );
    expect(display, isNot(contains('googleapis.com')));
    expect(display, isNot(contains('172.217.114.4')));
    expect(display, isNot(contains('internal-error')));
  });

  test('Firebase Auth network variants have one safe actionable message', () {
    for (final code in [
      'network-request-failed',
      'auth/network-request-failed',
      'web-network-request-failed',
      'timeout',
    ]) {
      final error = FirebaseAuthException(
        code: code,
        message: 'Sensitive endpoint and native transport details.',
      );

      expect(
        friendlyAuthError(error),
        'Unable to reach the sign-in service. Check your connection and try again.',
        reason: code,
      );
    }
  });

  test('password sign-in failures do not disclose account existence', () {
    for (final code in [
      'invalid-email',
      'invalid-credential',
      'invalid-login-credentials',
      'user-not-found',
      'wrong-password',
      'invalid-password',
    ]) {
      expect(
        friendlyAuthError(
          FirebaseAuthException(
            code: code,
            message: 'Provider-specific credential details.',
          ),
        ),
        'Phone number or password is incorrect. Please try again.',
        reason: code,
      );
    }
  });

  test(
    'unknown Firebase Auth failures fail closed without provider metadata',
    () {
      final display = friendlyAuthError(
        FirebaseAuthException(
          code: 'future-provider-error',
          message:
              'driver-v1-secret-alias@project.firebaseapp.com via 10.0.0.1',
        ),
      );

      expect(
        display,
        'Authentication could not be completed. Please try again.',
      );
      expect(display, isNot(contains('future-provider-error')));
      expect(display, isNot(contains('driver-v1')));
      expect(display, isNot(contains('10.0.0.1')));
    },
  );

  test('callable internal and unknown failures never expose backend details', () {
    for (final code in ['internal', 'functions/internal', 'unknown']) {
      final display = friendlyAuthError(
        FirebaseFunctionsException(
          code: code,
          message: 'Secret backend failure at internal-host:443.',
          details: const {
            'internalAlias': 'student-v1-sensitive@project.firebaseapp.com',
          },
        ),
      );

      expect(
        display,
        'The authentication service encountered a problem. Please try again.',
        reason: code,
      );
      expect(display, isNot(contains('internal-host')));
      expect(display, isNot(contains('student-v1')));
    }

    final futureCodeDisplay = friendlyAuthError(
      FirebaseFunctionsException(
        code: 'future-backend-code',
        message: 'Raw callable response.',
        details: const {'debug': 'sensitive'},
      ),
    );
    expect(
      futureCodeDisplay,
      'The authentication service could not complete the request. Please try again.',
    );
    expect(futureCodeDisplay, isNot(contains('Raw callable response')));
    expect(futureCodeDisplay, isNot(contains('sensitive')));
  });
}
