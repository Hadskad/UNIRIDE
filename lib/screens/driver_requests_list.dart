import 'dart:async';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../models/ride_offer.dart';
import '../services/driver_location_service.dart';
import '../services/driver_request_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';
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

  Timer? _timer;
  bool _loading = true;
  String? _error;
  List<RideOffer> _offers = const [];
  String? _acceptingRideId;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 8), (_) => _refresh());
    WidgetsBinding.instance.addPostFrameCallback((_) => _refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _timer = null;
    super.dispose();
  }

  Future<void> _refresh() async {
    final app = context.read<AppController>();
    final online = app.isOnline;
    final available = app.driverAvailable;
    if (!online) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = UserFacingMessages.noInternet;
        _offers = const [];
      });
      return;
    }

    if (!available) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'You are set to OFFLINE. Turn ONLINE to view nearby requests.';
        _offers = const [];
      });
      return;
    }

    final locationService = context.read<DriverLocationService>();
    final location = locationService.location;
    if (location == null) {
      if (mounted) {
        final msg = locationService.driverSummary.detail;
        setState(() {
          _loading = false;
          _error = msg;
          _offers = const [];
        });
      }
      return;
    }

    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final service = context.read<DriverRequestService>();
      final offers = await service.fetchAvailableRides(
        lat: location.lat,
        lng: location.lng,
      );
      if (!mounted) return;
      setState(() {
        _offers = offers;
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _offers = const [];
        _loading = false;
        _error = UserFacingMessages.forNetworkException(e);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final driverId = controller.profile?.id;
    final locationService = context.watch<DriverLocationService>();
    final driverLoc = locationService.location;
    final trackingSummary = locationService.driverSummary;
    final requestService = context.watch<DriverRequestService>();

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
            onPressed: (_loading || !controller.driverAvailable)
                ? null
                : _refresh,
            icon: const Icon(Icons.refresh),
            label: const Text('Refresh'),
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

    if (!requestService.isConfigured) {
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

    if (_loading) {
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

    if (_error != null) {
      final error = _error!;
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
                onPressed: _refresh,
                icon: const Icon(Icons.refresh),
                label: const Text('Retry'),
              ),
            ),
          ),
        ],
      );
    }

    if (_offers.isEmpty) {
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
            itemCount: _offers.length,
            separatorBuilder: (_, __) => const Divider(height: 1),
            itemBuilder: (context, index) {
              final offer = _offers[index];
              final driverToPickupMeters = driverLoc == null
                  ? null
                  : _distance.as(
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

    _timer?.cancel();
    _timer = null;

    await sessions.saveRiderActive(
      offer: offer,
      studentName: result.studentName,
      studentPhone: result.studentPhone,
      scheduledTimeLabel: offer.scheduledTimeLabel,
      fareNaira: result.fareNaira,
      driverToPickupMeters: result.driverToPickupMeters,
      routeBaseFareNaira: result.routeBaseFareNaira,
      driverPickupSurchargeNaira: result.driverPickupSurchargeNaira,
      fareMessage: result.fareMessage,
    );

    await navigator.push(
      MaterialPageRoute(
        builder: (_) => ActiveRideScreen(
          offer: offer,
          studentName: result.studentName,
          studentPhone: result.studentPhone,
          scheduledTimeLabel: offer.scheduledTimeLabel,
          fareNaira: result.fareNaira,
          driverToPickupMeters: result.driverToPickupMeters,
          routeBaseFareNaira: result.routeBaseFareNaira,
          driverPickupSurchargeNaira: result.driverPickupSurchargeNaira,
          fareMessage: result.fareMessage,
        ),
      ),
    );

    if (!mounted) return;
    _timer = Timer.periodic(const Duration(seconds: 8), (_) => _refresh());
    await _refresh();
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
    required this.driverToPickupMeters,
    required this.tripMeters,
    required this.accepting,
    required this.onAccept,
  });

  final RideOffer offer;
  final double? driverToPickupMeters;
  final double? tripMeters;
  final bool accepting;
  final VoidCallback? onAccept;

  @override
  Widget build(BuildContext context) {
    final toPickupText = _kmText(driverToPickupMeters);
    final tripText = _kmText(tripMeters);
    final scheduledTimeLabel = offer.scheduledTimeLabel?.trim();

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
                  if (scheduledTimeLabel != null &&
                      scheduledTimeLabel.isNotEmpty) ...[
                    const SizedBox(width: 8),
                    Text(
                      scheduledTimeLabel,
                      style: Theme.of(context).textTheme.labelLarge?.copyWith(
                        fontWeight: FontWeight.w900,
                        color: const Color(0xFF0B3F80),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 6),
              Text('To pickup: $toPickupText  •  Trip: $tripText'),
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
