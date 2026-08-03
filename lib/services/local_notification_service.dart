import 'dart:async';
import 'dart:convert';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

// Keep the proven channel ID stable so existing Android channel behavior
// and user settings continue to apply to all high-urgency notifications.
const String kHighUrgencyNotificationsChannelId = 'ride_requests_v2';
const String kRideRequestsChannelId = kHighUrgencyNotificationsChannelId;
const String kRideUpdatesChannelId = 'ride_updates_v2';
const String kStudentCampaignNotificationsChannelId = 'student_campaigns_v1';
const String kLegacyUrgentRideUpdatesChannelId = 'ride_updates_urgent_v2';
const String kRideRequestAlertSoundResourceName = 'ride_request_alert';

const Set<String> kHighUrgencyScheduledRideEvents = <String>{
  'scheduled.driver_assigned',
  'scheduled.pickup_approaching_20m',
  'scheduled.pickup_approaching_10m',
  'scheduled.grace_window_started',
  'scheduled.matching_failed',
  'scheduled.driver_assignment_failed',
  'scheduled.missed',
};

bool isHighUrgencyScheduledRideEvent(String? scheduledEvent) {
  final normalized = (scheduledEvent ?? '').trim().toLowerCase();
  return kHighUrgencyScheduledRideEvents.contains(normalized);
}

String scheduledRideUpdateChannelIdForEvent(String? scheduledEvent) {
  return isHighUrgencyScheduledRideEvent(scheduledEvent)
      ? kHighUrgencyNotificationsChannelId
      : kRideUpdatesChannelId;
}

@immutable
class NotificationRoutePayload {
  const NotificationRoutePayload({
    required this.rideId,
    required this.type,
    this.offerId,
    this.driverId,
    this.eventId,
    this.notificationIdentity,
    this.createdAt,
  });

  final String rideId;
  final String type;
  final String? offerId;
  final String? driverId;
  final String? eventId;
  final String? notificationIdentity;
  final String? createdAt;

  Map<String, String> toMap() {
    return <String, String>{
      'rideId': rideId,
      'type': type,
      if ((offerId ?? '').trim().isNotEmpty) 'offerId': offerId!.trim(),
      if ((driverId ?? '').trim().isNotEmpty) 'driverId': driverId!.trim(),
      if ((eventId ?? '').trim().isNotEmpty) 'eventId': eventId!.trim(),
      if ((notificationIdentity ?? '').trim().isNotEmpty)
        'notificationIdentity': notificationIdentity!.trim(),
      if ((createdAt ?? '').trim().isNotEmpty) 'createdAt': createdAt!.trim(),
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
        offerId: _optionalString(decoded['offerId']),
        driverId: _optionalString(decoded['driverId']),
        eventId: _optionalString(decoded['eventId']),
        notificationIdentity: _optionalString(decoded['notificationIdentity']),
        createdAt: _optionalString(decoded['createdAt']),
      );
    } catch (_) {
      return null;
    }
  }

  static String? _optionalString(Object? value) {
    final trimmed = (value ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}

class LocalNotificationService {
  LocalNotificationService();

  static final Int64List _rideRequestVibrationPattern = Int64List.fromList(
    <int>[0, 400, 220, 400, 220, 550],
  );

  static final AndroidNotificationChannel _rideRequestsChannel =
      AndroidNotificationChannel(
        kHighUrgencyNotificationsChannelId,
        'High urgency notifications',
        description:
            'Time-sensitive ride requests and urgent scheduled ride updates.',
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

  static const AndroidNotificationChannel _studentCampaignsChannel =
      AndroidNotificationChannel(
        kStudentCampaignNotificationsChannelId,
        'Student reminders',
        description: 'Daily ride scheduling reminders for students.',
        importance: Importance.high,
        playSound: true,
        enableVibration: true,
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

    const androidSettings = AndroidInitializationSettings('ic_stat_uniride');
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
      _launchPayload = NotificationRoutePayload.tryParse(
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

    final title = message.notification?.title?.trim().isNotEmpty == true
        ? message.notification!.title!.trim()
        : 'New ride request';
    final body = message.notification?.body?.trim().isNotEmpty == true
        ? message.notification!.body!.trim()
        : 'A nearby student needs a ride right now.';

    await _showRideRequestNotification(
      payload: payload,
      title: title,
      body: body,
    );
    return true;
  }

  Future<bool> showForegroundRideRequestAlert({
    required NotificationRoutePayload payload,
    String? title,
    String? body,
  }) async {
    await init();

    if (payload.rideId.trim().isEmpty || payload.type.trim().isEmpty) {
      return false;
    }

    await _showRideRequestNotification(
      payload: payload,
      title: title?.trim().isNotEmpty == true
          ? title!.trim()
          : 'New ride request',
      body: body?.trim().isNotEmpty == true
          ? body!.trim()
          : 'A nearby student needs a ride right now.',
    );
    return true;
  }

  Future<bool> showForegroundScheduledRideNotification(
    RemoteMessage message,
  ) async {
    await init();

    final payload = payloadFromRemoteMessage(message);
    if (payload == null || payload.type != 'scheduled_ride_status') {
      return false;
    }
    final scheduledEvent = _optionalData(message, 'scheduledEvent');
    final highUrgency = isHighUrgencyScheduledRideEvent(scheduledEvent);
    final channelId = scheduledRideUpdateChannelIdForEvent(scheduledEvent);
    final channel = highUrgency ? _rideRequestsChannel : _rideUpdatesChannel;

    final title = message.notification?.title?.trim().isNotEmpty == true
        ? message.notification!.title!.trim()
        : 'Scheduled ride update';
    final body = message.notification?.body?.trim().isNotEmpty == true
        ? message.notification!.body!.trim()
        : 'Open DigiCamp to view your scheduled ride status.';

    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        channelId,
        channel.name,
        channelDescription: channel.description,
        icon: 'ic_stat_uniride',
        importance: highUrgency
            ? Importance.high
            : Importance.defaultImportance,
        priority: highUrgency ? Priority.high : Priority.defaultPriority,
        playSound: true,
        sound: const RawResourceAndroidNotificationSound(
          kRideRequestAlertSoundResourceName,
        ),
        enableVibration: highUrgency,
        vibrationPattern: highUrgency ? _rideRequestVibrationPattern : null,
        visibility: NotificationVisibility.public,
        category: AndroidNotificationCategory.status,
        styleInformation: BigTextStyleInformation(body),
        ticker: title,
        audioAttributesUsage: AudioAttributesUsage.notification,
        tag: _notificationTagForRideUpdate(message, payload),
      ),
    );

    await _plugin.show(
      id: _notificationIdForRideUpdate(message, payload),
      title: title,
      body: body,
      notificationDetails: details,
      payload: payload.toJson(),
    );
    return true;
  }

  Future<bool> showForegroundStudentCampaignNotification(
    RemoteMessage message,
  ) async {
    await init();

    final type = (message.data['type'] ?? '').toString().trim();
    if (type != 'student_daily_campaign') return false;

    final title = message.notification?.title?.trim().isNotEmpty == true
        ? message.notification!.title!.trim()
        : 'Schedule your ride';
    final body = message.notification?.body?.trim().isNotEmpty == true
        ? message.notification!.body!.trim()
        : 'Open DigiCamp to schedule your ride.';

    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        kStudentCampaignNotificationsChannelId,
        _studentCampaignsChannel.name,
        channelDescription: _studentCampaignsChannel.description,
        icon: 'ic_stat_uniride',
        importance: Importance.high,
        priority: Priority.high,
        playSound: true,
        enableVibration: true,
        visibility: NotificationVisibility.public,
        category: AndroidNotificationCategory.reminder,
        styleInformation: BigTextStyleInformation(body),
        ticker: title,
        audioAttributesUsage: AudioAttributesUsage.notification,
        tag: _notificationTagForStudentCampaign(message),
      ),
    );

    await _plugin.show(
      id: _notificationIdForStudentCampaign(message),
      title: title,
      body: body,
      notificationDetails: details,
    );
    return true;
  }

  Future<void> _showRideRequestNotification({
    required NotificationRoutePayload payload,
    required String title,
    required String body,
  }) async {
    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        kHighUrgencyNotificationsChannelId,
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
        tag: _notificationTagForOffer(payload),
      ),
    );

    await _plugin.show(
      id: _notificationIdForOffer(payload),
      title: title,
      body: body,
      notificationDetails: details,
      payload: payload.toJson(),
    );
  }

  Future<void> showDriverAlertTestNotification() async {
    await init();

    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        kHighUrgencyNotificationsChannelId,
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
      offerId: _optionalData(message, 'offerId'),
      driverId: _optionalData(message, 'driverId'),
      eventId: _optionalData(message, 'eventId'),
      notificationIdentity: _optionalData(message, 'notificationIdentity'),
      createdAt: _optionalData(message, 'createdAt'),
    );
  }

  String? _optionalData(RemoteMessage message, String key) {
    final trimmed = (message.data[key] ?? '').toString().trim();
    return trimmed.isEmpty ? null : trimmed;
  }

  Future<void> _createAndroidChannels() async {
    final androidPlugin = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (androidPlugin == null) return;

    await androidPlugin.createNotificationChannel(_rideUpdatesChannel);
    await androidPlugin.createNotificationChannel(_studentCampaignsChannel);
    await androidPlugin.createNotificationChannel(_rideRequestsChannel);
    await androidPlugin.deleteNotificationChannel(
      channelId: kLegacyUrgentRideUpdatesChannelId,
    );
  }

  void _handleNotificationResponse(NotificationResponse response) {
    final payload = NotificationRoutePayload.tryParse(response.payload);
    if (payload == null) return;
    _tapController.add(payload);
  }

  int _notificationIdForOffer(NotificationRoutePayload payload) {
    return _offerNotificationIdentity(payload).hashCode & 0x7fffffff;
  }

  String _notificationTagForOffer(NotificationRoutePayload payload) {
    final safeIdentity = _offerNotificationIdentity(
      payload,
    ).replaceAll(RegExp(r'[^A-Za-z0-9_.:-]'), '_');
    return 'driver_offer_$safeIdentity';
  }

  String _offerNotificationIdentity(NotificationRoutePayload payload) {
    final explicit = (payload.notificationIdentity ?? '').trim();
    if (explicit.isNotEmpty) return explicit;
    final offerId = (payload.offerId ?? '').trim();
    if (offerId.isNotEmpty) return offerId;
    final driverId = (payload.driverId ?? '').trim();
    final rideId = payload.rideId.trim();
    if (driverId.isNotEmpty && rideId.isNotEmpty) {
      return '$driverId:$rideId';
    }
    return rideId;
  }

  int _notificationIdForRideUpdate(
    RemoteMessage message,
    NotificationRoutePayload payload,
  ) {
    return _rideUpdateNotificationIdentity(message, payload).hashCode &
        0x7fffffff;
  }

  String _notificationTagForRideUpdate(
    RemoteMessage message,
    NotificationRoutePayload payload,
  ) {
    final safeIdentity = _rideUpdateNotificationIdentity(
      message,
      payload,
    ).replaceAll(RegExp(r'[^A-Za-z0-9_.:-]'), '_');
    return 'ride_update_$safeIdentity';
  }

  String _rideUpdateNotificationIdentity(
    RemoteMessage message,
    NotificationRoutePayload payload,
  ) {
    final scheduledEvent = (message.data['scheduledEvent'] ?? '')
        .toString()
        .trim();
    if (scheduledEvent.isNotEmpty) {
      return '${payload.rideId}:$scheduledEvent';
    }
    final status = (message.data['status'] ?? '').toString().trim();
    if (status.isNotEmpty) return '${payload.rideId}:$status';
    return payload.rideId;
  }

  int _notificationIdForStudentCampaign(RemoteMessage message) {
    return _studentCampaignNotificationIdentity(message).hashCode & 0x7fffffff;
  }

  String _notificationTagForStudentCampaign(RemoteMessage message) {
    final safeIdentity = _studentCampaignNotificationIdentity(
      message,
    ).replaceAll(RegExp(r'[^A-Za-z0-9_.:-]'), '_');
    return 'student_campaign_$safeIdentity';
  }

  String _studentCampaignNotificationIdentity(RemoteMessage message) {
    final campaignKey = (message.data['campaignKey'] ?? '').toString().trim();
    final slot = (message.data['slot'] ?? '').toString().trim();
    final localDate = (message.data['localDate'] ?? '').toString().trim();
    final identity = [
      campaignKey,
      slot,
      localDate,
    ].where((part) => part.isNotEmpty).join(':');
    if (identity.isNotEmpty) return identity;
    return (message.messageId ?? 'student_daily_campaign').trim();
  }

  @mustCallSuper
  Future<void> dispose() async {
    await _tapController.close();
  }
}
