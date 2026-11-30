import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/support/support_icon_button.dart';

void main() {
  testWidgets('support opens the configured WhatsApp chat with the user name', (
    tester,
  ) async {
    Uri? launchedUri;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SupportIconButton(
            userName: '  Ada   Student  ',
            launcher: (uri) async {
              launchedUri = uri;
              return true;
            },
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('Contact support on WhatsApp'));
    await tester.pump();

    expect(launchedUri?.host, 'wa.me');
    expect(launchedUri?.path, '/2349167193299');
    expect(
      launchedUri?.queryParameters['text'],
      'Hello, My name is Ada Student I have an issue: ',
    );
  });

  testWidgets('support reports when WhatsApp cannot be opened', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SupportIconButton(
            userName: 'Ada Student',
            launcher: (_) async => false,
          ),
        ),
      ),
    );

    await tester.tap(find.byTooltip('Contact support on WhatsApp'));
    await tester.pump();

    expect(
      find.text('Could not open WhatsApp. Please try again.'),
      findsOneWidget,
    );
  });
}
