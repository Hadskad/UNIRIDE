import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../models/ride_request.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/realtime/realtime_health_state.dart';
import '../services/ride_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_session_service.dart';
import '../services/student_ride_flow.dart';
import '../services/sync_service.dart';
import '../state/app_controller.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/ride_realtime_diagnostics_banner.dart';
import 'ride_matched_screen.dart';
import 'scheduled_ride_status_screen.dart';

class WaitingForDriverScreen extends StatefulWidget {
  const WaitingForDriverScreen({super.key, required this.requestId});

  final String requestId;

  @override
  State<WaitingForDriverScreen> createState() => _WaitingForDriverScreenState();
}

class _WaitingForDriverScreenState extends State<WaitingForDriverScreen> {
  bool _pushedMatched = false;
  bool _announcedMatchedAcceptance = false;
  bool _handledCompletion = false;
  bool _clearedCancelledSession = false;
  bool _resolvingMissingRequest = false;
  bool _refreshInFlight = false;
  bool _redirectingScheduledRoute = false;
  DateTime? _lastCheckedAt;
  DateTime? _lastMissingResolveAt;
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
      unawaited(_ensureWaitingSessionAndRecover());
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
    final isOnline = context.select((AppController c) => c.isOnline);

    if (request == null) {
      _scheduleMissingRequestRecovery();
      final showSyncMessage =
          sync.lastSyncMessage != null &&
          sync.lastSyncMessageAt != null &&
          DateTime.now().difference(sync.lastSyncMessageAt!).inMinutes <= 3;
      return _RideRequestScaffold(
        title: 'Ride Request',
        child: _MissingRequestView(
          message: showSyncMessage ? sync.lastSyncMessage : null,
          onBackToRequest: () => _returnToRequestScreen(),
        ),
      );
    }

    final displayStatus = _studentDisplayStatus(request);
    final presentation = _buildPresentation(
      request: request,
      isOnline: isOnline,
      displayStatus: displayStatus,
    );
    final canCancel =
        request.status != RideRequest.statusCompleted &&
        request.status != RideRequest.statusCancelled;
    final showSyncMessage =
        sync.lastSyncMessage != null &&
        sync.lastSyncMessageAt != null &&
        DateTime.now().difference(sync.lastSyncMessageAt!).inMinutes <= 3;
    final hasDriverInfo =
        (request.driverName?.trim().isNotEmpty ?? false) &&
        (request.driverPhone?.trim().isNotEmpty ?? false);
    final usesScheduledConfirmationLayout = _usesScheduledConfirmationLayout(
      request,
      displayStatus,
    );

    if (shouldUseScheduledRideStatusScreen(request)) {
      _scheduleScheduledRouteRedirect(request.id);
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }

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

    if (!_pushedMatched &&
        request.status == RideRequest.statusAccepted &&
        hasDriverInfo) {
      _pushedMatched = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        if (!_announcedMatchedAcceptance) {
          _announcedMatchedAcceptance = true;
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Your ride has been accepted. A driver is heading your way.',
              ),
            ),
          );
        }
        await sessions.saveStudentMatched(request.id);
        if (!mounted) return;
        await navigator.pushReplacement(
          MaterialPageRoute(
            builder: (_) => RideMatchedScreen(requestId: request.id),
          ),
        );
      });
    }

    if (usesScheduledConfirmationLayout) {
      return _ScheduledConfirmationScaffold(
        request: request,
        onBack: () => Navigator.of(context).maybePop(),
      );
    }

    return _RideRequestScaffold(
      title: 'Ride Request',
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 18),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 520),
          child: Card(
            elevation: 12,
            shadowColor: Colors.black.withValues(alpha: 0.22),
            color: Colors.white.withValues(alpha: 0.1),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(22),
              side: BorderSide(color: Colors.white.withValues(alpha: 0.14)),
            ),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    presentation.headline,
                    style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    presentation.subtitle,
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: Colors.white.withValues(alpha: 0.92),
                      fontWeight: FontWeight.w700,
                      height: 1.35,
                    ),
                  ),
                  const SizedBox(height: 14),
                  _MetaChips(
                    online: isOnline,
                    queued: !request.synced,
                    pendingStatusSync: !request.statusSynced,
                    checkedAt: _lastCheckedAt,
                  ),
                  const SizedBox(height: 14),
                  _StatusBanner(
                    status: displayStatus,
                    message: presentation.statusLine,
                  ),
                  const SizedBox(height: 10),
                  const RideRealtimeDiagnosticsBanner(),
                  const SizedBox(height: 10),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      onPressed: _refreshInFlight || !_manualRefreshRetry.canRun
                          ? null
                          : () => unawaited(_manualRefreshNow()),
                      icon: _refreshInFlight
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
                        _refreshInFlight
                            ? 'Refreshing latest state'
                            : _manualRefreshRetry.buttonLabel(
                                'Refresh latest state',
                              ),
                      ),
                    ),
                  ),
                  if (showSyncMessage) ...[
                    const SizedBox(height: 12),
                    _InfoBanner(message: sync.lastSyncMessage!),
                  ],
                  if (displayStatus == RideRequest.statusWaiting) ...[
                    const SizedBox(height: 14),
                    _SearchActivityCard(
                      request: request,
                      isOnline: isOnline,
                      checkedAt: _lastCheckedAt,
                    ),
                  ],
                  if (request.isScheduled) ...[
                    const SizedBox(height: 14),
                    _ScheduledRideCard(request: request),
                  ],
                  if (displayStatus == RideRequest.statusWaitingForMatch) ...[
                    const SizedBox(height: 14),
                    _SharedMatchCard(request: request),
                    if (!request.isScheduled) ...[
                      const SizedBox(height: 14),
                      SizedBox(
                        height: 50,
                        child: FilledButton(
                          onPressed: _refreshInFlight
                              ? null
                              : () => unawaited(
                                  _switchSharedToPrivate(request.id),
                                ),
                          child: const Text('Switch to Private Ride'),
                        ),
                      ),
                    ],
                  ],
                  const SizedBox(height: 14),
                  _RouteSummaryCard(request: request),
                  const SizedBox(height: 14),
                  _RequestMetaSection(
                    request: request,
                    hasDriverInfo: hasDriverInfo,
                  ),
                  if (canCancel) ...[
                    const SizedBox(height: 18),
                    SizedBox(
                      height: 50,
                      child: OutlinedButton(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: BorderSide(
                            color: Colors.white.withValues(alpha: 0.35),
                          ),
                          backgroundColor: Colors.white.withValues(alpha: 0.06),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(16),
                          ),
                          textStyle: const TextStyle(
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        onPressed: () => _confirmCancel(sync, request.id),
                        child: const Text('Cancel Request'),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _ensureWaitingSessionAndRecover() async {
    await _ensureWaitingSession();
    if (!mounted) return;
    await _refreshNow(reason: RecoveryReason.coldStart);
  }

  Future<void> _ensureWaitingSession() async {
    final sessions = context.read<RideSessionService>();
    final current = sessions.current;
    if (current == null || current.rideId != widget.requestId) {
      await sessions.saveStudentWaiting(widget.requestId);
    }
  }

  Future<void> _manualRefreshNow() async {
    await _manualRefreshRetry.run(_refreshNow);
  }

  Future<bool> _refreshNow({
    RecoveryReason reason = RecoveryReason.manualRefresh,
  }) async {
    if (_refreshInFlight) return false;
    _refreshInFlight = true;
    try {
      await _ensureWaitingSession();
      if (!mounted) return false;
      await context.read<RideRealtimeService>().recoverNow(
        reason: reason,
        rideIdOverride: widget.requestId,
      );
      if (!mounted) return false;
      setState(() => _lastCheckedAt = DateTime.now());
      final health = context.read<RideRealtimeService>().health;
      return health != RealtimeHealthState.degraded;
    } finally {
      _refreshInFlight = false;
      if (mounted) setState(() {});
    }
  }

  void _scheduleMissingRequestRecovery() {
    if (_resolvingMissingRequest) return;
    final last = _lastMissingResolveAt;
    if (last != null && DateTime.now().difference(last).inSeconds < 5) {
      return;
    }
    _lastMissingResolveAt = DateTime.now();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_resolveMissingRequest());
    });
  }

  Future<void> _resolveMissingRequest() async {
    if (_resolvingMissingRequest) return;
    _resolvingMissingRequest = true;
    try {
      final sync = context.read<SyncService>();
      final loaded = await sync.load(widget.requestId);
      if (!mounted) return;
      if (loaded != null) return;

      await sync.syncPending();
      if (!mounted) return;
      final afterSync =
          sync.cached(widget.requestId) ?? await sync.load(widget.requestId);
      if (!mounted) return;
      if (afterSync != null) return;

      final isOnline = context.read<AppController>().isOnline;
      if (!isOnline) return;

      final rideService = context.read<RideService>();
      RideStatusSnapshot? currentRide;
      try {
        currentRide = await rideService.fetchCurrentRide();
      } catch (_) {
        currentRide = null;
      }
      if (!mounted) return;

      if (currentRide != null) {
        final recovered = await sync.upsertRemoteRide(currentRide);
        if (recovered == null || !mounted) return;
        final sessions = context.read<RideSessionService>();
        final navigator = Navigator.of(context);
        if (shouldUseScheduledRideStatusScreen(recovered)) {
          await sessions.saveStudentScheduledStatus(recovered.id);
        } else if (_isStudentWaitingStatus(recovered.status)) {
          await sessions.saveStudentWaiting(recovered.id);
        } else {
          await sessions.saveStudentMatched(recovered.id);
        }
        if (!mounted) return;
        await navigator.pushReplacement(
          MaterialPageRoute(
            builder: (_) => shouldUseScheduledRideStatusScreen(recovered)
                ? ScheduledRideStatusScreen(requestId: recovered.id)
                : _isStudentWaitingStatus(recovered.status)
                ? WaitingForDriverScreen(requestId: recovered.id)
                : RideMatchedScreen(requestId: recovered.id),
          ),
        );
        return;
      }
    } finally {
      _resolvingMissingRequest = false;
    }
  }

  Future<void> _returnToRequestScreen() async {
    await context.read<RideSessionService>().clear();
    if (!mounted) return;
    Navigator.of(context).maybePop();
  }

  Future<void> _confirmCancel(SyncService sync, String requestId) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Cancel request?'),
          content: const Text(
            'This will cancel the ride request. You can request again anytime.',
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Keep'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: const Text('Cancel'),
            ),
          ],
        );
      },
    );

    if (confirmed != true) return;
    if (!mounted) return;

    final sessions = context.read<RideSessionService>();
    final rideService = context.read<RideService>();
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
      await sessions.clear();
      if (!mounted) return;
      Navigator.of(context).maybePop();
      return;
    }
    await sync.setStatus(
      requestId: requestId,
      status: RideRequest.statusCancelled,
    );
    await sessions.clear();
  }

  static _WaitingPresentation _buildPresentation({
    required RideRequest request,
    required bool isOnline,
    required String displayStatus,
  }) {
    final pickupName = request.pickupName.trim().isEmpty
        ? 'your pickup point'
        : request.pickupName;
    final isQueued = !request.synced;

    switch (displayStatus) {
      case RideRequest.statusWaitingForMatch:
        if (request.isScheduled) {
          return _WaitingPresentation(
            headline: 'Scheduled shared ride',
            subtitle:
                'Your seat is reserved while we check for students going from ${request.pickupName} to ${request.destinationName} at the same time.',
            statusLine:
                'Seats booked: ${request.seatCount}/${request.seatCapacity}',
          );
        }
        return _WaitingPresentation(
          headline: 'Matching shared ride',
          subtitle:
              'We are matching students going from ${request.pickupName} to ${request.destinationName}.',
          statusLine:
              'Seats booked: ${request.seatCount}/${request.seatCapacity}',
        );
      case RideRequest.statusScheduledConfirmed:
        return const _WaitingPresentation(
          headline: 'Shared ride scheduled',
          subtitle:
              'Your scheduled shared ride is confirmed. Driver assignment starts close to pickup time.',
          statusLine: 'Driver search has not opened yet.',
        );
      case RideRequest.statusScheduledDispatching:
        return const _WaitingPresentation(
          headline: 'Preparing driver search',
          subtitle:
              'Your scheduled pickup window is close. We are preparing to notify available drivers.',
          statusLine: 'Driver assignment is starting.',
        );
      case RideRequest.statusWaiting:
        if (request.isScheduled) {
          return const _WaitingPresentation(
            headline: 'Finding driver',
            subtitle:
                'Your scheduled shared ride is ready for dispatch. We are notifying available drivers.',
            statusLine: 'Looking for an available driver.',
          );
        }
        if (isQueued) {
          return _WaitingPresentation(
            headline: 'Sending your ride request',
            subtitle: isOnline
                ? 'We are sending this request to the server now.'
                : 'Your request is saved on this phone and will send once you are back online.',
            statusLine: isOnline
                ? 'Request is still being sent.'
                : 'Offline. Waiting to reconnect before sending.',
          );
        }
        final notifiedCount = request.searchNotifiedDriversCount;
        final searchRadiusMeters = request.searchRadiusMeters;
        final maxRadiusMeters = request.searchMaxRadiusMeters;
        final currentStep = request.searchCurrentStep;
        final maxStep = request.searchMaxStep;
        final hasSearchSummary =
            notifiedCount != null ||
            searchRadiusMeters != null ||
            maxRadiusMeters != null ||
            currentStep != null ||
            maxStep != null;

        final subtitle = hasSearchSummary
            ? 'Your request is live. We are notifying available drivers near $pickupName and listening for updates.'
            : 'Your request is live on the server. We are listening for updates.';
        final statusLine = notifiedCount != null && notifiedCount > 0
            ? '$notifiedCount driver${notifiedCount == 1 ? '' : 's'} notified so far.'
            : 'Looking for an available driver.';
        return _WaitingPresentation(
          headline: 'Finding your Keke',
          subtitle: subtitle,
          statusLine: statusLine,
        );
      case RideRequest.statusAccepted:
        return const _WaitingPresentation(
          headline: 'Driver accepted',
          subtitle: 'A driver has accepted your ride request.',
          statusLine: 'Preparing your ride details.',
        );
      case RideRequest.statusArriving:
        return const _WaitingPresentation(
          headline: 'Driver arriving',
          subtitle: 'Your driver is on the way to your pickup point.',
          statusLine: 'Tracking active driver status.',
        );
      case RideRequest.statusPickedUp:
        return const _WaitingPresentation(
          headline: 'Picked up',
          subtitle: 'Your trip has started.',
          statusLine: 'Ride is in progress.',
        );
      case RideRequest.statusInProgress:
        return const _WaitingPresentation(
          headline: 'Ride in progress',
          subtitle: 'You are on your way.',
          statusLine: 'Tracking active ride.',
        );
      case RideRequest.statusCompleted:
        return const _WaitingPresentation(
          headline: 'Ride completed',
          subtitle: 'This trip has been marked as completed.',
          statusLine: 'Ride completed successfully.',
        );
      case RideRequest.statusCancelled:
        return const _WaitingPresentation(
          headline: 'Request cancelled',
          subtitle: 'This ride request is no longer active.',
          statusLine: 'Ride request cancelled.',
        );
      default:
        return _WaitingPresentation(
          headline: 'Ride status',
          subtitle: 'Current ride status: ${request.status}',
          statusLine: 'Waiting for the latest update.',
        );
    }
  }

  static String _studentDisplayStatus(RideRequest request) {
    final status = request.status.trim().toLowerCase();
    if (status != RideRequest.statusWaiting || !request.isScheduled) {
      return status;
    }

    final matchingStatus = request.matchingStatus?.trim().toLowerCase();
    return switch (matchingStatus) {
      RideRequest.statusScheduledConfirmed =>
        RideRequest.statusScheduledConfirmed,
      RideRequest.statusScheduledDispatching =>
        RideRequest.statusScheduledDispatching,
      _ => status,
    };
  }

  static bool _isStudentWaitingStatus(String status) {
    return isLegacyStudentWaitingStatus(status);
  }

  static bool _usesScheduledConfirmationLayout(
    RideRequest request,
    String displayStatus,
  ) {
    if (!request.isScheduled) return false;
    return displayStatus == RideRequest.statusWaitingForMatch ||
        displayStatus == RideRequest.statusScheduledConfirmed ||
        displayStatus == RideRequest.statusScheduledDispatching;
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

  Future<void> _switchSharedToPrivate(String requestId) async {
    if (_refreshInFlight) return;
    setState(() => _refreshInFlight = true);
    try {
      final rideService = context.read<RideService>();
      final sync = context.read<SyncService>();
      final sessions = context.read<RideSessionService>();
      final snapshot = await rideService.switchSharedSeatToPrivate(
        rideId: requestId,
      );
      if (snapshot == null || !mounted) return;
      final request = await sync.upsertRemoteRide(snapshot);
      if (request == null || !mounted) return;
      if (shouldUseScheduledRideStatusScreen(request)) {
        await sessions.saveStudentScheduledStatus(request.id);
      } else {
        await sessions.saveStudentWaiting(request.id);
      }
      if (!mounted) return;
      await Navigator.of(context).pushReplacement(
        MaterialPageRoute(
          builder: (_) => shouldUseScheduledRideStatusScreen(request)
              ? ScheduledRideStatusScreen(requestId: request.id)
              : WaitingForDriverScreen(requestId: request.id),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(UserFacingMessages.forNetworkException(e))),
      );
    } finally {
      if (mounted) setState(() => _refreshInFlight = false);
    }
  }
}

class _WaitingPresentation {
  const _WaitingPresentation({
    required this.headline,
    required this.subtitle,
    required this.statusLine,
  });

  final String headline;
  final String subtitle;
  final String statusLine;
}

class _MissingRequestView extends StatelessWidget {
  const _MissingRequestView({
    required this.message,
    required this.onBackToRequest,
  });

  final String? message;
  final VoidCallback onBackToRequest;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final detail = message?.trim();

    return Padding(
      padding: const EdgeInsets.all(16),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 520),
        child: Card(
          elevation: 12,
          shadowColor: Colors.black.withValues(alpha: 0.22),
          color: Colors.white.withValues(alpha: 0.1),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(22),
            side: BorderSide(color: Colors.white.withValues(alpha: 0.14)),
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(18, 20, 18, 18),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Center(
                  child: SizedBox(
                    width: 34,
                    height: 34,
                    child: CircularProgressIndicator(
                      strokeWidth: 2.6,
                      color: UnirideTheme.splashGold,
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                Text(
                  'Preparing your ride request',
                  textAlign: TextAlign.center,
                  style: base.textTheme.titleLarge?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  detail == null || detail.isEmpty
                      ? 'We are reconnecting this screen to your latest ride details.'
                      : detail,
                  textAlign: TextAlign.center,
                  style: base.textTheme.bodyMedium?.copyWith(
                    color: Colors.white.withValues(alpha: 0.9),
                    fontWeight: FontWeight.w700,
                    height: 1.35,
                  ),
                ),
                if (detail != null && detail.isNotEmpty) ...[
                  const SizedBox(height: 16),
                  OutlinedButton(
                    onPressed: onBackToRequest,
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white,
                      side: BorderSide(
                        color: Colors.white.withValues(alpha: 0.35),
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                      textStyle: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    child: const Text('Back to request'),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _RideRequestScaffold extends StatelessWidget {
  const _RideRequestScaffold({required this.title, required this.child});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.transparent,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w900)),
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
          SafeArea(top: false, child: Center(child: child)),
        ],
      ),
    );
  }
}

class _ScheduledConfirmationScaffold extends StatelessWidget {
  const _ScheduledConfirmationScaffold({
    required this.request,
    required this.onBack,
  });

  final RideRequest request;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFFF7F8FC),
      appBar: AppBar(
        backgroundColor: const Color(0xFFF7F8FC),
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        leading: IconButton(
          onPressed: onBack,
          icon: const Icon(Icons.arrow_back_ios_new_rounded, size: 20),
          color: const Color(0xFF1D2A44),
        ),
        title: const Text(
          'Schedule Confirmed',
          style: TextStyle(
            color: Color(0xFF223458),
            fontSize: 21,
            fontWeight: FontWeight.w800,
            letterSpacing: 0,
          ),
        ),
      ),
      body: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _ScheduledConfirmationHero(request: request),
                  const SizedBox(height: 14),
                  _ScheduledRideDetailsCard(request: request),
                  const SizedBox(height: 12),
                  const _ScheduledInfoCard(
                    icon: Icons.notifications_none_rounded,
                    iconBackground: Color(0xFFE2EBFF),
                    iconColor: Color(0xFF4A79F6),
                    background: Color(0xFFEFF4FF),
                    message:
                        "We'll notify you if anything changes about your ride.",
                  ),
                  const SizedBox(height: 12),
                  _ScheduledInfoCard(
                    icon: Icons.access_time_rounded,
                    iconBackground: Color(0xFFFFE8C8),
                    iconColor: Color(0xFFFFA52A),
                    background: const Color(0xFFFFF5E6),
                    message:
                        'Your driver will be assigned ${_dispatchLeadLabel(request)} before your pickup time.',
                  ),
                  const SizedBox(height: 12),
                  const _ScheduledInfoCard(
                    icon: Icons.warning_amber_rounded,
                    iconBackground: Color(0xFFFBD1D8),
                    iconColor: Color(0xFFE85A72),
                    background: Color(0xFFFFEEF1),
                    message:
                        'Please be at your pickup point on or before your pickup time to avoid missing the ride which will incur penalty charges to cover for the empty seat.',
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  static String _dispatchLeadLabel(RideRequest request) {
    final departureAt = request.scheduledDepartureAt;
    final dispatchAt = request.dispatchAt;
    if (departureAt == null || dispatchAt == null) return 'before';
    final minutes = ((departureAt - dispatchAt) / 60000).round();
    if (minutes <= 0) return 'before';
    return '$minutes minute${minutes == 1 ? '' : 's'}';
  }
}

class _ScheduledConfirmationHero extends StatelessWidget {
  const _ScheduledConfirmationHero({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final subtitle = _buildSubtitle(request);

    return Container(
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 18),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFF3FBF5), Color(0xFFF8FCF8)],
        ),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFE2EFE6)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x120F172A),
            blurRadius: 20,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: const BoxDecoration(
              color: Color(0xFF23A34E),
              shape: BoxShape.circle,
            ),
            child: const Icon(
              Icons.check_rounded,
              color: Colors.white,
              size: 28,
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Your seat has been reserved',
                  style: TextStyle(
                    color: Color(0xFF1F7A32),
                    fontSize: 16,
                    fontWeight: FontWeight.w800,
                    height: 1.2,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  subtitle,
                  style: const TextStyle(
                    color: Color(0xFF55735D),
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    height: 1.35,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          const _ScheduledHeroSparkles(),
        ],
      ),
    );
  }

  static String _buildSubtitle(RideRequest request) {
    final seatWord = request.seatCount == 1 ? 'seat' : 'seats';
    if (request.status == RideRequest.statusScheduledDispatching) {
      return 'Driver assignment is starting soon. Your $seatWord will stay reserved until pickup.';
    }
    if (request.status == RideRequest.statusScheduledConfirmed) {
      return 'Your ride has been confirmed. We look forward to having you on board.';
    }
    return 'You\'re all set! We look forward to having you all on board.';
  }
}

class _ScheduledHeroSparkles extends StatelessWidget {
  const _ScheduledHeroSparkles();

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 24,
      height: 24,
      child: Stack(
        children: const [
          Positioned(
            top: 1,
            right: 1,
            child: Icon(Icons.star_rounded, color: Color(0xFF89DA9A), size: 9),
          ),
          Positioned(
            left: 2,
            top: 8,
            child: Icon(Icons.circle, color: Color(0xFFBFE7C8), size: 3),
          ),
          Positioned(
            right: 5,
            bottom: 2,
            child: Icon(Icons.circle, color: Color(0xFF99D8A7), size: 4),
          ),
        ],
      ),
    );
  }
}

String? _formatTimeOnly(BuildContext context, int? epochMs) {
  if (epochMs == null) return null;
  final lagosTime = DateTime.fromMillisecondsSinceEpoch(
    epochMs,
    isUtc: true,
  ).add(kAfricaLagosUtcOffset);
  final hour12Base = lagosTime.hour % 12;
  final hour12 = hour12Base == 0 ? 12 : hour12Base;
  final minute = lagosTime.minute.toString().padLeft(2, '0');
  final period = lagosTime.hour < 12 ? 'am' : 'pm';
  return '$hour12:$minute$period';
}

class _ScheduledRideDetailsCard extends StatelessWidget {
  const _ScheduledRideDetailsCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final departure =
        _formatTimeOnly(context, request.scheduledDepartureAt) ??
        request.scheduledTimeLabel ??
        'Pending';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFE9EDF6)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x100F172A),
            blurRadius: 18,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: Column(
        children: [
          _ScheduledDetailRow(
            icon: Icons.location_on_rounded,
            label: 'Pickup:',
            value: request.pickupName,
          ),
          const _ScheduledDetailDivider(),
          _ScheduledDetailRow(
            icon: Icons.flag_rounded,
            label: 'Destination:',
            value: request.destinationName,
          ),
          const _ScheduledDetailDivider(),
          _ScheduledDetailRow(
            icon: Icons.access_time_filled_rounded,
            label: 'Departure:',
            value: departure,
          ),
          const _ScheduledDetailDivider(),
          const _ScheduledDetailRow(
            icon: Icons.groups_rounded,
            label: 'Ride type:',
            value: 'Shared Scheduled Ride',
          ),
          const _ScheduledDetailDivider(),
          _ScheduledDetailRow(
            icon: Icons.event_seat_rounded,
            label: 'Seats:',
            value: request.seatCount.toString(),
          ),
        ],
      ),
    );
  }
}

class _ScheduledDetailRow extends StatelessWidget {
  const _ScheduledDetailRow({
    required this.icon,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          Container(
            width: 28,
            height: 28,
            decoration: BoxDecoration(
              color: const Color(0xFFF0F5FF),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, color: const Color(0xFF2F67E8), size: 18),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              label,
              style: const TextStyle(
                color: Color(0xFF2F3951),
                fontSize: 14,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: const TextStyle(
                color: Color(0xFF2A3552),
                fontSize: 14,
                fontWeight: FontWeight.w700,
                height: 1.25,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ScheduledDetailDivider extends StatelessWidget {
  const _ScheduledDetailDivider();

  @override
  Widget build(BuildContext context) {
    return const Divider(height: 1, thickness: 1, color: Color(0xFFF0F2F7));
  }
}

class _ScheduledInfoCard extends StatelessWidget {
  const _ScheduledInfoCard({
    required this.icon,
    required this.iconBackground,
    required this.iconColor,
    required this.background,
    required this.message,
  });

  final IconData icon;
  final Color iconBackground;
  final Color iconColor;
  final Color background;
  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: iconBackground,
              shape: BoxShape.circle,
            ),
            child: Icon(icon, color: iconColor, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              message,
              style: const TextStyle(
                color: Color(0xFF2D3550),
                fontSize: 14,
                fontWeight: FontWeight.w500,
                height: 1.35,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StatusBanner extends StatelessWidget {
  const _StatusBanner({required this.status, required this.message});

  final String status;
  final String message;

  @override
  Widget build(BuildContext context) {
    final indicatorColor = switch (status) {
      RideRequest.statusWaiting => UnirideTheme.splashGold,
      RideRequest.statusWaitingForMatch => UnirideTheme.splashGold,
      RideRequest.statusScheduledConfirmed => UnirideTheme.splashGold,
      RideRequest.statusScheduledDispatching => UnirideTheme.splashGold,
      RideRequest.statusAccepted => const Color(0xFF41B349),
      RideRequest.statusArriving => const Color(0xFF41B349),
      RideRequest.statusPickedUp => const Color(0xFF41B349),
      RideRequest.statusInProgress => const Color(0xFF41B349),
      RideRequest.statusCompleted => Colors.white,
      RideRequest.statusCancelled => Colors.white,
      _ => UnirideTheme.splashGold,
    };

    final indicator = switch (status) {
      RideRequest.statusWaiting ||
      RideRequest.statusWaitingForMatch ||
      RideRequest.statusScheduledDispatching ||
      RideRequest.statusArriving ||
      RideRequest.statusPickedUp ||
      RideRequest.statusInProgress => CircularProgressIndicator(
        strokeWidth: 2.2,
        color: indicatorColor,
      ),
      RideRequest.statusScheduledConfirmed => Icon(
        Icons.event_available,
        color: indicatorColor,
        size: 20,
      ),
      RideRequest.statusAccepted => Icon(
        Icons.check_circle,
        color: indicatorColor,
        size: 20,
      ),
      RideRequest.statusCompleted => const Icon(
        Icons.verified,
        color: Colors.white,
        size: 20,
      ),
      RideRequest.statusCancelled => const Icon(
        Icons.cancel,
        color: Colors.white,
        size: 20,
      ),
      _ => CircularProgressIndicator(strokeWidth: 2.2, color: indicatorColor),
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Row(
        children: [
          SizedBox(width: 18, height: 18, child: Center(child: indicator)),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: Colors.white.withValues(alpha: 0.94),
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _InfoBanner extends StatelessWidget {
  const _InfoBanner({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.info_outline,
            color: Colors.white.withValues(alpha: 0.9),
            size: 18,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              message,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: Colors.white.withValues(alpha: 0.9),
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SearchActivityCard extends StatelessWidget {
  const _SearchActivityCard({
    required this.request,
    required this.isOnline,
    required this.checkedAt,
  });

  final RideRequest request;
  final bool isOnline;
  final DateTime? checkedAt;

  @override
  Widget build(BuildContext context) {
    final notifiedCount = request.searchNotifiedDriversCount;
    final currentStep = request.searchCurrentStep;
    final maxStep = request.searchMaxStep;
    final radiusMeters = request.searchRadiusMeters;
    final maxRadiusMeters = request.searchMaxRadiusMeters;
    final lastNotifiedAtMs = request.searchLastNotifiedAtMs;
    final lastNotifiedAt = lastNotifiedAtMs == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(lastNotifiedAtMs);

    final progressValue =
        radiusMeters != null && maxRadiusMeters != null && maxRadiusMeters > 0
        ? (radiusMeters / maxRadiusMeters).clamp(0.0, 1.0)
        : null;
    final phaseLabel = _buildPhaseLabel(
      currentStep: currentStep,
      maxStep: maxStep,
      radiusMeters: radiusMeters,
      maxRadiusMeters: maxRadiusMeters,
    );
    final activityLabel = !request.synced
        ? 'Waiting to send this request'
        : (!isOnline
              ? 'Request is live. Local updates pause while you are offline.'
              : (notifiedCount != null && notifiedCount > 0
                    ? 'Nearby drivers are being notified as the search expands.'
                    : 'Search is active and checking for available drivers.'));

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 12,
                height: 12,
                decoration: BoxDecoration(
                  color: request.synced
                      ? UnirideTheme.splashGold
                      : Colors.white54,
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  'Live search activity',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            activityLabel,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.white.withValues(alpha: 0.9),
              fontWeight: FontWeight.w700,
              height: 1.35,
            ),
          ),
          if (phaseLabel != null) ...[
            const SizedBox(height: 12),
            Text(
              phaseLabel,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: Colors.white.withValues(alpha: 0.82),
                fontWeight: FontWeight.w800,
              ),
            ),
          ],
          if (progressValue != null) ...[
            const SizedBox(height: 10),
            ClipRRect(
              borderRadius: BorderRadius.circular(999),
              child: LinearProgressIndicator(
                value: progressValue,
                minHeight: 8,
                color: UnirideTheme.splashGold,
                backgroundColor: Colors.white.withValues(alpha: 0.14),
              ),
            ),
          ],
          const SizedBox(height: 14),
          Wrap(
            spacing: 10,
            runSpacing: 10,
            children: [
              _FactTile(
                label: 'Request',
                value: request.synced ? 'Sent' : 'Queued',
              ),
              _FactTile(
                label: 'Drivers notified',
                value: notifiedCount?.toString() ?? 'Checking',
              ),
              _FactTile(
                label: 'Search radius',
                value: radiusMeters == null
                    ? 'Checking'
                    : _formatDistance(radiusMeters),
              ),
              _FactTile(
                label: 'Last driver alert',
                value: lastNotifiedAt == null
                    ? 'None yet'
                    : _formatRelativeTime(lastNotifiedAt),
              ),
              _FactTile(
                label: 'Last refresh',
                value: checkedAt == null
                    ? 'Waiting'
                    : TimeOfDay.fromDateTime(checkedAt!).format(context),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Text(
            'Realtime updates this screen automatically. Use refresh if you want an immediate server snapshot.',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: Colors.white.withValues(alpha: 0.76),
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }

  static String? _buildPhaseLabel({
    required int? currentStep,
    required int? maxStep,
    required double? radiusMeters,
    required double? maxRadiusMeters,
  }) {
    if (currentStep != null && maxStep != null) {
      final suffix = radiusMeters == null || maxRadiusMeters == null
          ? ''
          : ' within ${_formatDistance(radiusMeters)} of ${_formatDistance(maxRadiusMeters)}';
      return 'Search step $currentStep of $maxStep$suffix';
    }
    if (radiusMeters != null) {
      return 'Current search area: ${_formatDistance(radiusMeters)}';
    }
    return null;
  }

  static String _formatDistance(double meters) {
    if (meters >= 1000) {
      final km = meters / 1000;
      return '${km.toStringAsFixed(km >= 10 ? 0 : 1)} km';
    }
    return '${meters.round()} m';
  }

  static String _formatRelativeTime(DateTime time) {
    final diff = DateTime.now().difference(time);
    if (diff.inSeconds < 5) return 'Just now';
    if (diff.inSeconds < 60) return '${diff.inSeconds}s ago';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    return '${diff.inHours}h ago';
  }
}

class _FactTile extends StatelessWidget {
  const _FactTile({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 142,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.06),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: Theme.of(context).textTheme.labelMedium?.copyWith(
                color: Colors.white.withValues(alpha: 0.72),
                fontWeight: FontWeight.w900,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              value,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: Colors.white,
                fontWeight: FontWeight.w800,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RouteSummaryCard extends StatelessWidget {
  const _RouteSummaryCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Trip details',
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 12),
          _RouteLine(
            icon: Icons.radio_button_checked,
            iconColor: UnirideTheme.splashGold,
            label: 'Pickup',
            value: request.pickupName,
          ),
          const SizedBox(height: 12),
          Container(
            margin: const EdgeInsets.only(left: 7),
            width: 2,
            height: 18,
            color: Colors.white.withValues(alpha: 0.25),
          ),
          const SizedBox(height: 12),
          _RouteLine(
            icon: Icons.location_on,
            iconColor: Colors.white,
            label: 'Destination',
            value: request.destinationName,
          ),
        ],
      ),
    );
  }
}

class _SharedMatchCard extends StatelessWidget {
  const _SharedMatchCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final seatCapacity = request.seatCapacity <= 0 ? 5 : request.seatCapacity;
    final progress = (request.seatCount / seatCapacity).clamp(0.0, 1.0);

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Shared ride match',
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            'Seats booked: ${request.seatCount}/$seatCapacity',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.white.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 10),
          ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              value: progress,
              minHeight: 8,
              color: UnirideTheme.splashGold,
              backgroundColor: Colors.white.withValues(alpha: 0.14),
            ),
          ),
        ],
      ),
    );
  }
}

class _ScheduledRideCard extends StatelessWidget {
  const _ScheduledRideCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final departureLabel = scheduleDateTimeLabel(
      scheduledDate: request.scheduledDate,
      scheduledTimeLabel: request.scheduledTimeLabel,
    );
    final latestArrival = _formatLagosTime(context, request.latestArrivalAt);
    final dispatchStart = _formatLagosTime(context, request.dispatchAt);
    final seatCapacity = request.seatCapacity <= 0 ? 5 : request.seatCapacity;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(
                Icons.event_available,
                color: UnirideTheme.splashGold,
                size: 20,
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  'Scheduled pickup',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: Colors.white,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 10,
            runSpacing: 10,
            children: [
              _FactTile(
                label: 'Departure',
                value: departureLabel.isEmpty ? 'Scheduled' : departureLabel,
              ),
              _FactTile(
                label: 'Latest arrival',
                value: latestArrival ?? 'Pending',
              ),
              _FactTile(
                label: 'Driver search',
                value: dispatchStart == null
                    ? 'Pending'
                    : 'Around $dispatchStart',
              ),
              _FactTile(
                label: 'Passengers',
                value: '${request.passengerCount}/$seatCapacity',
              ),
            ],
          ),
        ],
      ),
    );
  }

  static String? _formatLagosTime(BuildContext context, int? epochMs) {
    if (epochMs == null) return null;
    final lagosTime = DateTime.fromMillisecondsSinceEpoch(
      epochMs,
      isUtc: true,
    ).add(kAfricaLagosUtcOffset);
    return TimeOfDay(
      hour: lagosTime.hour,
      minute: lagosTime.minute,
    ).format(context);
  }
}

class _RouteLine extends StatelessWidget {
  const _RouteLine({
    required this.icon,
    required this.iconColor,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final Color iconColor;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(icon, color: iconColor, size: 16),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                label,
                style: Theme.of(context).textTheme.labelMedium?.copyWith(
                  color: Colors.white.withValues(alpha: 0.74),
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                value,
                style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _RequestMetaSection extends StatelessWidget {
  const _RequestMetaSection({
    required this.request,
    required this.hasDriverInfo,
  });

  final RideRequest request;
  final bool hasDriverInfo;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        _InfoTile(
          label: 'Requested',
          value: _formatCreatedAt(context, request.createdAt),
        ),
        if (hasDriverInfo) ...[
          const SizedBox(height: 10),
          _InfoTile(
            label: 'Driver',
            value: '${request.driverName} - ${request.driverPhone}',
          ),
        ],
        if (request.vehicleInfo?.trim().isNotEmpty ?? false) ...[
          const SizedBox(height: 10),
          _InfoTile(label: 'Plate number', value: request.vehicleInfo!.trim()),
        ],
        const SizedBox(height: 10),
        _InfoTile(label: 'Request ID', value: _shortId(request.id)),
      ],
    );
  }

  static String _shortId(String id) {
    final trimmed = id.trim();
    if (trimmed.length <= 8) return trimmed;
    return '${trimmed.substring(0, 4)}...${trimmed.substring(trimmed.length - 3)}';
  }

  static String _formatCreatedAt(BuildContext context, DateTime createdAt) {
    final time = TimeOfDay.fromDateTime(createdAt).format(context);
    final date =
        '${createdAt.year.toString().padLeft(4, '0')}-'
        '${createdAt.month.toString().padLeft(2, '0')}-'
        '${createdAt.day.toString().padLeft(2, '0')}';
    return '$date - $time';
  }
}

class _InfoTile extends StatelessWidget {
  const _InfoTile({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            label,
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: Colors.white.withValues(alpha: 0.78),
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

class _MetaChips extends StatelessWidget {
  const _MetaChips({
    required this.online,
    required this.queued,
    required this.pendingStatusSync,
    required this.checkedAt,
  });

  final bool online;
  final bool queued;
  final bool pendingStatusSync;
  final DateTime? checkedAt;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final chipStyle = base.textTheme.labelMedium?.copyWith(
      color: Colors.white,
      fontWeight: FontWeight.w800,
    );

    final checkedText = checkedAt == null
        ? null
        : 'Checked ${TimeOfDay.fromDateTime(checkedAt!).format(context)}';

    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        _Chip(
          text: online ? 'Online' : 'Offline',
          icon: online ? Icons.wifi : Icons.wifi_off,
          style: chipStyle,
        ),
        _Chip(
          text: queued ? 'Queued' : 'Sent',
          icon: queued ? Icons.schedule : Icons.check,
          style: chipStyle,
        ),
        if (pendingStatusSync)
          _Chip(text: 'Pending update', icon: Icons.sync, style: chipStyle),
        if (checkedText != null)
          _Chip(text: checkedText, icon: Icons.access_time, style: chipStyle),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.text, required this.icon, required this.style});

  final String text;
  final IconData icon;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: Colors.white.withValues(alpha: 0.14)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: Colors.white.withValues(alpha: 0.92), size: 16),
          const SizedBox(width: 6),
          Text(text, style: style),
        ],
      ),
    );
  }
}
