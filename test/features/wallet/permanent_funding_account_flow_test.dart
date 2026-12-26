import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/wallet/permanent_funding_account_flow.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/permanent_funding_account_service.dart';

void main() {
  testWidgets('activation form is complete and responsive on a narrow device', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final service = PermanentFundingAccountService(apiBaseUri: null);
    addTearDown(service.dispose);

    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.notActivated,
              activationEnabled: true,
              prefillFullName: 'Ada Student',
              prefillEmail: 'ada@example.com',
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Activate Funding Account'), findsOneWidget);
    expect(find.text('Set up once. Transfer anytime.'), findsOneWidget);
    expect(find.text('Full name'), findsOneWidget);
    expect(find.text('Email address (optional)'), findsOneWidget);
    expect(find.text('NIN'), findsOneWidget);
    expect(find.text('NIN number'), findsOneWidget);
    expect(find.text('BVN'), findsNothing);
    expect(find.text('Create My Funding Account'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('activation can continue without a contact email', (
    tester,
  ) async {
    final service = _PendingActivationService();
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.notActivated,
              activationEnabled: true,
              prefillFullName: 'Phone User',
              prefillEmail: 'student-v1-secret@project.firebaseapp.com',
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    final continueWithoutEmail = find.text('Continue without email');
    await tester.ensureVisible(continueWithoutEmail);
    await tester.pumpAndSettle();
    await tester.tap(continueWithoutEmail);
    await tester.enterText(find.byType(TextFormField).at(2), '12345678901');
    final consent = find.byType(Checkbox);
    await tester.ensureVisible(consent);
    await tester.tap(consent);
    final submit = find.text('Create My Funding Account');
    await tester.ensureVisible(submit);
    await tester.tap(submit);
    await tester.pump();

    expect(service.submittedEmail, '');
    expect(find.text('Enter a valid email address.'), findsNothing);
  });

  testWidgets(
    'details prioritize one-tap account copying and supporting data',
    (tester) async {
      SharedPreferences.setMockInitialValues({});
      final storage = await LocalStorage.create();
      await tester.pumpWidget(
        Provider<LocalStorage>.value(
          value: storage,
          child: const MaterialApp(
            home: PermanentFundingAccountDetailsScreen(
              snapshot: PermanentFundingAccountSnapshot(
                status: PermanentFundingAccountStatus.active,
                fractionalRemainderKobo: 25,
                details: PermanentFundingAccountDetails(
                  accountNumber: '1234567890',
                  bankName: 'Wema Bank',
                  accountName: 'DIGICAMP / ADA STUDENT',
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pump();

      expect(find.text('1234567890'), findsOneWidget);
      expect(find.text('Wema Bank'), findsOneWidget);
      expect(find.text('DIGICAMP / ADA STUDENT'), findsOneWidget);
      expect(find.text('Copy Account Number'), findsOneWidget);
      expect(
        find.textContaining('25 kobo is safely carried forward'),
        findsOneWidget,
      );
      expect(find.text('Make your next deposit easier'), findsOneWidget);

      final copyButton = tester.widget<TextButton>(
        find.widgetWithText(TextButton, 'Copy Account Number'),
      );
      expect(copyButton.onPressed, isNotNull);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('submitting replaces the form with the generation state', (
    tester,
  ) async {
    final service = _PendingActivationService();
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.notActivated,
              activationEnabled: true,
              prefillFullName: 'Ada Student',
              prefillEmail: 'ada@example.com',
            ),
          ),
        ),
      ),
    );
    await tester.enterText(find.byType(TextFormField).at(2), '12345678901');
    final consent = find.byType(Checkbox);
    await tester.ensureVisible(consent);
    await tester.pumpAndSettle();
    await tester.tap(consent);
    final submit = find.text('Create My Funding Account');
    await tester.ensureVisible(submit);
    await tester.pumpAndSettle();
    await tester.tap(submit);
    await tester.pump();

    expect(service.submittedIdentityType, 'nin');
    expect(
      find.byKey(const ValueKey('permanent-account-generating')),
      findsOneWidget,
    );
    expect(find.text('Setting up your account'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('pending activation renders in-flow generation state', (
    tester,
  ) async {
    final service = PermanentFundingAccountService(apiBaseUri: null);
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.pending,
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(
      find.byKey(const ValueKey('permanent-account-generating')),
      findsOneWidget,
    );
    expect(find.text('Setting up your account'), findsOneWidget);
    expect(find.text('Checking account status…'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('background confirmation stops the blocking spinner', (
    tester,
  ) async {
    final service = PermanentFundingAccountService(apiBaseUri: null);
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.pending,
              phase: PermanentFundingAccountPhase.backgroundConfirmation,
              canLeave: true,
              message: 'We are still confirming your funding account.',
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(
      find.byKey(const ValueKey('permanent-account-background-confirmation')),
      findsOneWidget,
    );
    expect(find.text('Still confirming your account'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(find.text('Done'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('uncertain setup offers a same-request resume instead of review', (
    tester,
  ) async {
    final service = PermanentFundingAccountService(apiBaseUri: null);
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.actionRequired,
              activationEnabled: true,
              prefillFullName: 'Ada Student',
              prefillEmail: 'ada@example.com',
              message:
                  'We could not confirm whether Flutterwave completed setup. Re-enter your NIN to safely resume this request.',
              reasonCode: 'PFA_CONFIRMATION_UNAVAILABLE',
              userAction: PermanentFundingUserAction.reenterIdentity,
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('Resume your setup safely.'), findsOneWidget);
    expect(find.text('Resume Funding Account Setup'), findsOneWidget);
    expect(find.text('We’re reviewing your setup'), findsNothing);
    final fields = tester.widgetList<TextFormField>(find.byType(TextFormField));
    expect(fields.elementAt(0).enabled, isFalse);
    expect(fields.elementAt(1).enabled, isFalse);
    expect(fields.elementAt(2).enabled, isTrue);
  });

  testWidgets('manual review never presents a duplicate activation form', (
    tester,
  ) async {
    final service = PermanentFundingAccountService(apiBaseUri: null);
    addTearDown(service.dispose);
    await tester.pumpWidget(
      Provider<PermanentFundingAccountService>.value(
        value: service,
        child: const MaterialApp(
          home: ActivatePermanentFundingAccountScreen(
            initialSnapshot: PermanentFundingAccountSnapshot(
              status: PermanentFundingAccountStatus.pending,
              phase: PermanentFundingAccountPhase.manualReview,
              canLeave: true,
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(
      find.byKey(const ValueKey('permanent-account-manual-review')),
      findsOneWidget,
    );
    expect(find.text('Create My Funding Account'), findsNothing);
    expect(
      find.text('Do not submit another activation request.'),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });
}

class _PendingActivationService extends PermanentFundingAccountService {
  _PendingActivationService() : super(apiBaseUri: null);

  String? submittedIdentityType;
  String? submittedEmail;

  @override
  Future<PermanentFundingAccountSnapshot> activate({
    required String clientRequestId,
    required String fullName,
    required String email,
    required String identityType,
    required String identityNumber,
    required String consentVersion,
  }) {
    submittedIdentityType = identityType;
    submittedEmail = email;
    return Completer<PermanentFundingAccountSnapshot>().future;
  }
}
