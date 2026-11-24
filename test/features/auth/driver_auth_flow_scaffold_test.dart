import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/driver_auth_flow_scaffold.dart';

void main() {
  testWidgets('Driver auth panel remains usable on a compact scaled screen', (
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
        home: DriverAuthFlowScaffold(
          icon: Icons.sms_outlined,
          stepLabel: 'STEP 2 OF 2',
          title: 'Verify your phone number',
          subtitle: 'Enter the six-digit code sent to your phone.',
          footer: const Text('Never share your verification code.'),
          child: Column(
            children: [
              const TextField(
                decoration: InputDecoration(labelText: 'Verification code'),
              ),
              const SizedBox(height: 16),
              FilledButton(
                onPressed: () {},
                child: const Text('Verify & continue'),
              ),
            ],
          ),
        ),
      ),
    );

    expect(find.text('Verify your phone number'), findsOneWidget);
    expect(find.text('STEP 2 OF 2'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('Verify & continue'),
      120,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Verify & continue'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
