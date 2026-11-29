import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uniride/features/auth/error_banner.dart';

void main() {
  testWidgets('auth errors use an explicit contrasting palette', (
    tester,
  ) async {
    const message = 'The verification code is invalid or expired.';

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          backgroundColor: Colors.white,
          body: AuthErrorBanner(message: message, onDismiss: () {}),
        ),
      ),
    );

    final text = tester.widget<Text>(find.text(message));
    expect(text.style?.color, AuthErrorBanner.foregroundColor);

    final banner = tester.widget<Container>(
      find
          .ancestor(of: find.text(message), matching: find.byType(Container))
          .first,
    );
    final decoration = banner.decoration! as BoxDecoration;
    expect(decoration.color, AuthErrorBanner.backgroundColor);
    expect(decoration.border?.top.color, AuthErrorBanner.borderColor);

    final errorIcon = tester.widget<Icon>(find.byIcon(Icons.error_outline));
    expect(errorIcon.color, AuthErrorBanner.iconColor);
  });
}
