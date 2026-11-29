import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/auth_service.dart';
import 'package:uniride/features/auth/phone_role_selection_screen.dart';

class _FakeAuthService implements AuthService {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  Future<void> pumpSelector(
    WidgetTester tester, {
    required Size size,
    required ValueChanged<PhoneAccountType> onSelected,
  }) async {
    tester.view.physicalSize = size;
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
        home: Scaffold(
          body: Padding(
            padding: const EdgeInsets.all(16),
            child: PhoneRoleSelectionContent(
              selected: PhoneAccountType.user,
              onSelected: onSelected,
            ),
          ),
        ),
      ),
    );
  }

  testWidgets('complete account selection screen is fixed and overflow-free', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 640);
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
        home: PhoneRoleSelectionScreen(authService: _FakeAuthService()),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(Scrollable), findsNothing);
    expect(find.text('Choose account type'), findsOneWidget);
    expect(find.byKey(const ValueKey('continue-account-selection')), findsOne);
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'phone role choices remain side by side and usable on a compact screen',
    (tester) async {
      var selected = '';
      await pumpSelector(
        tester,
        size: const Size(320, 640),
        onSelected: (value) => selected = value.name,
      );

      expect(find.text('User'), findsNWidgets(2));
      expect(find.text('Driver'), findsNWidgets(2));
      expect(
        tester.getCenter(find.byKey(const ValueKey('account-card-user'))).dy,
        tester.getCenter(find.byKey(const ValueKey('account-card-driver'))).dy,
      );
      expect(find.byType(Scrollable), findsNothing);
      await tester.tap(find.byKey(const ValueKey('account-card-driver')));
      expect(selected, 'driver');
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('phone role choices use the available tablet width', (
    tester,
  ) async {
    var selected = '';
    await pumpSelector(
      tester,
      size: const Size(800, 900),
      onSelected: (value) => selected = value.name,
    );

    expect(
      tester.getCenter(find.byKey(const ValueKey('account-card-user'))).dy,
      tester.getCenter(find.byKey(const ValueKey('account-card-driver'))).dy,
    );
    await tester.tap(find.byKey(const ValueKey('account-toggle-driver')));
    expect(selected, 'driver');
    expect(tester.takeException(), isNull);
  });
}
