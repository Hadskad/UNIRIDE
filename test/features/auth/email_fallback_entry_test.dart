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
  testWidgets('standard phone shows both email actions and phone alternative', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(home: LoginScreen(authService: _FakeAuthService())),
    );
    await tester.pumpAndSettle();
    final phoneAction = find.widgetWithText(
      TextButton,
      'Use phone instead — sign in or sign up',
    );
    expect(find.text('Create account with email'), findsOneWidget);
    expect(find.text('Sign in with email'), findsOneWidget);
    expect(phoneAction, findsOneWidget);
    expect(tester.getBottomLeft(phoneAction).dy, lessThan(844));
    expect(tester.takeException(), isNull);
  });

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

      await tester.ensureVisible(
        find.byKey(const ValueKey('account-card-driver')),
      );
      await tester.tap(find.byKey(const ValueKey('account-card-driver')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('Create account with email'));
      await tester.tap(find.text('Create account with email'));
      await tester.pumpAndSettle();
      expect(find.byType(EmailPasswordAuthScreen), findsOneWidget);
      expect(find.text('Create Driver account'), findsOneWidget);
      await tester.tap(find.byTooltip('Close'));
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.text('Use phone instead — sign in or sign up'),
      );
      await tester.tap(find.text('Use phone instead — sign in or sign up'));
      await tester.pumpAndSettle();
      expect(find.byType(PhoneRoleSelectionScreen), findsOneWidget);
      expect(find.text('Choose account type'), findsOneWidget);
      expect(
        tester
            .widget<PhoneRoleSelectionContent>(
              find.byType(PhoneRoleSelectionContent),
            )
            .selected,
        PhoneAccountType.driver,
      );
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
      await tester.ensureVisible(
        find.widgetWithText(FilledButton, primaryAction),
      );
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

  testWidgets('spam guide opens full screen, shows every step, and closes', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(1.35)),
          child: child!,
        ),
        home: EmailVerificationScreen(
          authService: _FakeAuthService(),
          user: _FakeUser(),
        ),
      ),
    );
    await tester.ensureVisible(find.text('How to find the email in Gmail'));
    await tester.tap(find.text('How to find the email in Gmail'));
    await tester.pumpAndSettle();

    expect(find.text('Find your verification email'), findsOneWidget);
    expect(find.byType(Image), findsNWidgets(4));
    expect(find.byIcon(Icons.arrow_downward_rounded), findsNWidgets(3));
    await tester.ensureVisible(find.text('Back to verification'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.tap(find.text('Back to verification'));
    await tester.pumpAndSettle();
    expect(find.text('I verified my email'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('email entry and mode switch remain usable with large text', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final auth = _FakeAuthService();

    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(1.35)),
          child: child!,
        ),
        home: LoginScreen(authService: auth),
      ),
    );
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.ensureVisible(find.text('Create account with email'));
    await tester.tap(find.text('Create account with email'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.ensureVisible(find.text('Sign in'));
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Forgot password?'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
