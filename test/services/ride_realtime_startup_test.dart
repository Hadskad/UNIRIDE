import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/local_storage.dart';
import 'package:uniride/services/ride_realtime_service.dart';
import 'package:uniride/services/ride_service.dart';
import 'package:uniride/services/ride_session_service.dart';
import 'package:uniride/services/supabase_client_service.dart';
import 'package:uniride/services/sync_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'ride realtime stays dormant until requested and can stop and restart',
    () async {
      SharedPreferences.setMockInitialValues({});
      final connectivity = _Connectivity();
      final sessions = RideSessionService(storage: await LocalStorage.create());
      final rides = RideService(apiBaseUri: null);
      final sync = SyncService(connectivity: connectivity, rideService: rides);
      final initialListeners = connectivity.listeners.length;
      final realtime = RideRealtimeService(
        autoStart: false,
        supabase: SupabaseClientService.fromEnvironment(),
        authBridge: null,
        rideSessionService: sessions,
        syncService: sync,
        rideService: rides,
        connectivity: connectivity,
      );
      addTearDown(connectivity.dispose);
      addTearDown(sessions.dispose);
      addTearDown(sync.dispose);
      addTearDown(realtime.dispose);
      expect(connectivity.listeners.length, initialListeners);
      realtime.start();
      realtime.start();
      expect(connectivity.listeners.length, initialListeners + 1);
      realtime.stop();
      realtime.stop();
      expect(connectivity.listeners.length, initialListeners);
      realtime.start();
      await Future<void>.delayed(Duration.zero);
      expect(connectivity.listeners.length, initialListeners + 1);
    },
  );
}

class _Connectivity extends ConnectivityService {
  final listeners = <VoidCallback>{};

  @override
  void addListener(VoidCallback listener) {
    listeners.add(listener);
    super.addListener(listener);
  }

  @override
  void removeListener(VoidCallback listener) {
    listeners.remove(listener);
    super.removeListener(listener);
  }
}
