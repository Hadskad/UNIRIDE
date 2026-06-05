import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/widgets/shared_scheduled_ride_onboarding_dialog.dart';

void main() {
  testWidgets('shared scheduled ride onboarding completes from final CTA', (
    tester,
  ) async {
    bool? completed;

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              completed = await SharedScheduledRideOnboardingDialog.show(
                context,
              );
            },
            child: const Text('Open'),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('1 of 6'), findsOneWidget);
    expect(find.text('Schedule before\nlecture rush'), findsOneWidget);

    for (var i = 0; i < 5; i += 1) {
      await tester.tap(find.text('Next'));
      await tester.pumpAndSettle();
    }

    expect(find.text('6 of 6'), findsOneWidget);
    expect(find.text('Start Scheduling'), findsOneWidget);

    await tester.tap(find.text('Start Scheduling'));
    await tester.pumpAndSettle();

    expect(completed, isTrue);
  });

  testWidgets('shared scheduled ride onboarding close cancels continuation', (
    tester,
  ) async {
    bool? completed;

    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              completed = await SharedScheduledRideOnboardingDialog.show(
                context,
              );
            },
            child: const Text('Open'),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Close'));
    await tester.pumpAndSettle();

    expect(completed, isFalse);
  });
}
