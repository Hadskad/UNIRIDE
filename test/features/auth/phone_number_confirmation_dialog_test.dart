import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/phone_number_confirmation_dialog.dart';

void main() {
  testWidgets(
    'confirmation emphasizes the normalized phone and returns the choice',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(320, 568));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      bool? result;

      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(
              size: Size(320, 568),
              textScaler: TextScaler.linear(1.3),
            ),
            child: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: FilledButton(
                    onPressed: () async {
                      result = await showPhoneNumberConfirmationDialog(
                        context: context,
                        phoneNumber: '+2348012345678',
                      );
                    },
                    child: const Text('Open'),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();

      expect(find.text('Is this phone number correct?'), findsOneWidget);
      expect(find.text('+2348012345678'), findsOneWidget);
      final number = tester.widget<Text>(
        find.byKey(const ValueKey('phone-confirmation-number')),
      );
      expect(number.style?.fontWeight, FontWeight.w800);
      expect(find.text('Edit number'), findsOneWidget);
      expect(find.text('Yes, continue'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.tap(find.text('Edit number'));
      await tester.pumpAndSettle();
      expect(result, isFalse);

      await tester.tap(find.text('Open'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Yes, continue'));
      await tester.pumpAndSettle();
      expect(result, isTrue);
    },
  );

  test('User and Driver confirm before starting signup preparation', () {
    for (final entry in const {
      'lib/features/auth/user_phone_auth_screen.dart': 'beginUserPhoneSignup',
      'lib/features/auth/driver_phone_auth_screen.dart':
          'beginDriverPhoneSignup',
    }.entries) {
      final source = File(entry.key).readAsStringSync();
      final submitStart = source.indexOf('Future<void> _submit()');
      final confirmation = source.indexOf(
        'showPhoneNumberConfirmationDialog',
        submitStart,
      );
      final preparation = source.indexOf(entry.value, submitStart);

      expect(submitStart, greaterThanOrEqualTo(0), reason: entry.key);
      expect(confirmation, greaterThan(submitStart), reason: entry.key);
      expect(preparation, greaterThan(confirmation), reason: entry.key);
    }
  });
}
