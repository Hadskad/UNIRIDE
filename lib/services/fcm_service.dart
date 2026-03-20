import 'dart:async';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

class FcmService {
  FcmService();

  final FirebaseMessaging _messaging = FirebaseMessaging.instance;

  bool _initialized = false;
  RemoteMessage? _initialMessage;

  final StreamController<String> _tokenController = StreamController.broadcast();
  final StreamController<RemoteMessage> _foregroundController = StreamController.broadcast();
  final StreamController<RemoteMessage> _openedController = StreamController.broadcast();

  Stream<String> get tokenStream => _tokenController.stream;
  Stream<RemoteMessage> get foregroundMessages => _foregroundController.stream;
  Stream<RemoteMessage> get openedAppMessages => _openedController.stream;

  void _log(String message) {
    if (!kDebugMode) return;
    debugPrint('[FCM] $message');
  }

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;

    try {
      // iOS-compatible. Android 13+ also uses runtime permission.
      final settings = await _messaging.requestPermission();
      _log('permission: ${settings.authorizationStatus.name}');
    } catch (_) {
      // Permission request may fail on unsupported platforms; ignore.
      _log('permission: request failed');
    }

    try {
      // iOS foreground presentation (no-op on Android).
      await _messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );
    } catch (_) {}

    try {
      final token = await _messaging.getToken();
      if (token != null && token.trim().isNotEmpty) {
        final trimmed = token.trim();
        _log('token: acquired (${_shortToken(trimmed)})');
        _tokenController.add(trimmed);
      } else {
        _log('token: empty/null');
      }
    } catch (e) {
      _log('token: getToken failed ($e)');
    }

    _messaging.onTokenRefresh.listen((token) {
      final trimmed = token.trim();
      if (trimmed.isEmpty) return;
      _log('token: refreshed (${_shortToken(trimmed)})');
      _tokenController.add(trimmed);
    });

    FirebaseMessaging.onMessage.listen((message) {
      _log('message: foreground (${_describeMessage(message)})');
      _foregroundController.add(message);
    });

    FirebaseMessaging.onMessageOpenedApp.listen((message) {
      _log('message: opened (${_describeMessage(message)})');
      _openedController.add(message);
    });

    try {
      _initialMessage = await _messaging.getInitialMessage();
      if (_initialMessage != null) {
        _log('message: initial (${_describeMessage(_initialMessage!)})');
      } else {
        _log('message: initial (none)');
      }
    } catch (_) {
      _initialMessage = null;
      _log('message: initial failed');
    }
  }

  RemoteMessage? takeInitialMessage() {
    final msg = _initialMessage;
    _initialMessage = null;
    return msg;
  }

  String platformLabel() {
    if (kIsWeb) return 'web';
    if (Platform.isAndroid) return 'android';
    if (Platform.isIOS) return 'ios';
    return 'unknown';
  }

  static String _shortToken(String token) {
    final t = token.trim();
    if (t.length <= 12) return t;
    return '${t.substring(0, 6)}...${t.substring(t.length - 4)}';
  }

  static String _describeMessage(RemoteMessage message) {
    final n = message.notification;
    final title = n?.title?.trim();
    final type = (message.data['type'] ?? '').toString().trim();
    final rideId = (message.data['rideId'] ?? '').toString().trim();
    final parts = <String>[
      if (type.isNotEmpty) 'type=$type',
      if (rideId.isNotEmpty) 'rideId=$rideId',
      if (title != null && title.isNotEmpty) 'title=$title',
    ];
    return parts.isEmpty ? 'no-data' : parts.join(', ');
  }

  @mustCallSuper
  Future<void> dispose() async {
    await _tokenController.close();
    await _foregroundController.close();
    await _openedController.close();
  }
}
