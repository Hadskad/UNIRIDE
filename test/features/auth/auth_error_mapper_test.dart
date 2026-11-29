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
}
