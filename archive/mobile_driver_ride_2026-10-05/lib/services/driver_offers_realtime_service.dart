import 'dart:async';

import 'package:flutter/foundation.dart';

import '../models/realtime/recovery_reason.dart';
import '../models/ride_offer.dart';
import '../state/app_controller.dart';
import 'connectivity_service.dart';
import 'driver_offers_polling_service.dart';
import 'ride_session_service.dart';
import 'supabase_auth_bridge.dart';
import 'supabase_client_service.dart';

enum DriverOffersRealtimeSubscriptionState {
  notStarted,
  couldNotStart,
  starting,
  subscribed,
  failed,
  disconnected,
}

enum DriverOffersFallbackActivationReason {
  coldStart,
  manualRefresh,
  channelError,
  timedOut,
  closed,
  networkReconnect,
  notificationTap,
  authRefresh,
  sequenceGap,
}

enum DriverOffersFallbackMode {
  inactive,
  oneShotSnapshot,
  degradedRecoveryPolling,
}

enum DriverOfferDeliverySource { realtime, fcm, snapshot }

@immutable
class DriverOfferDeliveryMetadata {
  const DriverOfferDeliveryMetadata({
    required this.offerKey,
    required this.rideId,
    required this.offerId,
    required this.arrivedBy,
    required this.firstSeenAt,
    required this.lastUpdatedAt,
    this.eventId,
    this.driverId,
    this.notificationIdentity,
    this.createdAt,
    this.offerIdentitySource,
    this.confirmedByRealtimeAt,
    this.confirmedBySnapshotAt,
    this.notifiedByFcmAt,
  });

  final String offerKey;
  final String rideId;
  final String offerId;
  final DriverOfferDeliverySource arrivedBy;
  final DateTime firstSeenAt;
  final DateTime lastUpdatedAt;
  final String? eventId;
  final String? driverId;
  final String? notificationIdentity;
  final DateTime? createdAt;
  final String? offerIdentitySource;
  final DateTime? confirmedByRealtimeAt;
  final DateTime? confirmedBySnapshotAt;
  final DateTime? notifiedByFcmAt;
}

@immutable
class DriverOfferForegroundAlert {
  const DriverOfferForegroundAlert({
    required this.rideId,
    required this.offerId,
    required this.eventId,
    required this.driverId,
    required this.notificationIdentity,
    required this.pickupName,
    required this.destinationName,
    required this.createdAt,
  });

  final String rideId;
  final String offerId;
  final String eventId;
  final String? driverId;
  final String? notificationIdentity;
  final String pickupName;
  final String destinationName;
  final DateTime? createdAt;

  String get title => 'New ride request';

  String get body {
    final pickup = pickupName.trim();
    final destination = destinationName.trim();
    if (pickup.isNotEmpty && destination.isNotEmpty) {
      return '$pickup to $destination';
    }
    if (pickup.isNotEmpty) return 'Pickup: $pickup';
    return 'A nearby student needs a ride right now.';
  }
}

class DriverOffersRealtimeService extends ChangeNotifier {
  DriverOffersRealtimeService({
    required SupabaseClientService supabase,
    required SupabaseAuthBridge? authBridge,
    required AppController controller,
    required RideSessionService rideSessionService,
    required DriverOffersPollingService fallbackPollingService,
    required ConnectivityService connectivity,
  }) : _fallbackPollingService = fallbackPollingService {
    _fallbackPollingService.addListener(_handlePollingChanged);
  }

  final DriverOffersPollingService _fallbackPollingService;

  List<RideOffer> get offers => _fallbackPollingService.offers;
  bool get loading => _fallbackPollingService.loading;
  String? get error => _fallbackPollingService.error;

  DriverOfferDeliveryMetadata? deliveryMetadataForOffer(RideOffer offer) =>
      null;

  List<DriverOfferForegroundAlert> takePendingForegroundAlerts() => const [];

  bool shouldShowForegroundFcmOfferNotification({
    required String rideId,
    String? offerId,
    String? eventId,
    String? driverId,
    DateTime? createdAt,
  }) {
    final normalizedRideId = rideId.trim();
    final normalizedOfferId = (offerId ?? '').trim();
    if (normalizedRideId.isEmpty) return false;
    return !_fallbackPollingService.offers.any(
      (offer) =>
          offer.id.trim() == normalizedRideId ||
          (normalizedOfferId.isNotEmpty &&
              offer.id.trim() == normalizedOfferId),
    );
  }

  void recordFcmOfferOpened({
    required String rideId,
    String? offerId,
    String? eventId,
    String? driverId,
    String? notificationIdentity,
    DateTime? createdAt,
  }) {}

  void markNotificationTapRecoveryPending() {}

  void attachHomeView() {
    _fallbackPollingService.attachHomeView();
  }

  void detachHomeView() {
    _fallbackPollingService.detachHomeView();
  }

  void attachSheetView() {
    _fallbackPollingService.attachSheetView();
  }

  void detachSheetView() {
    _fallbackPollingService.detachSheetView();
  }

  Future<void> handleAppResumed() async {
    await _fallbackPollingService.refreshSnapshotNow(showLoading: false);
  }

  Future<void> recoverNow({
    required RecoveryReason reason,
    bool resubscribe = true,
  }) async {
    await _fallbackPollingService.refreshSnapshotNow(showLoading: false);
  }

  Future<void> refreshNow({bool resetBackoff = true}) async {
    await _fallbackPollingService.refreshNow(resetBackoff: resetBackoff);
  }

  void _handlePollingChanged() {
    notifyListeners();
  }

  @override
  void dispose() {
    _fallbackPollingService.removeListener(_handlePollingChanged);
    super.dispose();
  }
}
