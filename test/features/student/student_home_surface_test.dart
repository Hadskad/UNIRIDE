import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:uniride/app/uniride_bootstrap.dart';
import 'package:uniride/features/pay-receive/pay_ride/pay_ride_screen.dart';
import 'package:uniride/features/settings/settings_screen.dart';
import 'package:uniride/features/student/student_home.dart';
import 'package:uniride/features/wallet/student_wallet_screen.dart';
import 'package:uniride/screens/request_ride_screen.dart';
import 'package:uniride/services/wallet_read_model_service.dart';

void main() {
  test('student home request surface compiles', () {
    expect(StudentHome, isNotNull);
    expect(RequestRideScreen, isNotNull);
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
    expect(find.byType(PayRideScreen), findsNothing);
    expect(find.byType(RequestRideScreen), findsNothing);
    expect(find.byType(SettingsScreen), findsNothing);
  });
}
