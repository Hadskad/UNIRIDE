import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_config_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('loads cached shared ride capacity before remote refresh', () async {
    SharedPreferences.setMockInitialValues({
      'ride_config_v1': jsonEncode({
        'sharedRide': {'seatCapacity': 6},
      }),
    });

    final storage = await LocalStorage.create();
    final service = RideConfigService(
      storage: storage,
      connectivity: ConnectivityService(),
      apiBaseUri: null,
    );
    addTearDown(service.dispose);

    await service.init();

    expect(service.sharedRideSeatCapacity, 6);
  });

  test('fetches and caches backend shared ride capacity', () async {
    Uri? requestedEndpoint;

    final storage = await LocalStorage.create();
    final service = RideConfigService(
      storage: storage,
      connectivity: ConnectivityService(),
      apiBaseUri: Uri.parse('https://api.example.test/base'),
      fetcher: (endpoint) async {
        requestedEndpoint = endpoint;
        return 7;
      },
    );
    addTearDown(service.dispose);

    await service.refresh();

    expect(service.sharedRideSeatCapacity, 7);
    expect(requestedEndpoint?.path, '/base/ride-config');
    expect(
      storage.getJsonMap('ride_config_v1')?['sharedRide']?['seatCapacity'],
      7,
    );
  });
}
