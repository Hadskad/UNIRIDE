import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/auth/auth_service.dart';
import 'package:uniride/features/auth/email_password_auth_screen.dart';
import 'package:uniride/features/auth/email_profile_setup_screen.dart';
import 'package:uniride/features/auth/email_verification_screen.dart';
import 'package:uniride/features/auth/login_screen.dart';
import 'package:uniride/features/auth/phone_role_selection_screen.dart';

class _FakeAuthService implements AuthService {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeUser implements User {
  @override
  String get uid => 'test-email-uid';

  @override
  String? get email => 'person@example.com';

  @override
  String? get displayName => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets(
    'email signup is primary and phone remains reachable for either role',
    (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(home: LoginScreen(authService: _FakeAuthService())),
      );
      await tester.pumpAndSettle();
      expect(find.text('Create account with email'), findsOneWidget);
      expect(
        find.text('Use phone instead — sign in or sign up'),
        findsOneWidget,
      );

      await tester.tap(find.text('Driver'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Create account with email'));
      await tester.pumpAndSettle();
      expect(find.byType(EmailPasswordAuthScreen), findsOneWidget);
      expect(find.text('Create driver account'), findsOneWidget);
      await tester.tap(find.byTooltip('Close'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Use phone instead — sign in or sign up'));
      await tester.pumpAndSettle();
      expect(find.byType(PhoneRoleSelectionScreen), findsOneWidget);
      expect(find.text('Choose account type'), findsOneWidget);
    },
  );

  testWidgets('new email screens fit compact phones and allow scrolling', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      'email_signup_role:test-email-uid': 'driver',
    });
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final auth = _FakeAuthService();
    final user = _FakeUser();

    Future<void> checkScreen(Widget screen, String primaryAction) async {
      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(textScaler: TextScaler.linear(1.25)),
            child: screen,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.text(primaryAction));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    }

    await checkScreen(
      EmailPasswordAuthScreen(
        authService: auth,
        accountType: PhoneAccountType.driver,
        initiallySignUp: true,
      ),
      'Create account',
    );
    await checkScreen(
      EmailVerificationScreen(authService: auth, user: user),
      'I verified my email',
    );
    await checkScreen(
      EmailProfileSetupScreen(authService: auth, user: user),
      'Finish setup',
    );
    expect(find.text('Vehicle plate number'), findsOneWidget);
  });
}
