import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../models/ride_offer.dart';
import '../services/driver_location_service.dart';
import '../services/driver_offers_realtime_service.dart';
import '../services/driver_request_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/driver_tracking_panel.dart';
import '../widgets/state_panel.dart';
import 'active_ride_screen.dart';

class DriverRequestsList extends StatefulWidget {
  const DriverRequestsList({super.key});

  @override
  State<DriverRequestsList> createState() => _DriverRequestsListState();
}

class _DriverRequestsListState extends State<DriverRequestsList> {
  final _distance = const Distance();

  DriverOffersRealtimeService? _offersRealtime;
  String? _acceptingRideId;
  late final ManualRetryController _manualRefreshRetry =
      ManualRetryController();

  @override
  void initState() {
    super.initState();
    _manualRefreshRetry.addListener(_handleRetryStateChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final offersRealtime = context.read<DriverOffersRealtimeService>();
      _offersRealtime = offersRealtime;
      offersRealtime.attachSheetView();
    });
  }

  @override
  void dispose() {
    _manualRefreshRetry.dispose();
    _offersRealtime?.detachSheetView();
    super.dispose();
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final driverId = controller.profile?.id;
    final locationService = context.watch<DriverLocationService>();
    final offersRealtime = context.watch<DriverOffersRealtimeService>();
    final driverLoc = locationService.location;
    final trackingSummary = locationService.driverSummary;
    final offers = offersRealtime.offers;
    final showOfferDiagnostics =
        !kReleaseMode || const String.fromEnvironment('APP_ENV') == 'staging';

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
      child: Row(
        children: [
          Expanded(
            child: Text(
              'Requests Nearby',
              style: Theme.of(context).textTheme.titleMedium,
            ),
          ),
          TextButton.icon(
            onPressed:
                (offersRealtime.loading ||
                    !controller.driverAvailable ||
                    !_manualRefreshRetry.canRun)
                ? null
                : () => unawaited(_manualRefreshOffers(offersRealtime)),
            icon: const Icon(Icons.refresh),
            label: Text(_manualRefreshRetry.buttonLabel('Refresh')),
          ),
        ],
      ),
    );
    final trackingPanel = Padding(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
      child: DriverTrackingPanel(summary: trackingSummary, compact: true),
    );

    if (driverId == null) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.person_outline,
              title: 'Complete your profile',
              message: 'Set up your profile to start driver mode.',
            ),
          ),
        ],
      );
    }

    if (!context.read<DriverRequestService>().isConfigured) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.cloud_off,
              title: 'Driver service unavailable',
              message:
                  'This build is missing driver networking.\n\nPlease update the app or contact support.',
            ),
          ),
        ],
      );
    }

    if (!controller.isOnline) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.wifi_off,
              title: 'No internet connection',
              message: UserFacingMessages.noInternet,
            ),
          ),
        ],
      );
    }

    if (!controller.driverAvailable) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.wifi_off,
              title: 'Driver mode is OFFLINE',
              message: 'Turn ONLINE to view and accept nearby requests.',
            ),
          ),
        ],
      );
    }

    if (driverLoc == null) {
      return Column(
        children: [
          header,
          trackingPanel,
          Expanded(
            child: StatePanel(
              icon: Icons.location_off,
              title: 'Waiting for live location',
              message: trackingSummary.detail,
            ),
          ),
        ],
      );
    }

    if (offersRealtime.loading) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.hourglass_top,
              title: 'Loading requests...',
            ),
          ),
        ],
      );
    }

    if (offersRealtime.error != null) {
      final error = offersRealtime.error!;
      return Column(
        children: [
          header,
          trackingPanel,
          Expanded(
            child: StatePanel(
              icon: Icons.error_outline,
              title: 'Could not load requests',
              message: error,
              action: TextButton.icon(
                onPressed: _manualRefreshRetry.canRun
                    ? () => unawaited(_manualRefreshOffers(offersRealtime))
                    : null,
                icon: const Icon(Icons.refresh),
                label: Text(_manualRefreshRetry.buttonLabel('Retry')),
              ),
            ),
          ),
        ],
      );
    }

    if (offers.isEmpty) {
      return Column(
        children: [
          header,
          trackingPanel,
          const Expanded(
            child: StatePanel(
              icon: Icons.local_activity_outlined,
              title: 'No nearby requests',
              message: 'Pull to refresh, or check again in a moment.',
            ),
          ),
        ],
      );
    }

    return Column(
      children: [
        header,
        trackingPanel,
        Expanded(
          child: ListView.separated(
            itemCount: offers.length,
            separatorBuilder: (_, __) => const Divider(height: 1),
            itemBuilder: (context, index) {
              final offer = offers[index];
              final driverToPickupMeters = _distance.as(
                LengthUnit.Meter,
                LatLng(driverLoc.lat, driverLoc.lng),
                LatLng(offer.pickupLat, offer.pickupLng),
              );
              final tripMeters =
                  _validCoord(offer.pickupLat, offer.pickupLng) &&
                      _validCoord(offer.destLat, offer.destLng)
                  ? _distance.as(
                      LengthUnit.Meter,
                      LatLng(offer.pickupLat, offer.pickupLng),
                      LatLng(offer.destLat, offer.destLng),
                    )
                  : null;
              final accepting = _acceptingRideId == offer.id;

              return _RideOfferCard(
                offer: offer,
                deliveryMetadata: showOfferDiagnostics
                    ? offersRealtime.deliveryMetadataForOffer(offer)
                    : null,
                driverToPickupMeters: driverToPickupMeters,
                tripMeters: tripMeters,
                accepting: accepting,
                onAccept: accepting
                    ? null
                    : () => _acceptRide(
                        rideId: offer.id,
                        driverId: driverId,
                        offer: offer,
                      ),
              );
            },
          ),
        ),
      ],
    );
  }

  Future<void> _manualRefreshOffers(
    DriverOffersRealtimeService offersRealtime,
  ) async {
    await _manualRefreshRetry.run(() async {
      await offersRealtime.refreshNow();
      return offersRealtime.error == null;
    });
  }

  Future<void> _acceptRide({
    required String rideId,
    required String driverId,
    required RideOffer offer,
  }) async {
    final profile = context.read<AppController>().profile;
    if (profile == null) return;
    final plateNumber = profile.plateNumber?.trim();
    if (plateNumber == null || plateNumber.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Add your plate number in your profile before accepting rides.',
          ),
        ),
      );
      return;
    }

    setState(() => _acceptingRideId = rideId);
    final driverLoc = context.read<DriverLocationService>().location;
    final rideAction = context.read<RideActionService>();
    final sessions = context.read<RideSessionService>();
    final navigator = Navigator.of(context);
    final result = await rideAction.acceptRide(
      rideId: rideId,
      driverId: driverId,
      driverName: profile.name,
      driverPhone: profile.phone,
      vehicleInfo: plateNumber,
      driverLat: driverLoc?.lat,
      driverLng: driverLoc?.lng,
      driverSampledAtMs: driverLoc?.sampledAtMs,
    );
    if (!mounted) return;
    setState(() => _acceptingRideId = null);

    if (!result.accepted) {
      final online = context.read<AppController>().isOnline;
      final msg = online
          ? UserFacingMessages.backendUnavailable
          : UserFacingMessages.noInternet;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
      return;
    }

    final acceptedOffer = result.applyToOffer(offer);
    final acceptedScheduledTimeLabel =
        result.scheduledTimeLabel ?? acceptedOffer.scheduledTimeLabel;

    await sessions.saveRiderActive(
      offer: acceptedOffer,
      studentName: result.studentName,
      studentPhone: result.studentPhone,
      scheduledTimeLabel: acceptedScheduledTimeLabel,
      fareNaira: result.fareNaira,
      driverToPickupMeters: result.driverToPickupMeters,
      routeBaseFareNaira: result.routeBaseFareNaira,
      driverPickupSurchargeNaira: result.driverPickupSurchargeNaira,
      fareMessage: result.fareMessage,
      passengers: result.passengers,
      stateVersion: result.stateVersion,
      remoteUpdatedAtMs: result.updatedAt,
    );

    await navigator.push(
      MaterialPageRoute(
        builder: (_) => ActiveRideScreen(
          offer: acceptedOffer,
          studentName: result.studentName,
          studentPhone: result.studentPhone,
          scheduledTimeLabel: acceptedScheduledTimeLabel,
          fareNaira: result.fareNaira,
          driverToPickupMeters: result.driverToPickupMeters,
          routeBaseFareNaira: result.routeBaseFareNaira,
          driverPickupSurchargeNaira: result.driverPickupSurchargeNaira,
          fareMessage: result.fareMessage,
          passengers: result.passengers,
        ),
      ),
    );
  }

  static bool _validCoord(double lat, double lng) {
    if (!lat.isFinite || !lng.isFinite) return false;
    if (lat == 0.0 && lng == 0.0) return false;
    if (lat < -90 || lat > 90) return false;
    if (lng < -180 || lng > 180) return false;
    return true;
  }
}

class _RideOfferCard extends StatelessWidget {
  const _RideOfferCard({
    required this.offer,
    required this.deliveryMetadata,
    required this.driverToPickupMeters,
    required this.tripMeters,
    required this.accepting,
    required this.onAccept,
  });

  final RideOffer offer;
  final DriverOfferDeliveryMetadata? deliveryMetadata;
  final double? driverToPickupMeters;
  final double? tripMeters;
  final bool accepting;
  final VoidCallback? onAccept;

  @override
  Widget build(BuildContext context) {
    final toPickupText = _kmText(driverToPickupMeters);
    final tripText = _kmText(tripMeters);
    final scheduledTimeLabel = scheduleDateTimeLabel(
      scheduledDate: offer.scheduledDate,
      scheduledTimeLabel: offer.scheduledTimeLabel,
    );

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      child: Material(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Text(
                      '${offer.pickupName} -> ${offer.destinationName}',
                      style: Theme.of(context).textTheme.titleMedium,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text('To pickup: $toPickupText | Trip: $tripText'),
                  if (scheduledTimeLabel.isNotEmpty)
                    _OfferMetaChip(
                      icon: Icons.event_available,
                      label: scheduledTimeLabel,
                    ),
                ],
              ),
              if (offer.rideType == 'shared') ...[
                const SizedBox(height: 4),
                Text(
                  'Passengers: ${offer.passengerCount} / Seats: ${offer.seatCount}/${offer.seatCapacity}',
                  style: Theme.of(
                    context,
                  ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w800),
                ),
              ],
              if (deliveryMetadata != null) ...[
                const SizedBox(height: 8),
                _OfferDeliveryDiagnostics(metadata: deliveryMetadata!),
              ],
              const SizedBox(height: 10),
              SizedBox(
                height: 44,
                child: FilledButton(
                  onPressed: onAccept,
                  child: accepting
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Text('Accept Ride'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  static String _kmText(double? meters) {
    if (meters == null || !meters.isFinite || meters < 0) return 'N/A';
    final km = meters / 1000.0;
    return '${km.toStringAsFixed(1)} km';
  }
}

class _OfferMetaChip extends StatelessWidget {
  const _OfferMetaChip({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(maxWidth: 220),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        color: const Color(0xFFEFF4FF),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: const Color(0xFF0B3F80)),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelMedium?.copyWith(
                fontWeight: FontWeight.w900,
                color: const Color(0xFF0B3F80),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _OfferDeliveryDiagnostics extends StatelessWidget {
  const _OfferDeliveryDiagnostics({required this.metadata});

  final DriverOfferDeliveryMetadata metadata;

  @override
  Widget build(BuildContext context) {
    final confirmedBy = <String>[
      if (metadata.confirmedByRealtimeAt != null) 'realtime',
      if (metadata.confirmedBySnapshotAt != null) 'snapshot',
      if (metadata.notifiedByFcmAt != null) 'fcm',
    ].join(',');
    final lines = <String>[
      'arrivedBy=${metadata.arrivedBy.label}',
      'confirmedBy=${confirmedBy.isEmpty ? 'none' : confirmedBy}',
      'eventId=${metadata.eventId ?? 'none'}',
      'offerId=${metadata.offerId}',
      'rideId=${metadata.rideId}',
      if (metadata.driverId != null) 'driverId=${metadata.driverId}',
      if (metadata.notificationIdentity != null)
        'notificationIdentity=${metadata.notificationIdentity}',
      if (metadata.offerIdentitySource != null)
        'identitySource=${metadata.offerIdentitySource}',
    ];

    return Container(
      decoration: BoxDecoration(
        color: const Color(0xFFFFF8D8),
        border: Border.all(color: const Color(0xFFE5CC70)),
        borderRadius: BorderRadius.circular(10),
      ),
      padding: const EdgeInsets.all(10),
      child: Text(
        lines.join('\n'),
        style: Theme.of(context).textTheme.bodySmall?.copyWith(
          color: const Color(0xFF6E4D00),
          fontWeight: FontWeight.w700,
          height: 1.35,
        ),
      ),
    );
  }
}
