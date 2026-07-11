import 'dart:async';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app/uniride_theme.dart';
import '../map/offline_map_view.dart';
import '../models/map_location.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/realtime/realtime_health_state.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import '../services/pickup_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_service.dart';
import '../services/ride_session_service.dart';
import '../services/student_ride_flow.dart';
import '../services/sync_service.dart';
import '../ui/formatters.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/ride_realtime_diagnostics_banner.dart';
import 'scheduled_ride_status_screen.dart';
import 'waiting_for_driver_screen.dart';

class RideMatchedScreen extends StatefulWidget {
  const RideMatchedScreen({
    super.key,
    this.versionText = 'DigiCamp',
    required this.requestId,
  });

  final String versionText;
  final String requestId;

  @override
  State<RideMatchedScreen> createState() => _RideMatchedScreenState();
}

class _RideMatchedScreenState extends State<RideMatchedScreen> {
  bool _calling = false;
  bool _pushedBackToWaiting = false;
  bool _handledCompletion = false;
  bool _clearedCancelledSession = false;
  bool _refreshInFlight = false;
  bool _redirectingScheduledRoute = false;
  late final ManualRetryController _manualRefreshRetry =
      ManualRetryController();

  @override
  void initState() {
    super.initState();
    _manualRefreshRetry.addListener(_handleRetryStateChanged);
    final sync = context.read<SyncService>();
    unawaited(sync.load(widget.requestId));
    unawaited(sync.syncPending());

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_ensureMatchedSessionAndRecover());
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
    final sync = context.watch<SyncService>();
    final request = sync.cached(widget.requestId);
    final pickupService = context.watch<PickupService>();
    final rideRealtime = context.watch<RideRealtimeService>();

    if (request == null) {
      return const Scaffold(
        backgroundColor: Colors.transparent,
        body: _RideMatchedLoading(),
      );
    }

    if (shouldUseScheduledRideStatusScreen(request)) {
      _scheduleScheduledRouteRedirect(request.id);
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }

    final riderName = (request.driverName?.trim().isNotEmpty ?? false)
        ? request.driverName!.trim()
        : 'Not available';
    final riderPhone = (request.driverPhone?.trim().isNotEmpty ?? false)
        ? request.driverPhone!.trim()
        : '';
    final vehicleInfo = request.vehicleInfo?.trim();
    final fareNaira = request.fareNaira;
    final driverToPickupMeters = request.driverToPickupMeters;
    final routeBaseFareNaira = request.routeBaseFareNaira;
    final driverPickupSurchargeNaira = request.driverPickupSurchargeNaira;
    final fareMessage = request.fareMessage;
    final driverLocation = rideRealtime.activeDriverLocation;
    final driverPoint = driverLocation == null
        ? null
        : LatLng(driverLocation.lat, driverLocation.lng);

    final canCancel =
        request.status != RideRequest.statusCompleted &&
        request.status != RideRequest.statusCancelled;

    if (!_handledCompletion && request.status == RideRequest.statusCompleted) {
      _handledCompletion = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        await sessions.clear();
        if (!mounted) return;
        await navigator.maybePop();
      });
    }

    if (!_clearedCancelledSession &&
        request.status == RideRequest.statusCancelled) {
      _clearedCancelledSession = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        await sessions.clear();
      });
    }

    if (!_pushedBackToWaiting && request.status == RideRequest.statusWaiting) {
      _pushedBackToWaiting = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        await sessions.saveStudentWaiting(request.id);
        if (!mounted) return;
        await navigator.pushReplacement(
          MaterialPageRoute(
            builder: (_) => WaitingForDriverScreen(requestId: request.id),
          ),
        );
      });
    }

    return _RideMatchedView(
      riderName: riderName,
      riderPhone: riderPhone,
      pickupName: request.pickupName,
      rideStatusText: 'Rider is on the way',
      vehicleInfo: vehicleInfo,
      fareNaira: fareNaira,
      driverToPickupMeters: driverToPickupMeters,
      routeBaseFareNaira: routeBaseFareNaira,
      driverPickupSurchargeNaira: driverPickupSurchargeNaira,
      fareMessage: fareMessage,
      hubLocations: pickupService.hubLocations,
      customLocations: pickupService.customLocations,
      driverPoint: driverPoint,
      calling: _calling,
      versionText: widget.versionText,
      canCancel: canCancel,
      refreshing: _refreshInFlight,
      onCallRider: riderPhone.isEmpty ? null : () => _callRider(riderPhone),
      onCancelRide: canCancel
          ? () => _confirmCancelRide(sync, request.id)
          : null,
      refreshLabel: _manualRefreshRetry.buttonLabel('Refresh latest state'),
      onRefreshLatest: _refreshInFlight || !_manualRefreshRetry.canRun
          ? null
          : () => unawaited(_manualRefreshNow()),
    );
  }

  Future<void> _ensureMatchedSessionAndRecover() async {
    await _ensureMatchedSession();
    if (!mounted) return;
    await _refreshNow(reason: RecoveryReason.coldStart);
  }

  Future<void> _ensureMatchedSession() async {
    final sessions = context.read<RideSessionService>();
    final request = context.read<SyncService>().cached(widget.requestId);
    if (request != null && shouldUseScheduledRideStatusScreen(request)) {
      await sessions.saveStudentScheduledStatus(widget.requestId);
      return;
    }
    final current = sessions.current;
    if (current == null ||
        current.rideId != widget.requestId ||
        current.role != RideSessionRole.student ||
        current.phase != RideSessionPhase.matched) {
      await sessions.saveStudentMatched(widget.requestId);
    }
  }

  Future<void> _manualRefreshNow() async {
    await _manualRefreshRetry.run(_refreshNow);
  }

  Future<bool> _refreshNow({
    RecoveryReason reason = RecoveryReason.manualRefresh,
  }) async {
    if (_refreshInFlight) return false;
    setState(() => _refreshInFlight = true);
    try {
      await _ensureMatchedSession();
      if (!mounted) return false;
      await context.read<RideRealtimeService>().recoverNow(
        reason: reason,
        rideIdOverride: widget.requestId,
      );
      if (!mounted) return false;
      final health = context.read<RideRealtimeService>().health;
      return health != RealtimeHealthState.degraded;
    } finally {
      if (mounted) {
        setState(() => _refreshInFlight = false);
      } else {
        _refreshInFlight = false;
      }
    }
  }

  Future<void> _confirmCancelRide(SyncService sync, String requestId) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Cancel ride?'),
          content: const Text(
            'This will cancel the ride request. You can request again anytime.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Keep ride'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Cancel ride'),
            ),
          ],
        );
      },
    );

    if (confirmed != true) return;
    if (!mounted) return;

    final sessions = context.read<RideSessionService>();
    final rideService = context.read<RideService>();
    final navigator = Navigator.of(context);
    final current = sync.cached(requestId) ?? await sync.load(requestId);
    if (current != null && current.shouldCancelViaSharedSeatEndpoint) {
      try {
        final snapshot = await rideService.cancelSharedSeat(rideId: requestId);
        if (current.isScheduled && snapshot != null) {
          await sync.upsertRemoteRide(snapshot);
        }
      } catch (e) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(UserFacingMessages.forNetworkException(e))),
        );
        return;
      }
      if (current.isScheduled &&
          sync.cached(requestId)?.status != RideRequest.statusCancelled) {
        await sync.setStatus(
          requestId: requestId,
          status: RideRequest.statusCancelled,
        );
      }
    } else {
      await sync.setStatus(
        requestId: requestId,
        status: RideRequest.statusCancelled,
      );
    }
    await sessions.clear();

    if (!mounted) return;
    navigator.pop();
  }

  Future<void> _callRider(String phone) async {
    if (_calling) return;
    final normalized = _normalizePhone(phone);
    if (normalized.isEmpty) return;

    setState(() => _calling = true);
    try {
      final uri = Uri(scheme: 'tel', path: normalized);
      final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!ok && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Could not open the phone dialer.')),
        );
      }
    } finally {
      if (mounted) setState(() => _calling = false);
    }
  }

  void _scheduleScheduledRouteRedirect(String requestId) {
    if (_redirectingScheduledRoute) return;
    _redirectingScheduledRoute = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_redirectToScheduledStatus(requestId));
    });
  }

  Future<void> _redirectToScheduledStatus(String requestId) async {
    final sessions = context.read<RideSessionService>();
    await sessions.saveStudentScheduledStatus(requestId);
    if (!mounted) return;
    await Navigator.of(context).pushReplacement(
      MaterialPageRoute(
        builder: (_) => ScheduledRideStatusScreen(requestId: requestId),
      ),
    );
  }

  static String _normalizePhone(String input) {
    final trimmed = input.trim();
    if (trimmed.isEmpty) return '';
    return trimmed.replaceAll(RegExp(r'[^0-9\\+]'), '');
  }
}

class _RideMatchedLoading extends StatelessWidget {
  const _RideMatchedLoading();

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        const DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [
                UnirideTheme.splashBlueTop,
                UnirideTheme.splashBlueBottom,
              ],
            ),
          ),
        ),
        SafeArea(
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: const [
                SizedBox(
                  width: 32,
                  height: 32,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.2,
                    color: UnirideTheme.splashGold,
                  ),
                ),
                SizedBox(height: 12),
                Text(
                  'Loading ride details…',
                  style: TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _RideMatchedView extends StatelessWidget {
  const _RideMatchedView({
    required this.riderName,
    required this.riderPhone,
    required this.pickupName,
    required this.rideStatusText,
    required this.versionText,
    required this.calling,
    required this.canCancel,
    required this.refreshing,
    required this.refreshLabel,
    required this.fareNaira,
    required this.driverToPickupMeters,
    required this.routeBaseFareNaira,
    required this.driverPickupSurchargeNaira,
    required this.fareMessage,
    required this.hubLocations,
    required this.customLocations,
    required this.driverPoint,
    this.vehicleInfo,
    this.onCallRider,
    this.onCancelRide,
    this.onRefreshLatest,
  });

  final String riderName;
  final String riderPhone;
  final String pickupName;
  final String rideStatusText;
  final String versionText;
  final bool calling;
  final bool canCancel;
  final bool refreshing;
  final String refreshLabel;
  final int? fareNaira;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final String? fareMessage;
  final List<MapLocation> hubLocations;
  final List<MapLocation> customLocations;
  final LatLng? driverPoint;
  final String? vehicleInfo;
  final VoidCallback? onCallRider;
  final VoidCallback? onCancelRide;
  final VoidCallback? onRefreshLatest;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Scaffold(
      backgroundColor: Colors.transparent,
      body: Stack(
        fit: StackFit.expand,
        children: [
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  UnirideTheme.splashBlueTop,
                  UnirideTheme.splashBlueBottom,
                ],
              ),
            ),
          ),
          SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 28, 20, 18),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 520),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        'RIDE MATCHED!',
                        textAlign: TextAlign.center,
                        style: base.textTheme.displaySmall?.copyWith(
                          color: Colors.white,
                          fontWeight: FontWeight.w300,
                          letterSpacing: 1.2,
                        ),
                      ),
                      const SizedBox(height: 14),
                      Center(
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 20,
                            vertical: 10,
                          ),
                          decoration: BoxDecoration(
                            color: UnirideTheme.splashGold,
                            borderRadius: BorderRadius.circular(999),
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.18),
                                blurRadius: 18,
                                offset: const Offset(0, 10),
                              ),
                            ],
                          ),
                          child: Text(
                            rideStatusText,
                            style: base.textTheme.titleMedium?.copyWith(
                              color: Colors.black,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 26),
                      Align(
                        alignment: Alignment.center,
                        child: TextButton.icon(
                          onPressed: onRefreshLatest,
                          icon: refreshing
                              ? const SizedBox(
                                  width: 16,
                                  height: 16,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Icon(Icons.refresh),
                          label: Text(
                            refreshing
                                ? 'Refreshing latest state'
                                : refreshLabel,
                          ),
                          style: TextButton.styleFrom(
                            foregroundColor: Colors.white,
                            textStyle: const TextStyle(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      const RideRealtimeDiagnosticsBanner(),
                      const SizedBox(height: 10),
                      _RideMapCard(
                        pickupName: pickupName,
                        hubLocations: hubLocations,
                        customLocations: customLocations,
                        driverPoint: driverPoint,
                      ),
                      const SizedBox(height: 16),
                      _FareCard(
                        fareNaira: fareNaira,
                        driverToPickupMeters: driverToPickupMeters,
                        routeBaseFareNaira: routeBaseFareNaira,
                        driverPickupSurchargeNaira: driverPickupSurchargeNaira,
                        fareMessage: fareMessage,
                      ),
                      const SizedBox(height: 18),
                      _RiderCard(
                        riderName: riderName,
                        riderPhone: riderPhone,
                        vehicleInfo: vehicleInfo,
                        calling: calling,
                        onCallRider: onCallRider,
                        canCancel: canCancel,
                        onCancelRide: onCancelRide,
                        versionText: versionText,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _FareCard extends StatelessWidget {
  const _FareCard({
    required this.fareNaira,
    required this.driverToPickupMeters,
    required this.routeBaseFareNaira,
    required this.driverPickupSurchargeNaira,
    required this.fareMessage,
  });

  final int? fareNaira;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final String? fareMessage;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final totalMeters = _legacyMetersOrNull();
    final pickupToDestinationMeters = _legacyMetersOrNull();
    final hasFareMessage = fareMessage != null && fareMessage!.isNotEmpty;
    final fareText = fareNaira == null
        ? (hasFareMessage
              ? 'Please call driver for pricing'
              : 'Calculating fare...')
        : formatNaira(fareNaira!);

    String? breakdown;
    if (DateTime.now().microsecondsSinceEpoch < 0) {
      breakdown =
          'To pickup: ${formatKmFromMeters(driverToPickupMeters!)}  â€¢  Trip: ${formatKmFromMeters(pickupToDestinationMeters!)}';
    } else if (DateTime.now().microsecondsSinceEpoch < 0) {
      breakdown = 'Distance: ${formatKmFromMeters(totalMeters!)}';
    }

    return Card(
      elevation: 14,
      shadowColor: Colors.black.withValues(alpha: 0.18),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Fare',
              style: base.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              fareText,
              style: base.textTheme.headlineSmall?.copyWith(
                fontWeight: FontWeight.w900,
              ),
            ),
            if (breakdown != null) ...[
              const SizedBox(height: 6),
              Text(
                breakdown,
                style: base.textTheme.bodyMedium?.copyWith(
                  color: Colors.black.withValues(alpha: 0.65),
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
            if (routeBaseFareNaira != null) ...[
              const SizedBox(height: 6),
              Text(
                'Route fare: ${formatNaira(routeBaseFareNaira!)}',
                style: base.textTheme.bodyMedium?.copyWith(
                  color: Colors.black.withValues(alpha: 0.65),
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
            if (driverPickupSurchargeNaira != null) ...[
              const SizedBox(height: 4),
              Text(
                'Driver pickup charge: ${formatNaira(driverPickupSurchargeNaira!)}',
                style: base.textTheme.bodyMedium?.copyWith(
                  color: Colors.black.withValues(alpha: 0.65),
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
            if (driverToPickupMeters != null) ...[
              const SizedBox(height: 4),
              Text(
                'Driver to pickup: ${formatKmFromMeters(driverToPickupMeters!)}',
                style: base.textTheme.bodyMedium?.copyWith(
                  color: Colors.black.withValues(alpha: 0.65),
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
            if (hasFareMessage) ...[
              const SizedBox(height: 8),
              Text(
                fareMessage!,
                style: base.textTheme.bodyMedium?.copyWith(
                  color: const Color(0xFF8A4B08),
                  fontWeight: FontWeight.w800,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

double? _legacyMetersOrNull() {
  return null;
}

class _RideMapCard extends StatelessWidget {
  const _RideMapCard({
    required this.pickupName,
    required this.hubLocations,
    required this.customLocations,
    required this.driverPoint,
  });

  final String pickupName;
  final List<MapLocation> hubLocations;
  final List<MapLocation> customLocations;
  final LatLng? driverPoint;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Container(
      height: 280,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(26),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        fit: StackFit.expand,
        children: [
          OfflineMapView(
            hubLocations: hubLocations,
            customLocations: customLocations,
            enableInternalUserTracking: true,
            externalDriverPoint: driverPoint,
            externalDriverLabel: 'Driver',
            enablePickupSelection: false,
          ),
          Positioned(
            left: 12,
            right: 12,
            bottom: 12,
            child: DecoratedBox(
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: 0.62),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: Colors.white.withValues(alpha: 0.20)),
              ),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 10,
                ),
                child: Text(
                  'Pickup: $pickupName',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: base.textTheme.titleMedium?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _RiderCard extends StatelessWidget {
  const _RiderCard({
    required this.riderName,
    required this.riderPhone,
    required this.vehicleInfo,
    required this.calling,
    required this.onCallRider,
    required this.canCancel,
    required this.onCancelRide,
    required this.versionText,
  });

  final String riderName;
  final String riderPhone;
  final String? vehicleInfo;
  final bool calling;
  final VoidCallback? onCallRider;
  final bool canCancel;
  final VoidCallback? onCancelRide;
  final String versionText;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final initials = _initials(riderName);
    final vehicleLine = vehicleInfo?.trim();

    return Card(
      elevation: 16,
      shadowColor: Colors.black.withValues(alpha: 0.22),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(34)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(22, 22, 22, 18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: CircleAvatar(
                radius: 44,
                backgroundColor: Colors.black.withValues(alpha: 0.18),
                foregroundColor: Colors.black.withValues(alpha: 0.55),
                child: Text(
                  initials,
                  style: base.textTheme.headlineLarge?.copyWith(
                    fontWeight: FontWeight.w300,
                  ),
                ),
              ),
            ),
            const SizedBox(height: 14),
            Text(
              riderName,
              textAlign: TextAlign.center,
              style: base.textTheme.headlineSmall?.copyWith(
                fontWeight: FontWeight.w500,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              vehicleLine == null || vehicleLine.isEmpty
                  ? riderPhone
                  : 'Plate: $vehicleLine • $riderPhone',
              textAlign: TextAlign.center,
              style: base.textTheme.titleMedium?.copyWith(
                color: Colors.black.withValues(alpha: 0.55),
              ),
            ),
            const SizedBox(height: 18),
            SizedBox(
              height: 56,
              child: FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFF2E7D32),
                  foregroundColor: Colors.white,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(20),
                  ),
                  textStyle: const TextStyle(
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1.0,
                  ),
                ),
                onPressed: calling ? null : onCallRider,
                child: calling
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('CALL RIDER'),
              ),
            ),
            const SizedBox(height: 12),
            if (canCancel)
              TextButton(
                onPressed: onCancelRide,
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFFD32F2F),
                  textStyle: const TextStyle(fontWeight: FontWeight.w700),
                ),
                child: const Text('Cancel Ride'),
              ),
            const SizedBox(height: 6),
            Text(
              versionText,
              textAlign: TextAlign.center,
              style: base.textTheme.labelSmall?.copyWith(
                color: Colors.black.withValues(alpha: 0.45),
              ),
            ),
          ],
        ),
      ),
    );
  }

  static String _initials(String name) {
    final parts = name
        .trim()
        .split(RegExp(r'\\s+'))
        .where((p) => p.isNotEmpty)
        .toList();
    if (parts.isEmpty) return '';
    if (parts.length == 1) {
      return parts.first.characters.take(2).toString().toUpperCase();
    }
    final first = parts.first.characters.first.toString();
    final last = parts.last.characters.first.toString();
    return (first + last).toUpperCase();
  }
}
