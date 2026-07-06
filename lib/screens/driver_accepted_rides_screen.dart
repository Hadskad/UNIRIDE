import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../models/ride_request.dart';
import '../services/ride_service.dart';
import '../state/app_controller.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/state_panel.dart';
import 'active_ride_screen.dart';

class DriverAcceptedRidesScreen extends StatefulWidget {
  const DriverAcceptedRidesScreen({super.key});

  @override
  State<DriverAcceptedRidesScreen> createState() =>
      _DriverAcceptedRidesScreenState();
}

class _DriverAcceptedRidesScreenState extends State<DriverAcceptedRidesScreen> {
  String? _openingRideId;
  bool _loading = true;
  String? _error;
  List<RideStatusSnapshot> _rides = const [];
  late final ManualRetryController _manualRefreshRetry =
      ManualRetryController();

  @override
  void initState() {
    super.initState();
    _manualRefreshRetry.addListener(_handleRetryStateChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_loadAcceptedRides());
    });
  }

  @override
  void dispose() {
    _manualRefreshRetry.dispose();
    super.dispose();
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final driverId = controller.profile?.id;
    final rideService = context.read<RideService>();

    final titleStyle = Theme.of(context).textTheme.titleLarge?.copyWith(
          fontWeight: FontWeight.w900,
          color: UnirideTheme.splashBlueTop,
          letterSpacing: -0.4,
        );

    return Scaffold(
      backgroundColor: Theme.of(context).colorScheme.surface,
      appBar: AppBar(
        backgroundColor: Theme.of(context).colorScheme.surface,
        foregroundColor: UnirideTheme.splashBlueTop,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        title: Text('Accepted Rides', style: titleStyle),
        actions: [
          IconButton(
            tooltip: _manualRefreshRetry.buttonLabel('Refresh'),
            onPressed: (_loading || !_manualRefreshRetry.canRun)
                ? null
                : () => unawaited(_refreshAcceptedRides()),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
          child: Column(
            children: [
              if (driverId == null)
                const Expanded(
                  child: StatePanel(
                    icon: Icons.person_outline,
                    title: 'Complete your profile',
                    message: 'Set up your profile to start driver mode.',
                  ),
                )
              else if (!rideService.isConfigured)
                const Expanded(
                  child: StatePanel(
                    icon: Icons.cloud_off,
                    title: 'Driver service unavailable',
                    message:
                        'This build is missing driver networking.\n\nPlease update the app or contact support.',
                  ),
                )
              else if (!controller.isOnline)
                const Expanded(
                  child: StatePanel(
                    icon: Icons.wifi_off,
                    title: 'No internet connection',
                    message: UserFacingMessages.noInternet,
                  ),
                )
              else if (_loading)
                const Expanded(
                  child: StatePanel(
                    icon: Icons.hourglass_top,
                    title: 'Loading accepted rides...',
                  ),
                )
              else if (_error != null)
                Expanded(
                  child: StatePanel(
                    icon: Icons.error_outline,
                    title: 'Could not load accepted rides',
                    message: _error,
                    action: TextButton.icon(
                      onPressed: _manualRefreshRetry.canRun
                          ? () => unawaited(_refreshAcceptedRides())
                          : null,
                      icon: const Icon(Icons.refresh),
                      label: Text(_manualRefreshRetry.buttonLabel('Retry')),
                    ),
                  ),
                )
              else if (_rides.isEmpty)
                const Expanded(
                  child: StatePanel(
                    icon: Icons.assignment_turned_in_outlined,
                    title: 'No accepted rides',
                    message:
                        'Accepted rides will appear here after you take them.',
                  ),
                )
              else
                Expanded(
                  child: ListView.separated(
                    itemCount: _rides.length,
                    separatorBuilder: (_, __) => const Divider(height: 1),
                    itemBuilder: (context, index) {
                      final ride = _rides[index];
                      final opening = _openingRideId == ride.rideId;
                      return _AcceptedRideCard(
                        ride: ride,
                        opening: opening,
                        onTap: opening ? null : () => _openRide(ride),
                      );
                    },
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _refreshAcceptedRides() async {
    await _manualRefreshRetry.run(() async {
      await _loadAcceptedRides();
      return _error == null;
    });
  }

  Future<void> _loadAcceptedRides() async {
    final controller = context.read<AppController>();
    final rideService = context.read<RideService>();

    if (!controller.isOnline) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = UserFacingMessages.noInternet;
        _rides = const [];
      });
      return;
    }

    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final rides = await rideService.fetchCurrentDriverAcceptedRides();
      if (!mounted) return;
      setState(() {
        _rides = rides;
        _error = null;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = UserFacingMessages.forNetworkException(error);
        _rides = const [];
      });
    } finally {
      if (!mounted) return;
      setState(() {
        _loading = false;
      });
    }
  }

  Future<void> _openRide(RideStatusSnapshot ride) async {
    if (_openingRideId != null) return;
    final offer = rideOfferFromSnapshot(ride);

    if (mounted) {
      setState(() => _openingRideId = ride.rideId);
    }

    try {
      await Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => ActiveRideScreen(
            offer: offer,
            studentName: ride.studentName,
            studentPhone: ride.studentPhone,
            scheduledTimeLabel: ride.scheduledTimeLabel,
            fareNaira: ride.fareNaira,
            driverToPickupMeters: ride.driverToPickupMeters,
            routeBaseFareNaira: ride.routeBaseFareNaira,
            driverPickupSurchargeNaira: ride.driverPickupSurchargeNaira,
            fareMessage: ride.fareMessage,
            passengers: ride.passengers,
          ),
        ),
      );
    } finally {
      if (!mounted) return;
      setState(() => _openingRideId = null);
    }
  }
}

class _AcceptedRideCard extends StatelessWidget {
  const _AcceptedRideCard({
    required this.ride,
    required this.opening,
    required this.onTap,
  });

  final RideStatusSnapshot ride;
  final bool opening;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheduledTimeLabel = scheduleDateTimeLabel(
      scheduledDate: ride.scheduledDate,
      scheduledTimeLabel: ride.scheduledTimeLabel,
    );
    final status = ride.status.trim().toLowerCase();
    final statusLabel = _statusLabel(status);
    final statusColor = _statusColor(status);
    final passengerCount = ride.passengerCount ?? ride.passengers.length;
    final seatCount = ride.seatCount ?? 1;
    final seatCapacity = ride.seatCapacity ?? 1;
    final studentName = (ride.studentName?.trim().isNotEmpty ?? false)
        ? ride.studentName!.trim()
        : 'Student';
    final subtitle = ride.rideType == 'shared'
        ? 'Passengers: $passengerCount / Seats: $seatCount/$seatCapacity'
        : 'Private ride';

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Material(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(18),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(18),
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Text(
                        '${ride.pickupName ?? ''} -> ${ride.destinationName ?? ''}',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w900,
                              color: const Color(0xFF0F172A),
                            ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    if (opening)
                      const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    else
                      const Icon(Icons.chevron_right_rounded),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  'Rider: $studentName',
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                        color: const Color(0xFF475569),
                      ),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: [
                    _StatusChip(label: statusLabel, color: statusColor),
                    if (scheduledTimeLabel.isNotEmpty)
                      _StatusChip(
                        label: scheduledTimeLabel,
                        color: const Color(0xFF0B3F80),
                      ),
                    _StatusChip(label: subtitle, color: const Color(0xFF334155)),
                  ],
                ),
                const SizedBox(height: 12),
                Text(
                  'Tap to open the active ride.',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: const Color(0xFF64748B),
                        fontWeight: FontWeight.w600,
                      ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: 0.14)),
      ),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: color,
              fontWeight: FontWeight.w800,
            ),
      ),
    );
  }
}

String _statusLabel(String status) {
  return switch (status) {
    RideRequest.statusPickedUp => 'Picked Up',
    RideRequest.statusInProgress => 'In Progress',
    RideRequest.statusAccepted => 'Accepted',
    _ => status.isEmpty ? 'Accepted' : status.replaceAll('_', ' '),
  };
}

Color _statusColor(String status) {
  return switch (status) {
    RideRequest.statusPickedUp => const Color(0xFF0E7490),
    RideRequest.statusInProgress => const Color(0xFF15803D),
    RideRequest.statusAccepted => const Color(0xFF0B3F80),
    _ => const Color(0xFF0B3F80),
  };
}
