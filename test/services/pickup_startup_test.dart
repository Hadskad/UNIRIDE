import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:hive_ce/hive_ce.dart';
import 'package:uniride/models/custom_pickup.dart';
import 'package:uniride/models/pickup_hub.dart';
import 'package:uniride/models/remote_pickup_point.dart';
import 'package:uniride/services/connectivity_service.dart';
import 'package:uniride/services/pickup_service.dart';
import 'package:uniride/services/upload_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'pickup initialization is local and connectivity only requests scheduled work',
    () async {
      final directory = await Directory.systemTemp.createTemp(
        'uniride-pickup-test-',
      );
      Hive.init(directory.path);
      final connectivity = _Connectivity();
      final uploads = _Uploads();
      final pickups = PickupService(
        connectivity: connectivity,
        uploadService: uploads,
      );
      addTearDown(() async {
        pickups.dispose();
        connectivity.dispose();
        await Hive.close();
        await directory.delete(recursive: true);
      });
      await Future.wait([pickups.init(), pickups.init()]);
      expect(pickups.hubPickupLocations, isNotEmpty);
      expect(pickups.hubDestinationLocations, isNotEmpty);
      expect(uploads.calls, 0);
      var requests = 0;
      pickups.onBackgroundWorkRequested = () {
        requests++;
      };
      connectivity.changed();
      await Future<void>.delayed(Duration.zero);
      expect(requests, 1);
      expect(uploads.calls, 0);
      await pickups.syncManagedHubs();
      await pickups.syncRemotePickups();
      expect(uploads.calls, 2);
    },
  );
}

class _Connectivity extends ConnectivityService {
  void changed() => notifyListeners();
}

class _Uploads extends UploadService {
  _Uploads() : super(apiBaseUri: null);
  int calls = 0;

  @override
  Future<bool> uploadPickupPoint(CustomPickup pickup) async {
    calls++;
    return true;
  }

  @override
  Future<List<PickupHub>?> fetchManagedLocations() async {
    calls++;
    return null;
  }

  @override
  Future<List<RemotePickupPoint>> fetchPickupPoints({int? sinceMs}) async {
    calls++;
    return [];
  }
}
