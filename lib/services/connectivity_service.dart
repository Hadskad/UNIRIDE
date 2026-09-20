import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';

class ConnectivityService extends ChangeNotifier {
  bool _started = false;
  bool _disposed = false;
  Future<void>? _starting;
  bool _isOnline = true;
  StreamSubscription<List<ConnectivityResult>>? _sub;

  bool get isOnline => _isOnline;

  Future<void> start() {
    if (_disposed) return Future<void>.value();
    if (_started) return Future<void>.value();
    return _starting ??= _start().whenComplete(() => _starting = null);
  }

  Future<void> _start() async {
    final initial = await Connectivity().checkConnectivity();
    if (_disposed) return;
    _setOnline(_isConnected(initial));

    _sub = Connectivity().onConnectivityChanged.listen((results) {
      _setOnline(_isConnected(results));
    });
    _started = true;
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
    _disposed = true;
    _sub?.cancel();
    super.dispose();
  }
}
