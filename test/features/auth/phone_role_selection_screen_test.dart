import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/phone_role_selection_screen.dart';

void main() {
  Future<void> pumpSelector(
    WidgetTester tester, {
    required Size size,
    required VoidCallback onUser,
    required VoidCallback onDriver,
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
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: PhoneRoleSelectionContent(
              onUserSelected: onUser,
              onDriverSelected: onDriver,
            ),
          ),
        ),
      ),
    );
  }

  testWidgets(
    'phone role choices stack and remain usable on a compact screen',
    (tester) async {
      var selected = '';
      await pumpSelector(
        tester,
        size: const Size(320, 640),
        onUser: () => selected = 'user',
        onDriver: () => selected = 'driver',
      );

      expect(find.text('User'), findsOneWidget);
      expect(find.text('Driver'), findsOneWidget);
      expect(
        tester.getCenter(find.text('User')).dy,
        lessThan(tester.getCenter(find.text('Driver')).dy),
      );
      await tester.tap(find.text('User'));
      expect(selected, 'user');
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
      onUser: () => selected = 'user',
      onDriver: () => selected = 'driver',
    );

    expect(
      tester.getCenter(find.text('User')).dy,
      tester.getCenter(find.text('Driver')).dy,
    );
    await tester.tap(find.text('Driver'));
    expect(selected, 'driver');
    expect(tester.takeException(), isNull);
  });
}
