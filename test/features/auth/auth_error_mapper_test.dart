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
}
