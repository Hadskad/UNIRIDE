import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:uniride/screens/driver_accepted_rides_screen.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_service.dart';
import 'package:uniride/state/app_controller.dart';

class FakeConnectivityService extends ConnectivityService {
  @override
  bool get isOnline => true;
}

class FakeRideService extends RideService {
  FakeRideService() : super(apiBaseUri: null);

  @override
  bool get isConfigured => true;

  @override
  Future<List<RideStatusSnapshot>> fetchCurrentDriverAcceptedRides() async {
    return const [];
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('driver accepted rides screen shows the empty state', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final storage = await LocalStorage.create();
    final connectivity = FakeConnectivityService();
    final controller = AppController(
      storage: storage,
      connectivity: connectivity,
    );
    await controller.init();
    await controller.setUserType(UserType.rider);
    await controller.saveProfile(
      name: 'Driver One',
      phone: '+2348011111111',
      id: 'driver_1',
      plateNumber: 'ABC-123',
    );
    addTearDown(controller.dispose);
    addTearDown(connectivity.dispose);

    final rideService = FakeRideService();

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<AppController>.value(value: controller),
          Provider<RideService>.value(value: rideService),
        ],
        child: const MaterialApp(home: DriverAcceptedRidesScreen()),
      ),
    );

    await tester.pumpAndSettle();

    expect(find.text('Accepted Rides'), findsOneWidget);
    expect(find.text('No accepted rides'), findsOneWidget);
    expect(
      find.text('Accepted rides will appear here after you take them.'),
      findsOneWidget,
    );
  });
}
