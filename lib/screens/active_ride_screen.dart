import 'dart:async';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app/uniride_theme.dart';
import '../map/map_controller.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/realtime/realtime_health_state.dart';
import '../models/ride_offer.dart';
import '../models/ride_passenger.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import '../services/driver_location_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';
import '../ui/formatters.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/driver_tracking_panel.dart';
import '../widgets/ride_realtime_diagnostics_banner.dart';

// Temporary rollback: keep the unfinished passenger no-show flow unreachable
// from the driver UI without changing surrounding ride contracts.
const bool _scheduledPassengerNoShowUiEnabled = false;

class ActiveRideScreen extends StatefulWidget {
  const ActiveRideScreen({
    super.key,
    required this.offer,
    this.studentName,
    this.studentPhone,
    this.pickupDetail,
    this.scheduledTimeLabel,
    this.fareNaira,
    this.driverToPickupMeters,
    this.routeBaseFareNaira,
    this.driverPickupSurchargeNaira,
    this.fareMessage,
    this.passengers = const [],
    this.versionText = 'Uniride',
  });

  final RideOffer offer;
  final String? studentName;
  final String? studentPhone;
  final String? pickupDetail;
  final String? scheduledTimeLabel;
  final int? fareNaira;
  final double? driverToPickupMeters;
  final int? routeBaseFareNaira;
  final int? driverPickupSurchargeNaira;
  final String? fareMessage;
  final List<RidePassenger> passengers;
  final String versionText;

  @override
  State<ActiveRideScreen> createState() => _ActiveRideScreenState();
}

class _ActiveRideScreenState extends State<ActiveRideScreen> {
  static const _statusCompleted = 'completed';
  static const _statusWaiting = 'waiting';

  late final OfflineMapController _mapController = OfflineMapController(
    assetMbtilesPath: 'assets/mbtiles/unimaid-2.mbtiles',
  );
  late final Future<OfflineMapTileConfig> _tileConfigFuture = _mapController
      .initTileConfig(requestedMinZoom: 14, requestedMaxZoom: 18);

  bool _updating = false;
  bool _calling = false;
  bool _refreshingDetails = false;
  bool _allowExit = false;
  bool _sessionBootstrapped = false;
  Timer? _noShowUiTimer;
  bool _noShowUiTimerPeriodic = false;
  int? _noShowUiWakeAtMs;
  late final ManualRetryController _manualRefreshRetry =
      ManualRetryController();
  bool _handledSessionExit = false;
  final Set<String> _passengerNoShowUpdates = <String>{};

  String? _studentName;
  String? _studentPhone;
  int? _fareNaira;
  double? _driverToPickupMeters;
  int? _routeBaseFareNaira;
  int? _driverPickupSurchargeNaira;
  String? _fareMessage;

  @override
  void initState() {
    super.initState();
    _manualRefreshRetry.addListener(_handleRetryStateChanged);
    _studentName = widget.studentName;
    _studentPhone = widget.studentPhone;
    _fareNaira = widget.fareNaira;
    _driverToPickupMeters = widget.driverToPickupMeters;
    _routeBaseFareNaira = widget.routeBaseFareNaira;
    _driverPickupSurchargeNaira = widget.driverPickupSurchargeNaira;
    _fareMessage = widget.fareMessage;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_ensureActiveSessionAndRecover());
    });
  }

  @override
  void dispose() {
    _manualRefreshRetry.dispose();
    _noShowUiTimer?.cancel();
    _mapController.dispose();
    super.dispose();
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  List<RidePassenger> _displayPassengers({
    required RiderActiveSessionData? activeData,
    required String fallbackName,
    required String fallbackPhone,
  }) {
    if (activeData?.passengers.isNotEmpty == true) {
      return activeData!.passengers;
    }
    if (widget.passengers.isNotEmpty) {
      return widget.passengers;
    }
    return [
      RidePassenger(
        studentName: fallbackName,
        studentPhone: fallbackPhone,
        seatCount: 1,
      ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final sessions = context.watch<RideSessionService>();
    final activeData = _activeSessionData(sessions.current);
    if (_sessionBootstrapped && activeData == null) {
      _scheduleSessionExit();
    }

    final offer = activeData?.offer ?? widget.offer;
    final controller = context.watch<AppController>();
    final locationService = context.watch<DriverLocationService>();
    final driverLoc = locationService.location;
    final trackingSummary = locationService.driverSummary;

    final activeStudentName = activeData?.studentName ?? _studentName;
    final activeStudentPhone = activeData?.studentPhone ?? _studentPhone;
    final activeScheduledTimeLabel =
        activeData?.scheduledTimeLabel ?? widget.scheduledTimeLabel;
    final studentName = (activeStudentName?.trim().isNotEmpty ?? false)
        ? activeStudentName!.trim()
        : 'Not available';
    final studentPhone = (activeStudentPhone?.trim().isNotEmpty ?? false)
        ? activeStudentPhone!.trim()
        : '';

    final pickupDetail = (widget.pickupDetail?.trim().isNotEmpty ?? false)
        ? widget.pickupDetail!.trim()
        : 'Drop-off: ${offer.destinationName}';
    final scheduledTimeLabel = scheduleDateTimeLabel(
      scheduledDate: offer.scheduledDate,
      scheduledTimeLabel: activeScheduledTimeLabel ?? offer.scheduledTimeLabel,
    );
    final displayPassengers = _displayPassengers(
      activeData: activeData,
      fallbackName: studentName,
      fallbackPhone: studentPhone,
    );
    final pickupDueForNoShow =
        _scheduledPassengerNoShowUiEnabled &&
        offer.scheduleType == RideRequest.scheduleTypeScheduled &&
        offer.scheduledDepartureAt != null &&
        DateTime.now().millisecondsSinceEpoch >= offer.scheduledDepartureAt!;
    _reconcileNoShowUiTimer(
      scheduledDepartureAtMs: offer.scheduledDepartureAt,
      passengers: displayPassengers,
    );

    return PopScope<void>(
      canPop: _allowExit,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop || !mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Use Complete Ride or Cancel Ride to finish this trip.',
            ),
          ),
        );
      },
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: AppBar(
          automaticallyImplyLeading: false,
          backgroundColor: Colors.transparent,
          foregroundColor: Colors.white,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          leading: IconButton(
            tooltip: 'Back to Home',
            onPressed: _navigateToHomeScreen,
            icon: const Icon(Icons.arrow_back_rounded),
          ),
          title: const Text(
            'ACTIVE RIDE',
            style: TextStyle(fontWeight: FontWeight.w900, letterSpacing: 0.6),
          ),
        ),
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
            _BackgroundMap(
              tileConfigFuture: _tileConfigFuture,
              pickup: LatLng(offer.pickupLat, offer.pickupLng),
              driver: driverLoc == null
                  ? null
                  : LatLng(driverLoc.lat, driverLoc.lng),
            ),
            SafeArea(
              top: false,
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 18),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 520),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _SyncStatusRow(
                          online: controller.isOnline,
                          refreshLabel: _manualRefreshRetry.buttonLabel(
                            'Refresh',
                          ),
                          onRefresh:
                              controller.isOnline &&
                                  !_refreshingDetails &&
                                  _manualRefreshRetry.canRun
                              ? () => unawaited(_manualRefreshSnapshot())
                              : null,
                        ),
                        // const SizedBox(height: 10),
                        // const RideRealtimeDiagnosticsBanner(),
                        // const SizedBox(height: 10),
                        // DriverTrackingPanel(
                        //   summary: trackingSummary,
                        //   compact: true,
                        // ),
                        // const SizedBox(height: 10),
                        _PickupCard(
                          pickupName: offer.pickupName,
                          pickupDetail: pickupDetail,
                        ),
                        const SizedBox(height: 14),
                        _FareCard(
                          fareNaira: activeData?.fareNaira ?? _fareNaira,
                          driverToPickupMeters:
                              activeData?.driverToPickupMeters ??
                              _driverToPickupMeters,
                          routeBaseFareNaira:
                              activeData?.routeBaseFareNaira ??
                              _routeBaseFareNaira,
                          driverPickupSurchargeNaira:
                              activeData?.driverPickupSurchargeNaira ??
                              _driverPickupSurchargeNaira,
                          fareMessage: activeData?.fareMessage ?? _fareMessage,
                        ),
                        if (scheduledTimeLabel.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          _ScheduleCard(scheduledTimeLabel: scheduledTimeLabel),
                        ],
                        const SizedBox(height: 10),
                        _PassengerCard(
                          passengers: displayPassengers,
                          calling: _calling,
                          onCall: _calling ? null : _callPhone,
                          showNoShowActions: pickupDueForNoShow,
                          updatingPassengerIds: _passengerNoShowUpdates,
                          onStartNoShowGrace: _startPassengerNoShowGrace,
                          onMarkNoShow: _markPassengerNoShow,
                        ),
                        const SizedBox(height: 12),
                        
                        SizedBox(
                          height: 56,
                          child: FilledButton.icon(
                            style: FilledButton.styleFrom(
                              backgroundColor: const Color(0xFF0B3F80),
                              foregroundColor: Colors.white,
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(18),
                              ),
                              textStyle: const TextStyle(
                                fontWeight: FontWeight.w900,
                                letterSpacing: 0.8,
                              ),
                              elevation: 8,
                              shadowColor: Colors.black.withValues(alpha: 0.18),
                            ),
                            onPressed: _updating
                                ? null
                                : () => _setStatus(_statusCompleted),
                            icon: _updating
                                ? const SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                      color: Colors.white,
                                    ),
                                  )
                                : const Icon(Icons.check_circle_outline),
                            label: const Text('COMPLETE RIDE'),
                          ),
                        ),
                        const SizedBox(height: 10),
                        SizedBox(
                          height: 50,
                          child: OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              foregroundColor: Colors.white,
                              side: BorderSide(
                                color: Colors.white.withValues(alpha: 0.35),
                              ),
                              backgroundColor: Colors.white.withValues(
                                alpha: 0.06,
                              ),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(16),
                              ),
                              textStyle: const TextStyle(
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            onPressed: _updating ? null : _confirmCancelRide,
                            child: const Text('Cancel Ride'),
                          ),
                        ),
                        const SizedBox(height: 10),
                        Text(
                          widget.versionText,
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.labelSmall
                              ?.copyWith(
                                color: Colors.white.withValues(alpha: 0.7),
                                fontWeight: FontWeight.w700,
                              ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _setStatus(String next) async {
    if (_updating) return;
    setState(() => _updating = true);
    final rideAction = context.read<RideActionService>();
    final app = context.read<AppController>();
    final sessions = context.read<RideSessionService>();
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);

    final ok = await rideAction.updateRideStatus(
      rideId: widget.offer.id,
      status: next,
    );
    if (!mounted) return;

    setState(() => _updating = false);
    if (!ok) {
      final online = app.isOnline;
      final msg = online
          ? UserFacingMessages.backendUnavailable
          : UserFacingMessages.noInternet;
      messenger.showSnackBar(SnackBar(content: Text(msg)));
      return;
    }

    if (next == _statusCompleted) {
      if (mounted) {
        setState(() => _allowExit = true);
      } else {
        _allowExit = true;
      }
      await sessions.clear();
      await _allowAndPop(navigator);
    }
  }

  Future<void> _confirmCancelRide() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Cancel ride?'),
        content: const Text(
          'This will release the request back to nearby drivers.',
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
      ),
    );

    if (confirmed != true) return;
    await _cancelRideToWaiting();
  }

  Future<void> _cancelRideToWaiting() async {
    if (_updating) return;
    final app = context.read<AppController>();
    final rideAction = context.read<RideActionService>();
    final sessions = context.read<RideSessionService>();
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final driverId = app.profile?.id;
    if (driverId == null || driverId.trim().isEmpty) {
      messenger.showSnackBar(
        const SnackBar(content: Text('Driver profile is missing.')),
      );
      return;
    }

    setState(() => _updating = true);
    final ok = await rideAction.updateRideStatus(
      rideId: widget.offer.id,
      status: _statusWaiting,
      driverId: driverId,
    );
    if (!mounted) return;
    setState(() => _updating = false);

    if (!ok) {
      final online = app.isOnline;
      final msg = online
          ? UserFacingMessages.backendUnavailable
          : UserFacingMessages.noInternet;
      messenger.showSnackBar(SnackBar(content: Text(msg)));
      return;
    }

    if (mounted) {
      setState(() => _allowExit = true);
    } else {
      _allowExit = true;
    }
    await sessions.clear();
    await _allowAndPop(navigator);
  }

  Future<void> _allowAndPop(NavigatorState navigator) async {
    if (!_allowExit && mounted) {
      setState(() => _allowExit = true);
      await Future<void>.delayed(Duration.zero);
    }
    if (!mounted) return;
    navigator.pop();
  }

  Future<void> _navigateToHomeScreen() async {
    final navigator = Navigator.of(context);
    if (mounted) {
      setState(() => _allowExit = true);
      await Future<void>.delayed(Duration.zero);
    } else {
      _allowExit = true;
    }
    if (!mounted) return;
    navigator.popUntil((route) => route.isFirst);
  }

  Future<void> _callPhone(String phone) async {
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

  Future<void> _startPassengerNoShowGrace(RidePassenger passenger) async {
    final passengerId = passenger.id?.trim();
    if (passengerId == null || passengerId.isEmpty) return;
    if (_passengerNoShowUpdates.contains(passengerId)) return;

    setState(() => _passengerNoShowUpdates.add(passengerId));
    final rideAction = context.read<RideActionService>();
    final app = context.read<AppController>();
    final messenger = ScaffoldMessenger.of(context);
    try {
      final result = await rideAction.startPassengerNoShowGrace(
        rideId: widget.offer.id,
        passengerId: passengerId,
      );
      if (!mounted) return;
      if (!result.ok) {
        final msg = result.message?.trim().isNotEmpty == true
            ? result.message!.trim()
            : app.isOnline
            ? UserFacingMessages.backendUnavailable
            : UserFacingMessages.noInternet;
        messenger.showSnackBar(SnackBar(content: Text(msg)));
        return;
      }
      final updatedPassenger =
          result.passenger ??
          passenger.copyWith(noShowGraceEndsAtMs: result.graceWindowEndsAt);
      await _persistPassengerUpdate(updatedPassenger);
      await _recoverRideSnapshot(reason: RecoveryReason.manualRefresh);
    } finally {
      if (mounted) {
        setState(() => _passengerNoShowUpdates.remove(passengerId));
      } else {
        _passengerNoShowUpdates.remove(passengerId);
      }
    }
  }

  Future<void> _markPassengerNoShow(RidePassenger passenger) async {
    final passengerId = passenger.id?.trim();
    if (passengerId == null || passengerId.isEmpty) return;
    if (_passengerNoShowUpdates.contains(passengerId)) return;

    setState(() => _passengerNoShowUpdates.add(passengerId));
    final rideAction = context.read<RideActionService>();
    final app = context.read<AppController>();
    final messenger = ScaffoldMessenger.of(context);
    try {
      final result = await rideAction.markPassengerNoShow(
        rideId: widget.offer.id,
        passengerId: passengerId,
      );
      if (!mounted) return;
      if (!result.ok) {
        final msg = result.message?.trim().isNotEmpty == true
            ? result.message!.trim()
            : app.isOnline
            ? 'The 5-minute grace window has not finished yet.'
            : UserFacingMessages.noInternet;
        messenger.showSnackBar(SnackBar(content: Text(msg)));
        return;
      }
      final updatedPassenger =
          result.passenger ??
          passenger.copyWith(status: RideRequest.statusMissed);
      await _persistPassengerUpdate(updatedPassenger);
      await _recoverRideSnapshot(reason: RecoveryReason.manualRefresh);
    } finally {
      if (mounted) {
        setState(() => _passengerNoShowUpdates.remove(passengerId));
      } else {
        _passengerNoShowUpdates.remove(passengerId);
      }
    }
  }

  static String _normalizePhone(String input) {
    final trimmed = input.trim();
    if (trimmed.isEmpty) return '';
    return trimmed.replaceAll(RegExp(r'[^0-9\\+]'), '');
  }

  Future<void> _ensureActiveSessionAndRecover() async {
    await _persistRideSession();
    if (!mounted) return;
    setState(() => _sessionBootstrapped = true);
    await _recoverRideSnapshot(reason: RecoveryReason.coldStart);
  }

  Future<void> _manualRefreshSnapshot() async {
    await _manualRefreshRetry.run(() => _recoverRideSnapshot(showError: true));
  }

  Future<bool> _recoverRideSnapshot({
    RecoveryReason reason = RecoveryReason.manualRefresh,
    bool showError = false,
  }) async {
    if (_refreshingDetails) return false;
    if (!context.read<AppController>().isOnline) return false;

    setState(() => _refreshingDetails = true);
    try {
      await context.read<RideRealtimeService>().recoverNow(
        reason: reason,
        rideIdOverride: widget.offer.id,
      );
      if (!mounted) return false;
      final health = context.read<RideRealtimeService>().health;
      return health != RealtimeHealthState.degraded;
    } catch (e) {
      if (!mounted) return false;
      if (showError) {
        final online = context.read<AppController>().isOnline;
        final msg = online
            ? UserFacingMessages.forNetworkException(e)
            : UserFacingMessages.noInternet;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(msg)));
      }
      return false;
    } finally {
      if (mounted) setState(() => _refreshingDetails = false);
    }
  }

  RiderActiveSessionData? _activeSessionData(RideSession? session) {
    if (session == null ||
        session.role != RideSessionRole.rider ||
        session.phase != RideSessionPhase.active ||
        session.rideId != widget.offer.id) {
      return null;
    }
    return session.riderActiveData;
  }

  void _scheduleSessionExit() {
    if (_handledSessionExit || _allowExit) return;
    _handledSessionExit = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _allowExit) return;
      unawaited(_handleRemoteSessionExit());
    });
  }

  Future<void> _handleRemoteSessionExit() async {
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final exitStatus = context.read<RideRealtimeService>().lastRiderExitStatus;
    if (exitStatus == RideRequest.statusCancelled) {
      messenger.showSnackBar(
        const SnackBar(content: Text('Ride was cancelled by the student.')),
      );
    }
    await _allowAndPop(navigator);
  }

  Future<void> _persistRideSession() {
    final sessions = context.read<RideSessionService>();
    return sessions.saveRiderActive(
      offer: widget.offer,
      studentName: _studentName,
      studentPhone: _studentPhone,
      scheduledTimeLabel: widget.scheduledTimeLabel,
      fareNaira: _fareNaira,
      driverToPickupMeters: _driverToPickupMeters,
      routeBaseFareNaira: _routeBaseFareNaira,
      driverPickupSurchargeNaira: _driverPickupSurchargeNaira,
      fareMessage: _fareMessage,
      passengers: widget.passengers,
    );
  }

  void _reconcileNoShowUiTimer({
    required int? scheduledDepartureAtMs,
    required List<RidePassenger> passengers,
  }) {
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final hasVisibleCountdown = passengers.any((passenger) {
      final status = passenger.status?.trim().toLowerCase();
      return (status == null || status.isEmpty || status == 'active') &&
          passenger.noShowGraceEndsAtMs != null &&
          passenger.noShowGraceEndsAtMs! > nowMs;
    });

    if (hasVisibleCountdown) {
      if (_noShowUiTimerPeriodic && (_noShowUiTimer?.isActive ?? false)) {
        return;
      }
      _noShowUiTimer?.cancel();
      _noShowUiWakeAtMs = null;
      _noShowUiTimerPeriodic = true;
      _noShowUiTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
      return;
    }

    final shouldWakeAtPickup =
        scheduledDepartureAtMs != null && scheduledDepartureAtMs > nowMs;
    if (shouldWakeAtPickup) {
      if (!_noShowUiTimerPeriodic &&
          _noShowUiWakeAtMs == scheduledDepartureAtMs &&
          (_noShowUiTimer?.isActive ?? false)) {
        return;
      }
      _noShowUiTimer?.cancel();
      _noShowUiTimerPeriodic = false;
      _noShowUiWakeAtMs = scheduledDepartureAtMs;
      _noShowUiTimer = Timer(
        Duration(milliseconds: scheduledDepartureAtMs - nowMs),
        () {
          _noShowUiWakeAtMs = null;
          if (mounted) setState(() {});
        },
      );
      return;
    }

    if (_noShowUiTimer != null) {
      _noShowUiTimer?.cancel();
      _noShowUiTimer = null;
      _noShowUiTimerPeriodic = false;
      _noShowUiWakeAtMs = null;
    }
  }

  Future<void> _persistPassengerUpdate(RidePassenger updatedPassenger) async {
    final updatedPassengerId = updatedPassenger.id?.trim();
    if (updatedPassengerId == null || updatedPassengerId.isEmpty) return;

    final sessions = context.read<RideSessionService>();
    final activeData = _activeSessionData(sessions.current);
    final currentPassengers = activeData?.passengers.isNotEmpty == true
        ? activeData!.passengers
        : widget.passengers;
    if (currentPassengers.isEmpty) return;

    var matched = false;
    final nextPassengers = currentPassengers.map((passenger) {
      if (passenger.id?.trim() != updatedPassengerId) return passenger;
      matched = true;
      return updatedPassenger;
    }).toList();
    if (!matched) {
      nextPassengers.add(updatedPassenger);
    }

    final activeOffer = activeData?.offer ?? widget.offer;
    await sessions.saveRiderActive(
      offer: activeOffer,
      studentName: activeData?.studentName ?? _studentName,
      studentPhone: activeData?.studentPhone ?? _studentPhone,
      scheduledTimeLabel:
          activeData?.scheduledTimeLabel ?? widget.scheduledTimeLabel,
      fareNaira: activeData?.fareNaira ?? _fareNaira,
      driverToPickupMeters:
          activeData?.driverToPickupMeters ?? _driverToPickupMeters,
      routeBaseFareNaira: activeData?.routeBaseFareNaira ?? _routeBaseFareNaira,
      driverPickupSurchargeNaira:
          activeData?.driverPickupSurchargeNaira ?? _driverPickupSurchargeNaira,
      fareMessage: activeData?.fareMessage ?? _fareMessage,
      passengers: nextPassengers,
      stateVersion: activeData?.stateVersion,
      remoteUpdatedAtMs: activeData?.remoteUpdatedAtMs,
    );
  }
}

class _BackgroundMap extends StatelessWidget {
  const _BackgroundMap({
    required this.tileConfigFuture,
    required this.pickup,
    required this.driver,
  });

  final Future<OfflineMapTileConfig> tileConfigFuture;
  final LatLng pickup;
  final LatLng? driver;

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<OfflineMapTileConfig>(
      future: tileConfigFuture,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const SizedBox.shrink();
        }
        if (snapshot.hasError || snapshot.data == null) {
          return const SizedBox.shrink();
        }

        final config = snapshot.data!;
        final tileProvider = config.tileProvider;
        final center = driver ?? pickup;

        final markers = <Marker>[
          Marker(
            point: pickup,
            width: 44,
            height: 44,
            alignment: Alignment.topCenter,
            child: const Icon(
              Icons.place,
              color: UnirideTheme.splashGold,
              size: 34,
            ),
          ),
          if (driver != null)
            Marker(
              point: driver!,
              width: 44,
              height: 44,
              alignment: Alignment.center,
              child: const Icon(
                Icons.directions_car,
                color: Colors.white,
                size: 26,
              ),
            ),
        ];

        return AbsorbPointer(
          child: Stack(
            fit: StackFit.expand,
            children: [
              FlutterMap(
                options: MapOptions(
                  initialCenter: center,
                  initialZoom: (16.0).clamp(config.minZoom, config.maxZoom),
                  minZoom: config.minZoom,
                  maxZoom: config.maxZoom,
                ),
                children: [
                  TileLayer(
                    urlTemplate: 'mbtiles://{z}/{x}/{y}.png',
                    tileProvider: tileProvider,
                    minZoom: config.minZoom,
                    maxZoom: config.maxZoom,
                    minNativeZoom: config.minNativeZoom,
                    maxNativeZoom: config.maxNativeZoom,
                    tileDisplay: const TileDisplay.instantaneous(),
                  ),
                  MarkerLayer(markers: markers),
                ],
              ),
              BackdropFilter(
                filter: ImageFilter.blur(sigmaX: 1.2, sigmaY: 1.2),
                child: Container(
                  color: const Color(0xFF0B4F9B).withValues(alpha: 0.60),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _SyncStatusRow extends StatelessWidget {
  const _SyncStatusRow({
    required this.online,
    required this.refreshLabel,
    required this.onRefresh,
  });

  final bool online;
  final String refreshLabel;
  final VoidCallback? onRefresh;

  @override
  Widget build(BuildContext context) {
    return Wrap(
      alignment: WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 4,
      runSpacing: 2,
      children: [
        Text(
          online ? 'Online Mode' : 'Offline Mode',
          style: Theme.of(context).textTheme.labelLarge?.copyWith(
            color: Colors.white.withValues(alpha: 0.9),
            fontWeight: FontWeight.w800,
          ),
        ),
        TextButton.icon(
          onPressed: onRefresh,
          style: TextButton.styleFrom(
            foregroundColor: Colors.white.withValues(
              alpha: onRefresh == null ? 0.5 : 0.9,
            ),
            textStyle: const TextStyle(fontWeight: FontWeight.w800),
            visualDensity: VisualDensity.compact,
          ),
          icon: Icon(
            Icons.refresh,
            color: Colors.white.withValues(
              alpha: onRefresh == null ? 0.5 : 0.9,
            ),
            size: 18,
          ),
          label: Text(refreshLabel),
        ),
      ],
    );
  }
}

class _PassengerCard extends StatelessWidget {
  const _PassengerCard({
    required this.passengers,
    required this.calling,
    required this.onCall,
    required this.showNoShowActions,
    required this.updatingPassengerIds,
    required this.onStartNoShowGrace,
    required this.onMarkNoShow,
  });

  final List<RidePassenger> passengers;
  final bool calling;
  final ValueChanged<String>? onCall;
  final bool showNoShowActions;
  final Set<String> updatingPassengerIds;
  final ValueChanged<RidePassenger> onStartNoShowGrace;
  final ValueChanged<RidePassenger> onMarkNoShow;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Card(
      elevation: 18,
      shadowColor: Colors.black.withValues(alpha: 0.22),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              passengers.length > 1 ? 'Passengers' : 'Passenger',
              style: base.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 10),
            for (final passenger in passengers) ...[
              _PassengerRow(
                passenger: passenger,
                calling: calling,
                onCall: onCall,
                showNoShowActions: showNoShowActions,
                updating:
                    passenger.id != null &&
                    updatingPassengerIds.contains(passenger.id),
                onStartNoShowGrace: onStartNoShowGrace,
                onMarkNoShow: onMarkNoShow,
              ),
              if (passenger != passengers.last)
                Divider(color: Colors.black.withValues(alpha: 0.08)),
            ],
          ],
        ),
      ),
    );
  }
}

class _PassengerRow extends StatelessWidget {
  const _PassengerRow({
    required this.passenger,
    required this.calling,
    required this.onCall,
    required this.showNoShowActions,
    required this.updating,
    required this.onStartNoShowGrace,
    required this.onMarkNoShow,
  });

  final RidePassenger passenger;
  final bool calling;
  final ValueChanged<String>? onCall;
  final bool showNoShowActions;
  final bool updating;
  final ValueChanged<RidePassenger> onStartNoShowGrace;
  final ValueChanged<RidePassenger> onMarkNoShow;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final name = (passenger.studentName?.trim().isNotEmpty ?? false)
        ? passenger.studentName!.trim()
        : 'Not available';
    final phone = (passenger.studentPhone?.trim().isNotEmpty ?? false)
        ? passenger.studentPhone!.trim()
        : '';
    final initials = _passengerInitials(name);
    final status = passenger.status?.trim().toLowerCase();
    final passengerId = passenger.id?.trim();
    final isMissed = status == RideRequest.statusMissed;
    final isActive = status == null || status.isEmpty || status == 'active';
    final canUseNoShow =
        showNoShowActions &&
        isActive &&
        passengerId != null &&
        passengerId.isNotEmpty;
    final graceEndsAt = passenger.noShowGraceEndsAtMs;
    final graceRemaining = graceEndsAt == null
        ? Duration.zero
        : Duration(
            milliseconds: graceEndsAt - DateTime.now().millisecondsSinceEpoch,
          );
    final graceRemainingClamped = graceRemaining.isNegative
        ? Duration.zero
        : graceRemaining;
    final canMarkNoShow =
        canUseNoShow &&
        graceEndsAt != null &&
        graceRemainingClamped == Duration.zero;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: Colors.black.withValues(alpha: 0.06),
                border: Border.all(color: Colors.black.withValues(alpha: 0.08)),
              ),
              child: Center(
                child: Text(
                  initials,
                  style: base.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: Colors.black.withValues(alpha: 0.65),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    style: base.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    phone.isEmpty ? 'No phone number' : phone,
                    style: base.textTheme.bodyMedium?.copyWith(
                      color: Colors.black.withValues(alpha: 0.6),
                      fontWeight: FontWeight.w600,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
            if (isMissed) ...[
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFE4E6),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  'No-show',
                  style: base.textTheme.labelMedium?.copyWith(
                    color: const Color(0xFFBE123C),
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ] else ...[
              IconButton.filled(
                tooltip: 'Call passenger',
                onPressed: phone.isEmpty || calling || onCall == null
                    ? null
                    : () => onCall!(phone),
                icon: calling
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.call),
              ),
            ],
          ],
        ),
        if (canUseNoShow) ...[
          const SizedBox(height: 10),
          if (graceEndsAt == null)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: updating
                    ? null
                    : () => onStartNoShowGrace(passenger),
                icon: updating
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.person_off_outlined),
                label: Text(updating ? 'Sending alert...' : 'Student Not Here'),
              ),
            )
          else
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: const Color(0xFFFFFBEB),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: const Color(0xFFFDE68A)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    graceRemainingClamped == Duration.zero
                        ? 'Grace window complete'
                        : 'Grace time left: ${_formatPassengerNoShowCountdown(graceRemainingClamped)}',
                    style: base.textTheme.bodyMedium?.copyWith(
                      color: const Color(0xFF92400E),
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    height: 44,
                    child: FilledButton.icon(
                      onPressed: updating || !canMarkNoShow
                          ? null
                          : () => onMarkNoShow(passenger),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF991B1B),
                        foregroundColor: Colors.white,
                      ),
                      icon: updating
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.block_outlined),
                      label: Text(updating ? 'Updating...' : 'Mark As No-show'),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ],
    );
  }
}

String _formatPassengerNoShowCountdown(Duration duration) {
  final minutes = duration.inMinutes.remainder(60).toString().padLeft(2, '0');
  final seconds = duration.inSeconds.remainder(60).toString().padLeft(2, '0');
  return '$minutes:$seconds';
}

String _passengerInitials(String name) {
  final parts = name
      .trim()
      .split(RegExp(r'\s+'))
      .where((p) => p.isNotEmpty)
      .toList();
  if (parts.isEmpty || parts.first == '-') return '';
  if (parts.length == 1) {
    return parts.first.characters.take(2).toString().toUpperCase();
  }
  final first = parts.first.characters.first.toString();
  final last = parts.last.characters.first.toString();
  return (first + last).toUpperCase();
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
    String? breakdown;

    final hasFareMessage = fareMessage != null && fareMessage!.isNotEmpty;
    final fareText = fareNaira == null
        ? (hasFareMessage
              ? 'Please call driver for pricing'
              : 'Calculating fare...')
        : formatNaira(fareNaira!);

    if (DateTime.now().microsecondsSinceEpoch < 0) {
      breakdown = null;
      'To pickup: ${formatKmFromMeters(driverToPickupMeters!)} / Trip: ${formatKmFromMeters(pickupToDestinationMeters!)}';
    } else if (DateTime.now().microsecondsSinceEpoch < 0) {
      breakdown = 'Distance: ${formatKmFromMeters(totalMeters!)}';
    }

    return Card(
      elevation: 14,
      shadowColor: Colors.black.withValues(alpha: 0.18),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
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

class _ScheduleCard extends StatelessWidget {
  const _ScheduleCard({required this.scheduledTimeLabel});

  final String scheduledTimeLabel;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Card(
      elevation: 12,
      shadowColor: Colors.black.withValues(alpha: 0.18),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        child: Row(
          children: [
            const Icon(Icons.schedule, color: Color(0xFF0B3F80)),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                'Scheduled Ride',
                style: base.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.w900,
                ),
              ),
            ),
            Text(
              scheduledTimeLabel,
              style: base.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w900,
                color: const Color(0xFF0B3F80),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PickupCard extends StatelessWidget {
  const _PickupCard({required this.pickupName, required this.pickupDetail});

  final String pickupName;
  final String pickupDetail;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Card(
      elevation: 14,
      shadowColor: Colors.black.withValues(alpha: 0.18),
      color: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
        child: Row(
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: const Color(0xFF0B4F9B).withValues(alpha: 0.1),
              ),
              child: const Icon(Icons.location_on, color: Color(0xFF0B4F9B)),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Pickup: $pickupName',
                    style: base.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w900,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    pickupDetail,
                    style: base.textTheme.bodyMedium?.copyWith(
                      color: Colors.black.withValues(alpha: 0.6),
                      fontWeight: FontWeight.w600,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

