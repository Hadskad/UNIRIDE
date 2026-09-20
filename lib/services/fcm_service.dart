import 'dart:async';
import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

const Object _fcmUnset = Object();

@immutable
class FcmDiagnostics {
  const FcmDiagnostics({
    required this.platform,
    required this.initialized,
    required this.permissionStatus,
    required this.apnsStatus,
    required this.backendConfigured,
    this.apnsToken,
    this.fcmToken,
    this.hasInitialMessage = false,
    this.lastForegroundMessage,
    this.lastOpenedMessage,
    this.lastFirestoreRegistrationStatus = 'idle',
    this.lastFirestoreRegistrationDetail,
    this.lastBackendRegistrationStatus = 'idle',
    this.lastBackendRegistrationDetail,
    this.lastRegistrationUid,
    this.lastUpdatedAt,
  });

  factory FcmDiagnostics.initial({required String platform}) {
    return FcmDiagnostics(
      platform: platform,
      initialized: false,
      permissionStatus: 'unknown',
      apnsStatus: platform == 'ios' ? 'pending' : 'not_applicable',
      backendConfigured: false,
    );
  }

  final String platform;
  final bool initialized;
  final String permissionStatus;
  final String apnsStatus;
  final bool backendConfigured;
  final String? apnsToken;
  final String? fcmToken;
  final bool hasInitialMessage;
  final String? lastForegroundMessage;
  final String? lastOpenedMessage;
  final String lastFirestoreRegistrationStatus;
  final String? lastFirestoreRegistrationDetail;
  final String lastBackendRegistrationStatus;
  final String? lastBackendRegistrationDetail;
  final String? lastRegistrationUid;
  final DateTime? lastUpdatedAt;

  FcmDiagnostics copyWith({
    String? platform,
    bool? initialized,
    String? permissionStatus,
    String? apnsStatus,
    bool? backendConfigured,
    Object? apnsToken = _fcmUnset,
    Object? fcmToken = _fcmUnset,
    bool? hasInitialMessage,
    Object? lastForegroundMessage = _fcmUnset,
    Object? lastOpenedMessage = _fcmUnset,
    String? lastFirestoreRegistrationStatus,
    Object? lastFirestoreRegistrationDetail = _fcmUnset,
    String? lastBackendRegistrationStatus,
    Object? lastBackendRegistrationDetail = _fcmUnset,
    Object? lastRegistrationUid = _fcmUnset,
    DateTime? lastUpdatedAt,
  }) {
    return FcmDiagnostics(
      platform: platform ?? this.platform,
      initialized: initialized ?? this.initialized,
      permissionStatus: permissionStatus ?? this.permissionStatus,
      apnsStatus: apnsStatus ?? this.apnsStatus,
      backendConfigured: backendConfigured ?? this.backendConfigured,
      apnsToken: identical(apnsToken, _fcmUnset)
          ? this.apnsToken
          : apnsToken as String?,
      fcmToken: identical(fcmToken, _fcmUnset)
          ? this.fcmToken
          : fcmToken as String?,
      hasInitialMessage: hasInitialMessage ?? this.hasInitialMessage,
      lastForegroundMessage: identical(lastForegroundMessage, _fcmUnset)
          ? this.lastForegroundMessage
          : lastForegroundMessage as String?,
      lastOpenedMessage: identical(lastOpenedMessage, _fcmUnset)
          ? this.lastOpenedMessage
          : lastOpenedMessage as String?,
      lastFirestoreRegistrationStatus:
          lastFirestoreRegistrationStatus ??
          this.lastFirestoreRegistrationStatus,
      lastFirestoreRegistrationDetail:
          identical(lastFirestoreRegistrationDetail, _fcmUnset)
          ? this.lastFirestoreRegistrationDetail
          : lastFirestoreRegistrationDetail as String?,
      lastBackendRegistrationStatus:
          lastBackendRegistrationStatus ?? this.lastBackendRegistrationStatus,
      lastBackendRegistrationDetail:
          identical(lastBackendRegistrationDetail, _fcmUnset)
          ? this.lastBackendRegistrationDetail
          : lastBackendRegistrationDetail as String?,
      lastRegistrationUid: identical(lastRegistrationUid, _fcmUnset)
          ? this.lastRegistrationUid
          : lastRegistrationUid as String?,
      lastUpdatedAt: lastUpdatedAt ?? DateTime.now(),
    );
  }
}

class FcmService {
  FcmService({FirebaseMessaging? messaging})
    : _messaging = messaging ?? FirebaseMessaging.instance,
      _diagnostics = ValueNotifier(
        FcmDiagnostics.initial(platform: _detectPlatformLabel()),
      );

  final FirebaseMessaging _messaging;
  final ValueNotifier<FcmDiagnostics> _diagnostics;

  bool _initialized = false;
  bool _disposed = false;
  Future<void>? _initializing;
  Future<void>? _listening;
  Future<void>? _tokenRequest;
  StreamSubscription<RemoteMessage>? _foregroundSub;
  StreamSubscription<RemoteMessage>? _openedSub;
  RemoteMessage? _initialMessage;
  String? _currentToken;
  StreamSubscription<String>? _tokenRefreshSub;

  final StreamController<String> _tokenController =
      StreamController.broadcast();
  final StreamController<RemoteMessage> _foregroundController =
      StreamController.broadcast();
  final StreamController<RemoteMessage> _openedController =
      StreamController.broadcast();

  Stream<String> get tokenStream => _tokenController.stream;
  Stream<RemoteMessage> get foregroundMessages => _foregroundController.stream;
  Stream<RemoteMessage> get openedAppMessages => _openedController.stream;
  ValueListenable<FcmDiagnostics> get diagnosticsListenable => _diagnostics;
  FcmDiagnostics get diagnostics => _diagnostics.value;
  String? get currentToken => _currentToken;

  void _log(String message) {
    if (!kDebugMode) return;
    debugPrint('[FCM] $message');
  }

  Future<void> init() =>
      _initializing ??= _init().whenComplete(() => _initializing = null);

  Future<void> _init() async {
    await startListening();
    if (!_disposed) await refreshState();
  }

  Future<void> startListening() {
    if (_disposed) return Future<void>.value();
    if (_initialized) return Future<void>.value();
    return _listening ??= _startListening().whenComplete(
      () => _listening = null,
    );
  }

  Future<void> _startListening() async {
    _tokenRefreshSub = _messaging.onTokenRefresh.listen(
      (token) {
        if (_disposed) return;
        final trimmed = token.trim();
        if (trimmed.isEmpty) return;
        _currentToken = trimmed;
        _log('token: refreshed (${_shortToken(trimmed)})');
        _updateDiagnostics(
          (current) => current.copyWith(initialized: true, fcmToken: trimmed),
        );
        _tokenController.add(trimmed);
      },
      onError: (Object error) {
        _log('token: refresh stream failed ($error)');
      },
    );

    _foregroundSub = FirebaseMessaging.onMessage.listen((message) {
      if (_disposed) return;
      final summary = _describeMessage(message);
      _log('message: foreground ($summary)');
      _updateDiagnostics(
        (current) => current.copyWith(lastForegroundMessage: summary),
      );
      _foregroundController.add(message);
    });

    _openedSub = FirebaseMessaging.onMessageOpenedApp.listen((message) {
      if (_disposed) return;
      final summary = _describeMessage(message);
      _log('message: opened ($summary)');
      _updateDiagnostics(
        (current) => current.copyWith(lastOpenedMessage: summary),
      );
      _openedController.add(message);
    });

    try {
      await _messaging.setForegroundNotificationPresentationOptions(
        alert: true,
        badge: true,
        sound: true,
      );
    } catch (_) {}
    if (_disposed) return;

    try {
      _initialMessage = await _messaging.getInitialMessage();
      if (_initialMessage != null) {
        _log('message: initial (${_describeMessage(_initialMessage!)})');
      } else {
        _log('message: initial (none)');
      }
      _updateDiagnostics(
        (current) =>
            current.copyWith(hasInitialMessage: _initialMessage != null),
      );
    } catch (_) {
      _initialMessage = null;
      _log('message: initial failed');
    }
    if (!_disposed) _initialized = true;
  }

  Future<void> refreshState() async {
    await refreshPermissionState();
    if (_disposed) return;
    await _updateApnsState();
    if ((_currentToken ?? '').trim().isEmpty) await refreshToken();
  }

  Future<void> refreshPermissionState() async {
    try {
      final settings = await _messaging.getNotificationSettings();
      _updateDiagnostics(
        (current) => current.copyWith(
          permissionStatus: settings.authorizationStatus.name,
        ),
      );
    } catch (_) {}
  }

  Future<NotificationSettings?> requestNotificationPermission() async {
    try {
      final settings = await _messaging.requestPermission();
      _log('permission: ${settings.authorizationStatus.name}');
      _updateDiagnostics(
        (current) => current.copyWith(
          initialized: true,
          permissionStatus: settings.authorizationStatus.name,
        ),
      );
      return settings;
    } catch (_) {
      _log('permission: request failed');
      _updateDiagnostics(
        (current) => current.copyWith(
          initialized: true,
          permissionStatus: 'request_failed',
        ),
      );
      return null;
    }
  }

  RemoteMessage? takeInitialMessage() {
    final msg = _initialMessage;
    _initialMessage = null;
    return msg;
  }

  String platformLabel() {
    return _detectPlatformLabel();
  }

  void recordFirestoreRegistration({
    required bool success,
    required String uid,
    String? detail,
  }) {
    _updateDiagnostics(
      (current) => current.copyWith(
        lastFirestoreRegistrationStatus: success ? 'success' : 'failed',
        lastFirestoreRegistrationDetail: detail,
        lastRegistrationUid: uid,
      ),
    );
  }

  void markFirestoreRegistrationPending({required String uid}) {
    _updateDiagnostics(
      (current) => current.copyWith(
        lastFirestoreRegistrationStatus: 'pending',
        lastFirestoreRegistrationDetail: 'Saving token to Firestore.',
        lastRegistrationUid: uid,
      ),
    );
  }

  void recordBackendRegistration({
    required bool configured,
    bool? success,
    String? uid,
    String? detail,
  }) {
    final status = configured
        ? (success == true ? 'success' : 'failed')
        : 'not_configured';
    _updateDiagnostics(
      (current) => current.copyWith(
        backendConfigured: configured,
        lastBackendRegistrationStatus: status,
        lastBackendRegistrationDetail: detail,
        lastRegistrationUid: uid,
      ),
    );
  }

  void markBackendRegistrationPending({
    required bool configured,
    required String uid,
  }) {
    _updateDiagnostics(
      (current) => current.copyWith(
        backendConfigured: configured,
        lastBackendRegistrationStatus: configured
            ? 'pending'
            : 'not_configured',
        lastBackendRegistrationDetail: configured
            ? 'Registering token with backend.'
            : 'UNIRIDE_API_BASE_URL is not configured.',
        lastRegistrationUid: uid,
      ),
    );
  }

  void clearRegistrationDiagnostics() {
    _updateDiagnostics(
      (current) => current.copyWith(
        lastFirestoreRegistrationStatus: 'idle',
        lastFirestoreRegistrationDetail: null,
        lastBackendRegistrationStatus: current.backendConfigured
            ? 'idle'
            : 'not_configured',
        lastBackendRegistrationDetail: current.backendConfigured
            ? null
            : 'UNIRIDE_API_BASE_URL is not configured.',
        lastRegistrationUid: null,
      ),
    );
  }

  Future<void> refreshToken() => _tokenRequest ??= _resolveCurrentToken()
      .whenComplete(() => _tokenRequest = null);

  static String _detectPlatformLabel() {
    if (kIsWeb) return 'web';
    if (Platform.isAndroid) return 'android';
    if (Platform.isIOS) return 'ios';
    if (Platform.isMacOS) return 'macos';
    return 'unknown';
  }

  bool get _isApplePlatform {
    if (kIsWeb) return false;
    return Platform.isIOS || Platform.isMacOS;
  }

  Future<void> _resolveCurrentToken() async {
    if (_isApplePlatform) {
      final apnsToken = await _awaitApnsToken();
      if (apnsToken == null) {
        _log('token: waiting for APNs token');
        return;
      }
    }

    try {
      final token = await _messaging.getToken();
      if (_disposed) return;
      if (token != null && token.trim().isNotEmpty) {
        final trimmed = token.trim();
        _currentToken = trimmed;
        _log('token: acquired (${_shortToken(trimmed)})');
        _updateDiagnostics(
          (current) => current.copyWith(initialized: true, fcmToken: trimmed),
        );
        _tokenController.add(trimmed);
      } else {
        _log('token: empty/null');
      }
    } catch (e) {
      _log('token: getToken failed ($e)');
    }
  }

  Future<void> _updateApnsState() async {
    if (!_isApplePlatform) {
      _updateDiagnostics(
        (current) =>
            current.copyWith(apnsStatus: 'not_applicable', apnsToken: null),
      );
      return;
    }

    try {
      final token = await _messaging.getAPNSToken();
      final trimmed = token?.trim();
      if (trimmed != null && trimmed.isNotEmpty) {
        _updateDiagnostics(
          (current) =>
              current.copyWith(apnsStatus: 'available', apnsToken: trimmed),
        );
        return;
      }
      _updateDiagnostics(
        (current) => current.copyWith(apnsStatus: 'pending', apnsToken: null),
      );
    } catch (e) {
      _log('apns: getAPNSToken failed ($e)');
      _updateDiagnostics(
        (current) => current.copyWith(apnsStatus: 'failed', apnsToken: null),
      );
    }
  }

  Future<String?> _awaitApnsToken({
    Duration timeout = const Duration(seconds: 10),
  }) async {
    if (!_isApplePlatform) return null;

    final deadline = DateTime.now().add(timeout);
    while (true) {
      if (_disposed) return null;
      try {
        final token = await _messaging.getAPNSToken();
        final trimmed = token?.trim();
        if (trimmed != null && trimmed.isNotEmpty) {
          _updateDiagnostics(
            (current) =>
                current.copyWith(apnsStatus: 'available', apnsToken: trimmed),
          );
          return trimmed;
        }
      } catch (e) {
        _log('apns: wait failed ($e)');
        _updateDiagnostics(
          (current) => current.copyWith(apnsStatus: 'failed', apnsToken: null),
        );
        return null;
      }

      if (DateTime.now().isAfter(deadline)) {
        _updateDiagnostics(
          (current) => current.copyWith(apnsStatus: 'pending', apnsToken: null),
        );
        return null;
      }

      await Future<void>.delayed(const Duration(milliseconds: 400));
    }
  }

  void _updateDiagnostics(
    FcmDiagnostics Function(FcmDiagnostics current) update,
  ) {
    if (_disposed) return;
    _diagnostics.value = update(_diagnostics.value);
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
    if (_disposed) return;
    _disposed = true;
    await _tokenRefreshSub?.cancel();
    await _foregroundSub?.cancel();
    await _openedSub?.cancel();
    await _tokenController.close();
    await _foregroundController.close();
    await _openedController.close();
    _diagnostics.dispose();
  }
}
