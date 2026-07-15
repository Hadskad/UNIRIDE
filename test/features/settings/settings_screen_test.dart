import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/features/auth/auth_service.dart';
import 'package:uniride/features/settings/settings_screen.dart';
import 'package:uniride/services/account_service.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/fcm_service.dart';
import 'package:uniride/services/firebase_services.dart';
import 'package:uniride/services/local_notification_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/notification_settings_service.dart';
import 'package:uniride/services/student_qr_payment_service.dart';
import 'package:uniride/state/app_controller.dart';

class _FakeStudentQrPaymentService extends StudentQrPaymentService {
  _FakeStudentQrPaymentService({required this.initialPinSet})
    : super(apiBaseUri: null);

  bool initialPinSet;
  final List<String> setupPins = <String>[];
  final List<({String currentPin, String newPin})> changedPins =
      <({String currentPin, String newPin})>[];

  @override
  Future<bool> isWalletPinSet() async => initialPinSet;

  @override
  Future<void> setupWalletPin(String pin) async {
    setupPins.add(pin);
    initialPinSet = true;
  }

  @override
  Future<void> changeWalletPin({
    required String currentPin,
    required String newPin,
  }) async {
    changedPins.add((currentPin: currentPin, newPin: newPin));
    initialPinSet = true;
  }
}

Future<AppController> _buildController(UserType type) async {
  SharedPreferences.setMockInitialValues({});
  final storage = await LocalStorage.create();
  final controller = AppController(
    storage: storage,
    connectivity: ConnectivityService(),
  );
  await controller.setUserType(type);
  await controller.saveProfile(name: 'Ada Driver', phone: '08012345678');
  return controller;
}

Widget _buildScreen({
  required AppController controller,
  required StudentQrPaymentService paymentService,
}) {
  return MultiProvider(
    providers: [
      ChangeNotifierProvider<AppController>.value(value: controller),
      Provider<StudentQrPaymentService>.value(value: paymentService),
      Provider<AccountService>.value(value: AccountService(apiBaseUri: null)),
      Provider<NotificationSettingsService>.value(
        value: NotificationSettingsService(),
      ),
      Provider<LocalNotificationService>.value(
        value: LocalNotificationService(),
      ),
      Provider<FirebaseServices?>.value(value: null),
      Provider<AuthService?>.value(value: null),
      Provider<FcmService?>.value(value: null),
    ],
    child: const MaterialApp(home: SettingsScreen()),
  );
}

void main() {
  testWidgets('Settings shows Set Wallet PIN when no PIN exists', (
    tester,
  ) async {
    final controller = await _buildController(UserType.student);
    addTearDown(controller.dispose);
    final paymentService = _FakeStudentQrPaymentService(initialPinSet: false);

    await tester.pumpWidget(
      _buildScreen(controller: controller, paymentService: paymentService),
    );
    await tester.pumpAndSettle();

    expect(find.text('Set Wallet PIN'), findsOneWidget);
  });

  testWidgets('Settings sets wallet PIN and refreshes tile label', (
    tester,
  ) async {
    final controller = await _buildController(UserType.rider);
    addTearDown(controller.dispose);
    final paymentService = _FakeStudentQrPaymentService(initialPinSet: false);

    await tester.pumpWidget(
      _buildScreen(controller: controller, paymentService: paymentService),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Set Wallet PIN'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextFormField).at(0), '1234');
    await tester.enterText(find.byType(TextFormField).at(1), '1234');
    await tester.tap(find.text('Set PIN'));
    await tester.pumpAndSettle();

    expect(paymentService.setupPins, ['1234']);
    expect(find.text('Wallet PIN set successfully.'), findsOneWidget);
    expect(find.text('Change Wallet PIN'), findsOneWidget);
  });

  testWidgets('Settings changes wallet PIN with current and new PIN', (
    tester,
  ) async {
    final controller = await _buildController(UserType.student);
    addTearDown(controller.dispose);
    final paymentService = _FakeStudentQrPaymentService(initialPinSet: true);

    await tester.pumpWidget(
      _buildScreen(controller: controller, paymentService: paymentService),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Change Wallet PIN'));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextFormField).at(0), '1234');
    await tester.enterText(find.byType(TextFormField).at(1), '5678');
    await tester.enterText(find.byType(TextFormField).at(2), '5678');
    await tester.tap(find.text('Save PIN'));
    await tester.pumpAndSettle();

    expect(paymentService.changedPins, [(currentPin: '1234', newPin: '5678')]);
    expect(find.text('Wallet PIN changed successfully.'), findsOneWidget);
  });

  test('Notification diagnostics uses a high-level health panel', () {
    final source = File(
      'lib/features/settings/settings_screen.dart',
    ).readAsStringSync();

    expect(source, contains("label: 'Permissions'"));
    expect(source, contains("label: 'Device token'"));
    expect(source, contains("label: 'Delivery registration'"));
    expect(source, contains("'Technical details'"));
    expect(source, contains("'Next step'"));
    expect(source, contains("return 'Backend issue';"));
    expect(source, isNot(contains("return 'Firestore failed';")));
  });
}
