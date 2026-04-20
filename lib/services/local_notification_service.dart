import 'dart:async';
import 'dart:convert';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

const String kRideRequestsChannelId = 'ride_requests_v2';
const String kRideUpdatesChannelId = 'ride_updates_v2';
const String kRideRequestAlertSoundResourceName = 'ride_request_alert';

@immutable
class NotificationRoutePayload {
  const NotificationRoutePayload({
    required this.rideId,
    required this.type,
  });

  final String rideId;
  final String type;

  Map<String, String> toMap() {
    return <String, String>{
      'rideId': rideId,
      'type': type,
    };
  }

  String toJson() {
    return jsonEncode(toMap());
  }

  static NotificationRoutePayload? tryParse(String? rawPayload) {
    final raw = rawPayload?.trim();
    if (raw == null || raw.isEmpty) return null;

    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;

      final rideId = (decoded['rideId'] ?? '').toString().trim();
      final type = (decoded['type'] ?? '').toString().trim();
      if (rideId.isEmpty || type.isEmpty) return null;

      return NotificationRoutePayload(
        rideId: rideId,
        type: type,
      );
    } catch (_) {
      return null;
    }
  }
}

class LocalNotificationService {
  LocalNotificationService();

  static final Int64List _rideRequestVibrationPattern = Int64List.fromList(
    <int>[0, 400, 220, 400, 220, 550],
  );

  static final AndroidNotificationChannel _rideRequestsChannel =
      AndroidNotificationChannel(
        kRideRequestsChannelId,
        'Ride requests',
        description: 'Urgent ride requests for nearby drivers.',
        importance: Importance.high,
        playSound: true,
        sound: const RawResourceAndroidNotificationSound(
          kRideRequestAlertSoundResourceName,
        ),
        enableVibration: true,
        vibrationPattern: _rideRequestVibrationPattern,
        audioAttributesUsage: AudioAttributesUsage.notification,
      );

  static const AndroidNotificationChannel _rideUpdatesChannel =
      AndroidNotificationChannel(
        kRideUpdatesChannelId,
        'Ride updates',
        description: 'General ride updates and status notifications.',
        importance: Importance.defaultImportance,
        playSound: true,
        sound: RawResourceAndroidNotificationSound(
          kRideRequestAlertSoundResourceName,
        ),
        audioAttributesUsage: AudioAttributesUsage.notification,
      );

  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  final StreamController<NotificationRoutePayload> _tapController =
      StreamController<NotificationRoutePayload>.broadcast();

  bool _initialized = false;
  NotificationRoutePayload? _launchPayload;

  Stream<NotificationRoutePayload> get tapStream => _tapController.stream;

  void _log(String message) {
    if (!kDebugMode) return;
    debugPrint('[LocalNotifications] $message');
  }

  Future<void> init() async {
    if (_initialized) return;

    const androidSettings =
        AndroidInitializationSettings('ic_stat_uniride');
    const darwinSettings = DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    );

    const settings = InitializationSettings(
      android: androidSettings,
      iOS: darwinSettings,
      macOS: darwinSettings,
    );

    await _plugin.initialize(
      settings: settings,
      onDidReceiveNotificationResponse: _handleNotificationResponse,
    );

    await _createAndroidChannels();

    final launchDetails = await _plugin.getNotificationAppLaunchDetails();
    if (launchDetails?.didNotificationLaunchApp ?? false) {
      _launchPayload =
          NotificationRoutePayload.tryParse(
            launchDetails?.notificationResponse?.payload,
          );
    }

    _initialized = true;
  }

  NotificationRoutePayload? takeLaunchPayload() {
    final payload = _launchPayload;
    _launchPayload = null;
    return payload;
  }

  Future<bool> showForegroundRideRequestNotification(
    RemoteMessage message,
  ) async {
    await init();

    final payload = payloadFromRemoteMessage(message);
    if (payload == null) return false;

    final title =
        message.notification?.title?.trim().isNotEmpty == true
            ? message.notification!.title!.trim()
            : 'New ride request';
    final body =
        message.notification?.body?.trim().isNotEmpty == true
            ? message.notification!.body!.trim()
            : 'A nearby student needs a ride right now.';

    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        kRideRequestsChannelId,
        _rideRequestsChannel.name,
        channelDescription: _rideRequestsChannel.description,
        icon: 'ic_stat_uniride',
        importance: Importance.high,
        priority: Priority.high,
        playSound: true,
        sound: const RawResourceAndroidNotificationSound(
          kRideRequestAlertSoundResourceName,
        ),
        enableVibration: true,
        vibrationPattern: _rideRequestVibrationPattern,
        visibility: NotificationVisibility.public,
        category: AndroidNotificationCategory.recommendation,
        styleInformation: BigTextStyleInformation(body),
        ticker: title,
        audioAttributesUsage: AudioAttributesUsage.notification,
      ),
    );

    await _plugin.show(
      id: _notificationIdForRide(payload.rideId),
      title: title,
      body: body,
      notificationDetails: details,
      payload: payload.toJson(),
    );
    return true;
  }

  Future<void> showDriverAlertTestNotification() async {
    await init();

    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        kRideRequestsChannelId,
        _rideRequestsChannel.name,
        channelDescription: _rideRequestsChannel.description,
        icon: 'ic_stat_uniride',
        importance: Importance.high,
        priority: Priority.high,
        playSound: true,
        sound: const RawResourceAndroidNotificationSound(
          kRideRequestAlertSoundResourceName,
        ),
        enableVibration: true,
        vibrationPattern: _rideRequestVibrationPattern,
        visibility: NotificationVisibility.public,
        category: AndroidNotificationCategory.recommendation,
        styleInformation: const BigTextStyleInformation(
          'This is a local Ride requests channel test. If you hear the custom tone here, the driver alert channel is configured correctly on this device.',
        ),
        ticker: 'Driver alert test',
        audioAttributesUsage: AudioAttributesUsage.notification,
      ),
    );

    try {
      await _plugin.show(
        id: 0x554E4952,
        title: 'Driver alert test',
        body: 'Testing the Ride requests channel sound and heads-up behavior.',
        notificationDetails: details,
      );
    } on PlatformException catch (e) {
      final message = 'PlatformException(${e.code}): ${e.message ?? 'unknown'}';
      _log('test notification failed: $message');
      throw StateError(message);
    } catch (e) {
      _log('test notification failed: $e');
      rethrow;
    }
  }

  NotificationRoutePayload? payloadFromRemoteMessage(RemoteMessage message) {
    final rideId = (message.data['rideId'] ?? '').toString().trim();
    final type = (message.data['type'] ?? '').toString().trim();
    if (rideId.isEmpty || type.isEmpty) return null;

    return NotificationRoutePayload(
      rideId: rideId,
      type: type,
    );
  }

  Future<void> _createAndroidChannels() async {
    final androidPlugin =
        _plugin.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (androidPlugin == null) return;

    await androidPlugin.createNotificationChannel(_rideUpdatesChannel);
    await androidPlugin.createNotificationChannel(_rideRequestsChannel);
  }

  void _handleNotificationResponse(NotificationResponse response) {
    final payload = NotificationRoutePayload.tryParse(response.payload);
    if (payload == null) return;
    _tapController.add(payload);
  }

  int _notificationIdForRide(String rideId) {
    return rideId.hashCode & 0x7fffffff;
  }

  @mustCallSuper
  Future<void> dispose() async {
    await _tapController.close();
  }
}
