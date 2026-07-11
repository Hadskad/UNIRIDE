import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/ride_offer.dart';
import '../services/driver_offers_realtime_service.dart';
import '../services/driver_request_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/state_panel.dart';
import 'active_ride_screen.dart';

class DriverRequestsList extends StatefulWidget {
  const DriverRequestsList({super.key});

  @override
  State<DriverRequestsList> createState() => _DriverRequestsListState();
}

class _DriverRequestsListState extends State<DriverRequestsList> {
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
    final offersRealtime = context.watch<DriverOffersRealtimeService>();
    final offers = offersRealtime.offers;
    final showOfferDiagnostics =
        !kReleaseMode || const String.fromEnvironment('APP_ENV') == 'staging';

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 6),
      child: Row(
        children: [
          Expanded(
            child: Text(
              'Ride Requests',
              style: Theme.of(context).textTheme.titleMedium,
            ),
          ),
          TextButton.icon(
            onPressed: (offersRealtime.loading || !_manualRefreshRetry.canRun)
                ? null
                : () => unawaited(_manualRefreshOffers(offersRealtime)),
            icon: const Icon(Icons.refresh),
            label: Text(_manualRefreshRetry.buttonLabel('Refresh')),
          ),
        ],
      ),
    );

    if (driverId == null) {
      return Column(
        children: [
          header,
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

    if (offersRealtime.loading) {
      return Column(
        children: [
          header,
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
          const Expanded(
            child: StatePanel(
              icon: Icons.local_activity_outlined,
              title: 'No ride requests',
              message: 'Pull to refresh, or check again in a moment.',
            ),
          ),
        ],
      );
    }

    return Column(
      children: [
        header,
        Expanded(
          child: ListView.separated(
            itemCount: offers.length,
            separatorBuilder: (_, __) => const Divider(height: 1),
            itemBuilder: (context, index) {
              final offer = offers[index];
              final accepting = _acceptingRideId == offer.id;

              return _RideOfferCard(
                offer: offer,
                deliveryMetadata: showOfferDiagnostics
                    ? offersRealtime.deliveryMetadataForOffer(offer)
                    : null,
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
    final rideAction = context.read<RideActionService>();
    final sessions = context.read<RideSessionService>();
    final navigator = Navigator.of(context);
    final result = await rideAction.acceptRide(
      rideId: rideId,
      driverId: driverId,
      driverName: profile.name,
      driverPhone: profile.phone,
      vehicleInfo: plateNumber,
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
}

class _RideOfferCard extends StatelessWidget {
  const _RideOfferCard({
    required this.offer,
    required this.deliveryMetadata,
    required this.accepting,
    required this.onAccept,
  });

  final RideOffer offer;
  final DriverOfferDeliveryMetadata? deliveryMetadata;
  final bool accepting;
  final VoidCallback? onAccept;

  @override
  Widget build(BuildContext context) {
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
