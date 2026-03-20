import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';

class ConnectivityService extends ChangeNotifier {
  bool _started = false;
  bool _isOnline = true;
  StreamSubscription<List<ConnectivityResult>>? _sub;

  bool get isOnline => _isOnline;

  Future<void> start() async {
    if (_started) return;
    _started = true;

    final initial = await Connectivity().checkConnectivity();
    _setOnline(_isConnected(initial));

    _sub = Connectivity().onConnectivityChanged.listen((results) {
      _setOnline(_isConnected(results));
    });
  }

  bool _isConnected(List<ConnectivityResult> results) {
    return results.any((r) => r != ConnectivityResult.none);
  }

  void _setOnline(bool next) {
    if (_isOnline == next) return;
    _isOnline = next;
    notifyListeners();
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }
}

