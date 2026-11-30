import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/app/uniride_bootstrap.dart';
import 'package:uniride/features/pay-receive/scan_to_pay/scan_to_pay_screen.dart';
import 'package:uniride/features/settings/settings_screen.dart';
import 'package:uniride/features/student/student_bottom_nav_bar.dart';
import 'package:uniride/features/student/student_home.dart';
import 'package:uniride/features/wallet/student_wallet_screen.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  test('student wallet surface compiles', () {
    expect(StudentHome, isNotNull);
    expect(UnirideBootstrap, isNotNull);
  });

  testWidgets('student home mounts only the wallet on its first frame', (
    tester,
  ) async {
    await tester.pumpWidget(
      Provider<WalletReadModelService>.value(
        value: WalletReadModelService(),
        child: const MaterialApp(home: StudentHome()),
      ),
    );

    expect(find.byType(StudentWalletScreen), findsOneWidget);
    expect(find.byType(ScanToPayScreen), findsNothing);
    expect(find.byType(SettingsScreen), findsNothing);
    expect(
      find.byKey(const ValueKey('student-home-support-button')),
      findsOneWidget,
    );
  });

  testWidgets('student navigation exposes only wallet destinations', (
    tester,
  ) async {
    StudentNavDestination? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          bottomNavigationBar: StudentBottomNavBar(
            current: StudentNavDestination.home,
            onDestinationSelected: (value) => selected = value,
          ),
        ),
      ),
    );

    expect(StudentNavDestination.values, const [
      StudentNavDestination.home,
      StudentNavDestination.scanToPay,
      StudentNavDestination.settings,
    ]);
    expect(find.text('Home'), findsOneWidget);
    expect(find.text('Scan to Pay'), findsOneWidget);
    expect(find.text('Settings'), findsOneWidget);
    expect(find.text('Ride'), findsNothing);

    await tester.tap(find.text('Scan to Pay'));
    expect(selected, StudentNavDestination.scanToPay);
  });
}
