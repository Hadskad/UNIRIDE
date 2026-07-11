import 'package:flutter/foundation.dart';
import 'package:firebase_auth/firebase_auth.dart';

import '../models/driver_location.dart';
import 'local_storage.dart';

class DriverLocationService extends ChangeNotifier {
  DriverLocationService({
    required Uri? apiBaseUri,
    required LocalStorage storage,
    FirebaseAuth? auth,
  });

  DriverLocation? get location => null;

  Future<void> stop() async {}
}
