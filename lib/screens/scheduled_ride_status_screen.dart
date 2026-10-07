import 'dart:async';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';
import '../features/pay-receive/pay_ride/pay_ride_screen.dart';
import '../features/wallet/student_wallet_screen.dart';
import '../models/realtime/recovery_reason.dart';
import '../models/ride_request.dart';
import '../models/ride_session.dart';
import '../services/ride_config_service.dart';
import '../services/ride_realtime_service.dart';
import '../services/ride_service.dart';
import '../services/ride_session_service.dart';
import '../services/student_ride_flow.dart';
import '../services/sync_service.dart';
import '../state/app_controller.dart';
import '../ui/formatters.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import 'ride_matched_screen.dart';
import 'waiting_for_driver_screen.dart';

class ScheduledRideStatusScreen extends StatefulWidget {
  const ScheduledRideStatusScreen({super.key, required this.requestId});

  final String requestId;

  @override
  State<ScheduledRideStatusScreen> createState() =>
      _ScheduledRideStatusScreenState();
}

class _ScheduledRideStatusScreenState extends State<ScheduledRideStatusScreen> {
  bool _refreshInFlight = false;
  bool _authoritativeRefreshCompleted = false;
  bool _resolvingMissingRequest = false;
  bool _redirectingLegacyRoute = false;
  bool _callingDriver = false;
  bool _cancellingRide = false;
  bool _openingPayment = false;

  @override
  void initState() {
    super.initState();
    final sync = context.read<SyncService>();
    unawaited(sync.load(widget.requestId));
    unawaited(sync.syncPending());
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_ensureScheduledSessionAndRecover());
    });
  }

  @override
  Widget build(BuildContext context) {
    final sync = context.watch<SyncService>();
    final app = context.watch<AppController>();
    final scheduledPolicy = context
        .watch<RideConfigService>()
        .sharedScheduledPolicy;
    final request = sync.cached(widget.requestId);

    if (request == null) {
      _scheduleMissingRequestRecovery();
      return const _ScheduledRideStatusLoadingView();
    }

    if (!shouldUseScheduledRideStatusScreen(request)) {
      _scheduleLegacyRedirect(request);
      return const _ScheduledRideStatusLoadingView();
    }

    final viewState = ScheduledRideViewState.fromRequest(
      request,
      pickupReminderLeadMinutes: scheduledPolicy.pickupReminderLeadMinutes,
      finalReminderLeadMinutes: scheduledPolicy.finalReminderLeadMinutes,
    );

    return Scaffold(
      appBar: AppBar(title: Text(viewState.screenTitle)),
      body: RefreshIndicator(
        onRefresh: () => _refreshNow(reason: RecoveryReason.manualRefresh),
        child: ScheduledRideStatusContent(
          request: request,
          viewState: viewState,
          isOnline: app.isOnline,
          refreshInFlight: _refreshInFlight,
          authoritativeRefreshCompleted: _authoritativeRefreshCompleted,
          callingDriver: _callingDriver,
          cancellingRide: _cancellingRide,
          openingPayment: _openingPayment,
          onRefresh: _refreshInFlight
              ? null
              : () => _refreshNow(reason: RecoveryReason.manualRefresh),
          onCallDriver: viewState.showCallDriverAction
              ? () => _callDriver(request.driverPhone!)
              : null,
          onPay: viewState.showPayAction ? () => _openPayDriver(request) : null,
          onCancel: viewState.showCancelAction
              ? () => _confirmCancel(request)
              : null,
          onDone: viewState.showDoneAction ? _completeAndExit : null,
        ),
      ),
    );
  }

  Future<void> _ensureScheduledSessionAndRecover() async {
    await _ensureScheduledSession();
    if (!mounted) return;
    await _refreshNow(reason: RecoveryReason.coldStart);
  }

  Future<void> _ensureScheduledSession() async {
    final sessions = context.read<RideSessionService>();
    final current = sessions.current;
    if (current == null ||
        current.rideId != widget.requestId ||
        current.role != RideSessionRole.student ||
        current.phase != RideSessionPhase.scheduledStatus) {
      await sessions.saveStudentScheduledStatus(widget.requestId);
    }
  }

  Future<void> _refreshNow({
    RecoveryReason reason = RecoveryReason.manualRefresh,
  }) async {
    if (_refreshInFlight) return;
    setState(() => _refreshInFlight = true);
    try {
      await _ensureScheduledSession();
      if (!mounted) return;
      await context.read<RideRealtimeService>().recoverNow(
        reason: reason,
        rideIdOverride: widget.requestId,
      );
      if (!mounted) return;
      await _refreshAuthoritativeSnapshot();
    } finally {
      if (mounted) {
        setState(() {
          _refreshInFlight = false;
          _authoritativeRefreshCompleted = true;
        });
      } else {
        _refreshInFlight = false;
        _authoritativeRefreshCompleted = true;
      }
    }
  }

  void _scheduleMissingRequestRecovery() {
    if (_resolvingMissingRequest) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_resolveMissingRequest());
    });
  }

  Future<void> _refreshAuthoritativeSnapshot() async {
    if (!context.read<AppController>().isOnline) return;

    RideStatusSnapshot? snapshot;
    try {
      snapshot = await context.read<RideService>().fetchRideStatus(
        rideId: widget.requestId,
      );
    } catch (_) {
      snapshot = null;
    }
    if (!mounted || snapshot == null) return;

    final recovered = await context.read<SyncService>().upsertRemoteRide(
      snapshot,
    );
    if (!mounted || recovered == null) return;

    if (!shouldUseScheduledRideStatusScreen(recovered)) {
      await _redirectForRide(recovered, replace: true);
      return;
    }

    await _ensureScheduledSession();
  }

  Future<void> _resolveMissingRequest() async {
    if (_resolvingMissingRequest) return;
    _resolvingMissingRequest = true;
    try {
      final sync = context.read<SyncService>();
      final loaded = await sync.load(widget.requestId);
      if (!mounted || loaded != null) return;

      await sync.syncPending();
      if (!mounted) return;
      final cached =
          sync.cached(widget.requestId) ?? await sync.load(widget.requestId);
      if (!mounted || cached != null) return;

      if (!context.read<AppController>().isOnline) return;

      RideStatusSnapshot? snapshot;
      try {
        snapshot = await context.read<RideService>().fetchRideStatus(
          rideId: widget.requestId,
        );
      } catch (_) {
        snapshot = null;
      }
      if (!mounted || snapshot == null) return;

      final recovered = await sync.upsertRemoteRide(snapshot);
      if (!mounted || recovered == null) return;
      await _redirectForRide(recovered, replace: true);
    } finally {
      _resolvingMissingRequest = false;
    }
  }

  void _scheduleLegacyRedirect(RideRequest request) {
    if (_redirectingLegacyRoute) return;
    _redirectingLegacyRoute = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_redirectForRide(request, replace: true));
    });
  }

  Future<void> _redirectForRide(
    RideRequest request, {
    bool replace = false,
  }) async {
    final targetSurface = resolveStudentRideSurface(request);
    if (targetSurface == StudentRideSurface.scheduledStatus &&
        request.id == widget.requestId &&
        replace) {
      await context.read<RideSessionService>().saveStudentScheduledStatus(
        request.id,
      );
      return;
    }

    final sessions = context.read<RideSessionService>();
    final navigator = Navigator.of(context);
    final route = switch (targetSurface) {
      StudentRideSurface.scheduledStatus => MaterialPageRoute(
        builder: (_) => ScheduledRideStatusScreen(requestId: request.id),
      ),
      StudentRideSurface.waiting => MaterialPageRoute(
        builder: (_) => WaitingForDriverScreen(requestId: request.id),
      ),
      StudentRideSurface.matched => MaterialPageRoute(
        builder: (_) => RideMatchedScreen(requestId: request.id),
      ),
    };

    switch (targetSurface) {
      case StudentRideSurface.scheduledStatus:
        await sessions.saveStudentScheduledStatus(request.id);
        break;
      case StudentRideSurface.waiting:
        await sessions.saveStudentWaiting(request.id);
        break;
      case StudentRideSurface.matched:
        await sessions.saveStudentMatched(request.id);
        break;
    }

    if (!mounted) return;
    if (replace) {
      await navigator.pushReplacement(route);
    } else {
      await navigator.push(route);
    }
  }

  Future<void> _confirmCancel(RideRequest request) async {
    if (_cancellingRide) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Cancel ride?'),
          content: const Text('This scheduled ride will be cancelled for you.'),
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

    if (confirmed != true || !mounted) return;

    setState(() => _cancellingRide = true);
    try {
      final sync = context.read<SyncService>();
      final sessions = context.read<RideSessionService>();
      if (request.shouldCancelViaSharedSeatEndpoint) {
        final snapshot = await context.read<RideService>().cancelSharedSeat(
          rideId: request.id,
        );
        if (snapshot != null) {
          await sync.upsertRemoteRide(snapshot);
        } else {
          await sync.setStatus(
            requestId: request.id,
            status: RideRequest.statusCancelled,
          );
        }
        await sessions.clear();
        if (!mounted) return;
        Navigator.of(context).maybePop();
        return;
      }

      await sync.setStatus(
        requestId: request.id,
        status: RideRequest.statusCancelled,
      );
      if (!mounted) return;
      await _refreshNow(reason: RecoveryReason.manualRefresh);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(UserFacingMessages.forNetworkException(error))),
      );
    } finally {
      if (mounted) {
        setState(() => _cancellingRide = false);
      } else {
        _cancellingRide = false;
      }
    }
  }

  Future<void> _openPayDriver(RideRequest request) async {
    final driverId = request.driverId?.trim();
    if (_openingPayment || driverId == null || driverId.isEmpty) return;

    setState(() => _openingPayment = true);

    try {
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => PayRideScreen(
            walletBuilder: (_) => const StudentWalletScreen(),
            initialDriverId: driverId,
            initialAmountNaira: request.payableAmountNaira,
            popOnPaymentFlowExit: true,
          ),
        ),
      );
      if (!mounted) return;
      await _refreshNow(reason: RecoveryReason.manualRefresh);
    } catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(UserFacingMessages.forNetworkException(error))),
      );
    } finally {
      if (mounted) {
        setState(() => _openingPayment = false);
      } else {
        _openingPayment = false;
      }
    }
  }

  Future<void> _completeAndExit() async {
    await context.read<RideSessionService>().clear();
    if (!mounted) return;
    Navigator.of(context).maybePop();
  }

  Future<void> _callDriver(String phone) async {
    if (_callingDriver) return;
    final normalized = phone.trim();
    if (normalized.isEmpty) return;
    setState(() => _callingDriver = true);
    try {
      await launchUrl(Uri(scheme: 'tel', path: normalized));
    } finally {
      if (mounted) {
        setState(() => _callingDriver = false);
      } else {
        _callingDriver = false;
      }
    }
  }
}

class ScheduledRideStatusContent extends StatelessWidget {
  const ScheduledRideStatusContent({
    super.key,
    required this.request,
    required this.viewState,
    required this.isOnline,
    required this.refreshInFlight,
    required this.authoritativeRefreshCompleted,
    required this.callingDriver,
    required this.cancellingRide,
    required this.openingPayment,
    this.onRefresh,
    this.onCallDriver,
    this.onPay,
    this.onCancel,
    this.onDone,
  });

  final RideRequest request;
  final ScheduledRideViewState viewState;
  final bool isOnline;
  final bool refreshInFlight;
  final bool authoritativeRefreshCompleted;
  final bool callingDriver;
  final bool cancellingRide;
  final bool openingPayment;
  final Future<void> Function()? onRefresh;
  final Future<void> Function()? onCallDriver;
  final Future<void> Function()? onPay;
  final Future<void> Function()? onCancel;
  final Future<void> Function()? onDone;

  @override
  Widget build(BuildContext context) {
    final sections = <Widget>[
      _ScheduledRideLifecycleCard(viewState: viewState),
      const SizedBox(height: 12),
      _ScheduledRideTimelineCard(viewState: viewState),
      const SizedBox(height: 12),
      _ScheduledRideSummaryCard(request: request),
    ];

    if (viewState.showDriverCard) {
      sections.add(const SizedBox(height: 12));
      sections.add(
        _ScheduledRideDriverCard(
          request: request,
          showCallDriverAction: viewState.showCallDriverAction,
          callingDriver: callingDriver,
          onCallDriver: onCallDriver,
        ),
      );
    }

    if (viewState.showFareCard) {
      sections.add(const SizedBox(height: 12));
      sections.add(
        _ScheduledRideFareCard(
          request: request,
          title: viewState.fareCardTitle,
          showPayAction: viewState.showPayAction,
          openingPayment: openingPayment,
          onPay: onPay,
        ),
      );
    }

    if (viewState.showGraceCard) {
      sections.add(const SizedBox(height: 12));
      sections.add(_ScheduledRideGraceCard(request: request));
    }

    if (viewState.recovery != null) {
      sections.add(const SizedBox(height: 12));
      sections.add(
        _ScheduledRideRecoveryCard(
          request: request,
          recovery: viewState.recovery!,
          showInlineCancelAction: viewState.showInlineRecoveryCancelAction,
          cancellingRide: cancellingRide,
          onCancel: onCancel,
        ),
      );
    }

    final bottomActions = _buildBottomActions(context);
    if (bottomActions != null) {
      sections.add(const SizedBox(height: 16));
      sections.add(bottomActions);
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 24),
      children: [
        Text(
          'Pull down to refresh status',
          style: Theme.of(
            context,
          ).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 12),
        ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: sections,
          ),
        ),
      ],
    );
  }

  Widget? _buildBottomActions(BuildContext context) {
    final actionPolicy = ScheduledRideActionPolicy.resolve(
      viewState: viewState,
      refreshInFlight: refreshInFlight,
      authoritativeRefreshCompleted: authoritativeRefreshCompleted,
      canRefresh: onRefresh != null,
    );

    if (actionPolicy.showLoadingState) {
      return _ScheduledRideActionStatus(
        message:
            'Checking your latest ride options. This usually takes a moment.',
        child: const SizedBox(
          height: 48,
          child: OutlinedButton(
            onPressed: null,
            child: SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
          ),
        ),
      );
    }

    final actions = <Widget>[];
    for (final action in viewState.actions) {
      if (action.type == ScheduledRideActionType.cancelRide &&
          viewState.showInlineRecoveryCancelAction) {
        continue;
      }
      if (actions.isNotEmpty) {
        actions.add(const SizedBox(height: 10));
      }
      actions.add(_buildActionButton(action));
    }

    if (actions.isEmpty && actionPolicy.showRefreshFallback) {
      return _ScheduledRideActionStatus(
        message: actionPolicy.refreshMessage,
        child: SizedBox(
          height: 48,
          child: OutlinedButton.icon(
            onPressed: onRefresh == null ? null : () => unawaited(onRefresh!()),
            icon: const Icon(Icons.refresh_rounded),
            label: const Text('Refresh status'),
          ),
        ),
      );
    }

    if (actions.isEmpty) return null;
    return Column(children: actions);
  }

  Widget _buildActionButton(ScheduledRideActionSpec action) {
    switch (action.type) {
      case ScheduledRideActionType.cancelRide:
        return SizedBox(
          height: 48,
          child: OutlinedButton.icon(
            onPressed: cancellingRide || onCancel == null
                ? null
                : () => unawaited(onCancel!()),
            icon: cancellingRide
                ? const SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Icon(action.icon),
            label: Text(cancellingRide ? 'Cancelling ride...' : action.label),
          ),
        );
      case ScheduledRideActionType.refreshStatus:
        return SizedBox(
          height: 48,
          child: OutlinedButton.icon(
            onPressed: onRefresh == null ? null : () => unawaited(onRefresh!()),
            icon: Icon(action.icon),
            label: Text(action.label),
          ),
        );
      case ScheduledRideActionType.done:
        return SizedBox(
          height: 48,
          child: FilledButton.icon(
            onPressed: onDone == null ? null : () => unawaited(onDone!()),
            icon: Icon(action.icon),
            label: Text(action.label),
          ),
        );
    }
  }
}

enum ScheduledRideTimelinePhase {
  seatReserved,
  driverAssignment,
  driverAssigned,
  pickup,
  rideActive,
  completed,
  matchingIssue,
  driverAssignmentIssue,
  pickupIssue,
  cancelled,
}

enum ScheduledRideActionType { cancelRide, refreshStatus, done }

class ScheduledRideActionSpec {
  const ScheduledRideActionSpec({
    required this.type,
    required this.label,
    required this.icon,
  });

  final ScheduledRideActionType type;
  final String label;
  final IconData icon;
}

class ScheduledRideViewState {
  const ScheduledRideViewState({
    required this.showDriverCard,
    required this.screenTitle,
    required this.lifecycle,
    required this.timelinePhase,
    required this.showFareCard,
    required this.showGraceCard,
    required this.showCallDriverAction,
    required this.showPayAction,
    required this.isActionableState,
    required this.actionAvailabilityPending,
    required this.showCancelAction,
    required this.showInlineRecoveryCancelAction,
    required this.showDoneAction,
    required this.showSeatProgressCard,
    required this.fareCardTitle,
    required this.actions,
    this.recovery,
  });

  final String screenTitle;
  final ScheduledRideLifecycleSpec lifecycle;
  final ScheduledRideTimelinePhase timelinePhase;
  final bool showDriverCard;
  final bool showFareCard;
  final bool showGraceCard;
  final bool showCallDriverAction;
  final bool showPayAction;
  final bool isActionableState;
  final bool actionAvailabilityPending;
  final bool showCancelAction;
  final bool showInlineRecoveryCancelAction;
  final bool showDoneAction;
  final bool showSeatProgressCard;
  final String fareCardTitle;
  final List<ScheduledRideActionSpec> actions;
  final ScheduledRideRecoverySpec? recovery;

  factory ScheduledRideViewState.fromRequest(
    RideRequest request, {
    int pickupReminderLeadMinutes =
        kDefaultSharedScheduledPickupReminderLeadMinutes,
    int finalReminderLeadMinutes =
        kDefaultSharedScheduledFinalReminderLeadMinutes,
  }) {
    final detail = request.resolvedStudentStatusDetail;
    final hasDriverPhone = request.driverPhone?.trim().isNotEmpty ?? false;
    final driverAssignedOrLater = _driverAssignedOrLater(detail);
    final showFareCard =
        driverAssignedOrLater ||
        detail == RideRequest.studentStatusMissedRide ||
        ((detail == RideRequest.studentStatusCancelled ||
                detail == RideRequest.studentStatusRideCompleted) &&
            (request.paymentStatus != null ||
                request.payableAmountNaira != null));
    final showPayAction =
        request.driverId?.trim().isNotEmpty == true &&
        showFareCard &&
        !_isPaymentComplete(request.paymentStatus);
    final showDoneAction =
        isStudentTerminalStatus(request.status) && !showPayAction;
    final isActionableState = _isActionableState(detail);
    final actionAvailabilityPending =
        isActionableState && request.canCancel == null;
    final actions = _actionsFor(
      request: request,
      detail: detail,
      showDoneAction: showDoneAction,
    );

    if (request.isScheduled && !request.synced) {
      return const ScheduledRideViewState(
        screenTitle: 'Confirming booking',
        timelinePhase: ScheduledRideTimelinePhase.seatReserved,
        lifecycle: ScheduledRideLifecycleSpec(
          statusLabel: 'Confirmation pending',
          headline: 'Confirming your scheduled ride',
          message:
              'We are checking whether the server accepted this booking. Keep this screen open or pull to refresh when your network improves.',
          notes: [
            'Your seat is not confirmed until the server confirms this booking.',
            'The app will retry while you are online.',
          ],
          icon: Icons.sync_rounded,
          color: Color(0xFF2563EB),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: false,
        actionAvailabilityPending: false,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: [],
      );
    }

    return switch (detail) {
      RideRequest.studentStatusSeatReserved => ScheduledRideViewState(
        screenTitle: 'Building your shared ride',
        timelinePhase: ScheduledRideTimelinePhase.seatReserved,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Seat reserved',
          headline: 'Building your shared ride',
          message:
              "Ensure to be at your pickup point 10 minutes before the scheduled time. Once there, open this screen again to view the details of the driver, for easy identification.",
          notes: [
            'You can go prepare for class now.',
            "You'll receive a notification once a driver is assigned to your ride. This usually happens 1 hour to your scheduled time.",
            "To identify your driver, tap the Driver Assigned notification sent or click My Active Ride button at the top left of the homescreen. Then scroll down to the Driver Information section, you should see something like Tricycle ID, Driver ID, or Plate Number",
          ],
          icon: Icons.check_circle,
          color: Color(0xFF16A34A),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: true,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusDriverAssignmentPending => ScheduledRideViewState(
        screenTitle: 'Driver assignment pending',
        timelinePhase: ScheduledRideTimelinePhase.driverAssignment,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Driver assignment pending',
          headline: 'Driver assignment pending',
          message:
              "Ensure to be at your pickup point 10 minutes before the scheduled time. Once there, open this screen again(Click the Driver Assigned notification or click on My Active Ride button at the top left of the ride scheduling screen) to view the details of the driver, for easy identification.",
          icon: Icons.hourglass_top_rounded,
          color: Color(0xFF2563EB),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: true,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusAssigningDriver => ScheduledRideViewState(
        screenTitle: 'Assigning your driver',
        timelinePhase: ScheduledRideTimelinePhase.driverAssignment,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Assigning your driver',
          headline: 'Assigning your driver',
          message:
              "We're assigning a driver now. Keep getting ready for pickup. Remember, you may miss the ride if you're more than 5 minutes late.",
          icon: Icons.directions_car_filled_outlined,
          color: Color(0xFFF59E0B),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusDriverAssigned => ScheduledRideViewState(
        screenTitle: 'Driver Assigned',
        timelinePhase: ScheduledRideTimelinePhase.driverAssigned,
        lifecycle: ScheduledRideLifecycleSpec(
          statusLabel: 'Driver Assigned',
          headline: 'Driver Assigned',
          message:
              'Please be at your pickup point on or before ${_scheduledTimeLabel(request)} to avoid missing your ride. Scroll down to see the driver\'s details and payment information',
          icon: Icons.person_pin_circle_outlined,
          color: const Color(0xFF2563EB),
        ),
        showDriverCard: true,
        showFareCard: true,
        showGraceCard: false,
        showCallDriverAction: hasDriverPhone,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusPickupApproaching20m => ScheduledRideViewState(
        screenTitle: 'Pickup is almost time',
        timelinePhase: ScheduledRideTimelinePhase.pickup,
        lifecycle: ScheduledRideLifecycleSpec(
          statusLabel:
              '${_minuteCountLabel(pickupReminderLeadMinutes)} to pickup',
          headline: 'Pickup is almost time',
          message:
              'Please start heading to your pickup point. Scroll down to see the driver\'s details and payment information',
          icon: Icons.access_time_filled_rounded,
          color: const Color(0xFFF59E0B),
        ),
        showDriverCard: true,
        showFareCard: true,
        showGraceCard: false,
        showCallDriverAction: hasDriverPhone,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusPickupApproaching10m => ScheduledRideViewState(
        screenTitle: 'Pickup in ${_minuteCountLabel(finalReminderLeadMinutes)}',
        timelinePhase: ScheduledRideTimelinePhase.pickup,
        lifecycle: ScheduledRideLifecycleSpec(
          statusLabel:
              '${_minuteCountLabel(finalReminderLeadMinutes)} to pickup',
          headline: 'Pickup is almost time',
          message:
              'Please head to your pickup point now. Scroll down to see the driver\'s details and payment information',
          icon: Icons.access_time_filled_rounded,
          color: const Color(0xFFEA580C),
        ),
        showDriverCard: true,
        showFareCard: true,
        showGraceCard: false,
        showCallDriverAction: hasDriverPhone,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusGraceWindow => ScheduledRideViewState(
        screenTitle: 'Departure time reached',
        timelinePhase: ScheduledRideTimelinePhase.pickup,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Departure time reached',
          headline: 'Departure time reached',
          message:
              'Your driver will wait for 5 more minutes. Please get to the pickup point immediately to avoid missing the ride. Ignore this message if you\'re already with the driver.',
          icon: Icons.timer_outlined,
          color: Color(0xFFEA580C),
        ),
        showDriverCard: true,
        showFareCard: true,
        showGraceCard: true,
        showCallDriverAction: hasDriverPhone,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusRideActive => ScheduledRideViewState(
        screenTitle: 'Ride active',
        timelinePhase: ScheduledRideTimelinePhase.rideActive,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Ride active',
          headline: 'Ride active',
          message: 'Your ride is now in progress.',
          icon: Icons.alt_route_outlined,
          color: Color(0xFF7C3AED),
        ),
        showDriverCard: true,
        showFareCard: true,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusRideCompleted => ScheduledRideViewState(
        screenTitle: 'Ride completed',
        timelinePhase: ScheduledRideTimelinePhase.completed,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Ride completed',
          headline: 'Ride completed',
          message:
              'Your ride has been completed. Review your fare and payment status below.',
          icon: Icons.task_alt_outlined,
          color: Color(0xFF16A34A),
        ),
        showDriverCard: _hasAnyDriverDetails(request),
        showFareCard: true,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: showDoneAction,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare to be paid',
        actions: actions,
      ),
      RideRequest.studentStatusMatchingFailed => ScheduledRideViewState(
        screenTitle: 'Could not match ride',
        timelinePhase: ScheduledRideTimelinePhase.matchingIssue,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Matching issue',
          headline: 'We could not match this ride',
          message:
              "We couldn't find enough riders for this shared trip. Scroll down to review the next steps.",
          icon: Icons.group_off_outlined,
          color: Color(0xFFDC2626),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
        recovery: ScheduledRideRecoverySpec(
          title: 'What to do next',
          message: request.suggestedAlternatives.isEmpty
              ? "We couldn't match enough riders for this trip yet."
              : "We couldn't match enough riders for this trip. Review the other times below.",
          showAlternatives: request.suggestedAlternatives.isNotEmpty,
          alternativesTitle: 'Other available times',
          instructions: _matchingFailedInstructions(request),
        ),
      ),
      RideRequest.studentStatusDriverAssignmentFailed => ScheduledRideViewState(
        screenTitle: 'No driver found yet',
        timelinePhase: ScheduledRideTimelinePhase.driverAssignmentIssue,
        lifecycle: ScheduledRideLifecycleSpec(
          statusLabel: 'Driver issue',
          headline: 'No driver found yet',
          message: _driverAssignmentFailedLifecycleMessage(request),
          icon: Icons.error_outline,
          color: Color(0xFFDC2626),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: request.canCancel == true,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
        recovery: ScheduledRideRecoverySpec(
          title: 'What to do next',
          message: _driverAssignmentFailedRecoveryMessage(request),
          showAlternatives: request.suggestedAlternatives.isNotEmpty,
          alternativesTitle: 'Other available times',
          instructions: _driverAssignmentFailedInstructions(request),
        ),
      ),
      RideRequest.studentStatusMissedRide => ScheduledRideViewState(
        screenTitle: 'Ride missed',
        timelinePhase: ScheduledRideTimelinePhase.pickupIssue,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Ride missed',
          headline: 'Ride missed',
          message:
              "The driver's waiting window ended before pickup was confirmed. Book another ride if you still need to travel.",
          icon: Icons.event_busy_outlined,
          color: Color(0xFFDC2626),
        ),
        showDriverCard: _hasAnyDriverDetails(request),
        showFareCard:
            request.paymentStatus != null || request.payableAmountNaira != null,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: showDoneAction,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      RideRequest.studentStatusCancelled => ScheduledRideViewState(
        screenTitle: 'Ride cancelled',
        timelinePhase: ScheduledRideTimelinePhase.cancelled,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Ride cancelled',
          headline: 'Ride cancelled',
          message:
              "This ride is no longer active. Book another ride whenever you're ready.",
          icon: Icons.cancel_outlined,
          color: Color(0xFF64748B),
        ),
        showDriverCard: false,
        showFareCard:
            request.paymentStatus != null || request.payableAmountNaira != null,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: showPayAction,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: false,
        showInlineRecoveryCancelAction: false,
        showDoneAction: showDoneAction,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
      _ => ScheduledRideViewState(
        screenTitle: 'Schedule Confirmed',
        timelinePhase: ScheduledRideTimelinePhase.seatReserved,
        lifecycle: const ScheduledRideLifecycleSpec(
          statusLabel: 'Scheduled ride',
          headline: 'Scheduled ride updating',
          message: 'We are waiting for the latest scheduled ride update.',
          icon: Icons.schedule_outlined,
          color: Color(0xFF2563EB),
        ),
        showDriverCard: false,
        showFareCard: false,
        showGraceCard: false,
        showCallDriverAction: false,
        showPayAction: false,
        isActionableState: isActionableState,
        actionAvailabilityPending: actionAvailabilityPending,
        showCancelAction: request.canCancel == true,
        showInlineRecoveryCancelAction: false,
        showDoneAction: false,
        showSeatProgressCard: false,
        fareCardTitle: 'Fare and payment',
        actions: actions,
      ),
    };
  }

  static List<ScheduledRideActionSpec> _actionsFor({
    required RideRequest request,
    required String? detail,
    required bool showDoneAction,
  }) {
    if (showDoneAction) {
      return const [
        ScheduledRideActionSpec(
          type: ScheduledRideActionType.done,
          label: 'Done',
          icon: Icons.check_rounded,
        ),
      ];
    }

    if (_isActionableState(detail)) {
      if (request.canCancel == true) {
        return const [
          ScheduledRideActionSpec(
            type: ScheduledRideActionType.cancelRide,
            label: 'Cancel Ride',
            icon: Icons.close_rounded,
          ),
        ];
      }
      return const [];
    }

    if (_isTerminalDetail(detail)) return const [];

    return const [
      ScheduledRideActionSpec(
        type: ScheduledRideActionType.refreshStatus,
        label: 'Refresh status',
        icon: Icons.refresh_rounded,
      ),
    ];
  }

  static bool _driverAssignedOrLater(String? detail) {
    return detail == RideRequest.studentStatusDriverAssigned ||
        detail == RideRequest.studentStatusPickupApproaching20m ||
        detail == RideRequest.studentStatusPickupApproaching10m ||
        detail == RideRequest.studentStatusGraceWindow ||
        detail == RideRequest.studentStatusRideActive ||
        detail == RideRequest.studentStatusRideCompleted;
  }

  static bool _isActionableState(String? detail) {
    return detail == RideRequest.studentStatusSeatReserved ||
        detail == RideRequest.studentStatusDriverAssignmentPending ||
        detail == RideRequest.studentStatusAssigningDriver ||
        detail == RideRequest.studentStatusDriverAssigned ||
        detail == RideRequest.studentStatusPickupApproaching20m ||
        detail == RideRequest.studentStatusPickupApproaching10m ||
        detail == RideRequest.studentStatusMatchingFailed ||
        detail == RideRequest.studentStatusDriverAssignmentFailed;
  }

  static bool _isTerminalDetail(String? detail) {
    return detail == RideRequest.studentStatusRideCompleted ||
        detail == RideRequest.studentStatusCancelled ||
        detail == RideRequest.studentStatusMissedRide;
  }

  static bool _hasAnyDriverDetails(RideRequest request) {
    return request.driverName?.trim().isNotEmpty == true ||
        request.driverPhone?.trim().isNotEmpty == true ||
        request.vehicleInfo?.trim().isNotEmpty == true;
  }

  static bool _isPaymentComplete(String? paymentStatus) {
    final normalized = paymentStatus?.trim().toLowerCase();
    return normalized == 'paid' ||
        normalized == 'completed' ||
        normalized == 'success' ||
        normalized == 'successful';
  }

  static String _scheduledTimeLabel(RideRequest request) {
    final explicit = request.scheduledTimeLabel?.trim();
    if (explicit != null && explicit.isNotEmpty) return explicit;
    final departure = request.scheduledDepartureAt;
    if (departure != null) {
      return _formatTimeOnly(DateTime.fromMillisecondsSinceEpoch(departure));
    }
    return 'your pickup time';
  }

  static String _driverAssignmentFailedLifecycleMessage(RideRequest request) {
    return "We couldn't find a driver for this scheduled ride yet. Scroll down to review the next possible steps.";
  }

  static String _driverAssignmentFailedRecoveryMessage(RideRequest request) {
    final keepWaitingUntil = request.keepWaitingUntilMs;
    if (request.canKeepWaiting == true && keepWaitingUntil != null) {
      final until = _formatTimeOnly(
        DateTime.fromMillisecondsSinceEpoch(keepWaitingUntil),
      );
      return 'We are still searching for a driver until $until.';
    }
    if (request.suggestedAlternatives.isNotEmpty) {
      return 'You can review the other times below while we continue checking for a driver.';
    }
    return 'Refresh this screen later to check for a driver update.';
  }

  static List<String> _matchingFailedInstructions(RideRequest request) {
    final instructions = <String>[
      if (request.suggestedAlternatives.isNotEmpty)
        'To use another time, cancel this ride and schedule one of the available times below.'
      else
        'To use another time, cancel this ride and schedule the next available time.',
      'For a guaranteed ride, cancel this shared ride and book a private scheduled ride.',
    ];
    if (request.canCancel == true) {
      instructions.add(
        'If you no longer need the trip, use Cancel Ride below.',
      );
    }
    return instructions;
  }

  static List<String> _driverAssignmentFailedInstructions(RideRequest request) {
    final instructions = <String>[
      'You can keep waiting while we continue checking for updates.',
      'To avoid waiting, cancel this ride and book a private scheduled ride for the same pickup time.',
    ];
    if (request.suggestedAlternatives.isNotEmpty) {
      instructions.add(
        'If another time works better, cancel this ride and schedule one of the available times below.',
      );
    }
    if (request.canCancel == true) {
      instructions.add('');
    }
    return instructions;
  }
}

class ScheduledRideLifecycleSpec {
  const ScheduledRideLifecycleSpec({
    required this.statusLabel,
    required this.headline,
    required this.message,
    required this.icon,
    required this.color,
    this.notes = const <String>[],
  });

  final String statusLabel;
  final String headline;
  final String message;
  final IconData icon;
  final Color color;
  final List<String> notes;
}

class ScheduledRideRecoverySpec {
  const ScheduledRideRecoverySpec({
    required this.title,
    required this.message,
    required this.showAlternatives,
    required this.instructions,
    this.alternativesTitle,
  });

  final String title;
  final String message;
  final bool showAlternatives;
  final List<String> instructions;
  final String? alternativesTitle;
}

class ScheduledRideActionPolicy {
  const ScheduledRideActionPolicy({
    required this.showLoadingState,
    required this.showRefreshFallback,
    required this.refreshMessage,
  });

  final bool showLoadingState;
  final bool showRefreshFallback;
  final String refreshMessage;

  static ScheduledRideActionPolicy resolve({
    required ScheduledRideViewState viewState,
    required bool refreshInFlight,
    required bool authoritativeRefreshCompleted,
    required bool canRefresh,
  }) {
    if (viewState.actions.isNotEmpty) {
      return const ScheduledRideActionPolicy(
        showLoadingState: false,
        showRefreshFallback: false,
        refreshMessage: '',
      );
    }

    if (!viewState.isActionableState) {
      return const ScheduledRideActionPolicy(
        showLoadingState: false,
        showRefreshFallback: false,
        refreshMessage: '',
      );
    }

    if (viewState.actionAvailabilityPending && !authoritativeRefreshCompleted) {
      return const ScheduledRideActionPolicy(
        showLoadingState: true,
        showRefreshFallback: false,
        refreshMessage: '',
      );
    }

    if (!canRefresh && refreshInFlight) {
      return const ScheduledRideActionPolicy(
        showLoadingState: true,
        showRefreshFallback: false,
        refreshMessage: '',
      );
    }

    return const ScheduledRideActionPolicy(
      showLoadingState: false,
      showRefreshFallback: true,
      refreshMessage:
          'We do not have a ride action available right now. Refresh to check for the latest update.',
    );
  }
}

class _ScheduledRideActionStatus extends StatelessWidget {
  const _ScheduledRideActionStatus({
    required this.message,
    required this.child,
  });

  final String message;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          message,
          style: Theme.of(
            context,
          ).textTheme.bodyMedium?.copyWith(color: const Color(0xFF475569)),
        ),
        const SizedBox(height: 10),
        child,
      ],
    );
  }
}

class _ScheduledRideTimelineCard extends StatelessWidget {
  const _ScheduledRideTimelineCard({required this.viewState});

  final ScheduledRideViewState viewState;

  static const _steps = <String>[
    'Seat reserved',
    'Driver assignment',
    'Driver assigned',
    'Pickup',
    'Ride active',
    'Completed',
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final activeIndex = _activeStepIndex(viewState.timelinePhase);
    final issueIndex = _issueStepIndex(viewState.timelinePhase);
    return _SectionCard(
      child: Semantics(
        label: 'Ride progress. ${viewState.lifecycle.statusLabel}.',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Ride progress',
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 12),
            for (var index = 0; index < _steps.length; index++)
              _TimelineStepRow(
                title: _stepTitle(index, viewState.timelinePhase),
                state: _stepState(
                  index: index,
                  activeIndex: activeIndex,
                  issueIndex: issueIndex,
                  phase: viewState.timelinePhase,
                ),
                isLast: index == _steps.length - 1,
              ),
          ],
        ),
      ),
    );
  }

  static String _stepTitle(int index, ScheduledRideTimelinePhase phase) {
    if (index == 0 && phase == ScheduledRideTimelinePhase.seatReserved) {
      return 'Matching riders';
    }
    return _steps[index];
  }

  static int _activeStepIndex(ScheduledRideTimelinePhase phase) {
    return switch (phase) {
      ScheduledRideTimelinePhase.seatReserved => 0,
      ScheduledRideTimelinePhase.driverAssignment => 1,
      ScheduledRideTimelinePhase.driverAssigned => 2,
      ScheduledRideTimelinePhase.pickup => 3,
      ScheduledRideTimelinePhase.rideActive => 4,
      ScheduledRideTimelinePhase.completed => 5,
      ScheduledRideTimelinePhase.matchingIssue => 1,
      ScheduledRideTimelinePhase.driverAssignmentIssue => 1,
      ScheduledRideTimelinePhase.pickupIssue => 3,
      ScheduledRideTimelinePhase.cancelled => 0,
    };
  }

  static int? _issueStepIndex(ScheduledRideTimelinePhase phase) {
    return switch (phase) {
      ScheduledRideTimelinePhase.matchingIssue => 1,
      ScheduledRideTimelinePhase.driverAssignmentIssue => 1,
      ScheduledRideTimelinePhase.pickupIssue => 3,
      ScheduledRideTimelinePhase.cancelled => 0,
      _ => null,
    };
  }

  static _TimelineStepState _stepState({
    required int index,
    required int activeIndex,
    required int? issueIndex,
    required ScheduledRideTimelinePhase phase,
  }) {
    if (issueIndex == index) {
      return phase == ScheduledRideTimelinePhase.cancelled
          ? _TimelineStepState.cancelled
          : _TimelineStepState.issue;
    }
    if (issueIndex != null) {
      return index < issueIndex
          ? _TimelineStepState.complete
          : _TimelineStepState.pending;
    }
    if (index < activeIndex) return _TimelineStepState.complete;
    if (index == activeIndex) return _TimelineStepState.current;
    return _TimelineStepState.pending;
  }
}

// Retained for the scheduled ride capacity surface while the current layout is simplified.
// ignore: unused_element
class _ScheduledRideSeatProgressCard extends StatelessWidget {
  const _ScheduledRideSeatProgressCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final seatCapacity = request.seatCapacity < 1 ? 1 : request.seatCapacity;
    final reservedSeats = request.seatCount.clamp(0, seatCapacity).toInt();
    final progress = (reservedSeats / seatCapacity).clamp(0.0, 1.0);
    final isGrouped = reservedSeats >= seatCapacity;
    final progressText = '$reservedSeats of $seatCapacity seats reserved';
    final helperText = isGrouped
        ? 'Your shared ride is grouped. Driver assignment is next.'
        : 'Waiting for more students to complete this shared ride.';

    return _SectionCard(
      child: Semantics(
        label: 'Shared ride seats. $progressText.',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 42,
                  height: 42,
                  decoration: const BoxDecoration(
                    color: Color(0xFFEFF6FF),
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.event_seat_outlined,
                    color: Color(0xFF2563EB),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Shared ride seats',
                        style: theme.textTheme.titleMedium?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        progressText,
                        style: theme.textTheme.bodyLarge?.copyWith(
                          color: const Color(0xFF0F172A),
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            Semantics(
              label: progressText,
              value: '${(progress * 100).round()}%',
              child: ClipRRect(
                borderRadius: BorderRadius.circular(999),
                child: LinearProgressIndicator(
                  value: progress,
                  minHeight: 10,
                  backgroundColor: const Color(0xFFE2E8F0),
                  valueColor: AlwaysStoppedAnimation<Color>(
                    isGrouped
                        ? const Color(0xFF16A34A)
                        : const Color(0xFF2563EB),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 10),
            Text(
              helperText,
              style: theme.textTheme.bodyMedium?.copyWith(
                color: const Color(0xFF475569),
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

enum _TimelineStepState { complete, current, pending, issue, cancelled }

class _TimelineStepRow extends StatelessWidget {
  const _TimelineStepRow({
    required this.title,
    required this.state,
    required this.isLast,
  });

  final String title;
  final _TimelineStepState state;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = _color(state);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Column(
          children: [
            Container(
              width: 24,
              height: 24,
              decoration: BoxDecoration(color: color, shape: BoxShape.circle),
              child: Icon(_icon(state), color: Colors.white, size: 15),
            ),
            if (!isLast)
              Container(
                width: 2,
                height: 24,
                color: state == _TimelineStepState.pending
                    ? const Color(0xFFE2E8F0)
                    : color.withValues(alpha: 0.45),
              ),
          ],
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Padding(
            padding: EdgeInsets.only(bottom: isLast ? 0 : 18),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    title,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: state == _TimelineStepState.pending
                          ? FontWeight.w500
                          : FontWeight.w800,
                      color: state == _TimelineStepState.pending
                          ? const Color(0xFF64748B)
                          : const Color(0xFF0F172A),
                    ),
                  ),
                ),
                Text(
                  _label(state),
                  style: theme.textTheme.labelMedium?.copyWith(
                    color: color,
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

  static IconData _icon(_TimelineStepState state) {
    return switch (state) {
      _TimelineStepState.complete => Icons.check_rounded,
      _TimelineStepState.current => Icons.radio_button_checked_rounded,
      _TimelineStepState.pending => Icons.circle_outlined,
      _TimelineStepState.issue => Icons.priority_high_rounded,
      _TimelineStepState.cancelled => Icons.close_rounded,
    };
  }

  static Color _color(_TimelineStepState state) {
    return switch (state) {
      _TimelineStepState.complete => const Color(0xFF16A34A),
      _TimelineStepState.current => const Color(0xFF2563EB),
      _TimelineStepState.pending => const Color(0xFFCBD5E1),
      _TimelineStepState.issue => const Color(0xFFDC2626),
      _TimelineStepState.cancelled => const Color(0xFF64748B),
    };
  }

  static String _label(_TimelineStepState state) {
    return switch (state) {
      _TimelineStepState.complete => 'Done',
      _TimelineStepState.current => 'Now',
      _TimelineStepState.pending => 'Next',
      _TimelineStepState.issue => 'Issue',
      _TimelineStepState.cancelled => 'Cancelled',
    };
  }
}

class _ScheduledRideSummaryCard extends StatelessWidget {
  const _ScheduledRideSummaryCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return _SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Shared Ride summary',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 12),
          _DetailRow(
            icon: Icons.location_on_outlined,
            label: 'Pickup',
            value: request.pickupName,
          ),
          _DetailRow(
            icon: Icons.flag_outlined,
            label: 'Destination',
            value: request.destinationName,
          ),
          _DetailRow(
            icon: Icons.schedule_outlined,
            label: 'Departure',
            value: _departureLabel(request),
          ),
          _DetailRow(
            icon: Icons.directions_car_outlined,
            label: 'Ride type',
            value: request.isShared
                ? 'Shared Scheduled Ride'
                : 'Scheduled Private Ride',
          ),
          _DetailRow(
            icon: Icons.event_seat_outlined,
            label: 'Seats occupied',
            value: '${request.seatCount}',
            isLast: true,
          ),
        ],
      ),
    );
  }
}

class _ScheduledRideLifecycleCard extends StatelessWidget {
  const _ScheduledRideLifecycleCard({required this.viewState});

  final ScheduledRideViewState viewState;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final lifecycle = viewState.lifecycle;
    return _SectionCard(
      child: Semantics(
        liveRegion: true,
        label:
            '${lifecycle.headline}. ${lifecycle.statusLabel}. ${lifecycle.message}',
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 52,
                  height: 52,
                  decoration: BoxDecoration(
                    color: lifecycle.color,
                    shape: BoxShape.circle,
                  ),
                  child: Icon(lifecycle.icon, color: Colors.white),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        lifecycle.headline,
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w900,
                          color: const Color(0xFF0F172A),
                        ),
                      ),
                      const SizedBox(height: 6),
                      _StatusPill(
                        label: lifecycle.statusLabel,
                        color: lifecycle.color,
                      ),
                      const SizedBox(height: 12),
                      Text(
                        lifecycle.message,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          height: 1.45,
                          color: const Color(0xFF334155),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (lifecycle.notes.isNotEmpty) ...[
              const SizedBox(height: 14),
              ...lifecycle.notes.map(
                (note) => Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: _MessageStrip(text: note),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _ScheduledRideDriverCard extends StatelessWidget {
  const _ScheduledRideDriverCard({
    required this.request,
    required this.showCallDriverAction,
    required this.callingDriver,
    required this.onCallDriver,
  });

  final RideRequest request;
  final bool showCallDriverAction;
  final bool callingDriver;
  final Future<void> Function()? onCallDriver;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tricycleId = request.vehicleInfo?.trim();
    return _SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Driver details',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 12),
          _DetailRow(
            icon: Icons.person_outline,
            label: 'Driver',
            value: request.driverName ?? 'Not available',
          ),
          _DetailRow(
            icon: Icons.phone_outlined,
            label: 'Phone',
            value: request.driverPhone ?? 'Not available',
          ),
          _DetailRow(
            icon: Icons.local_taxi_outlined,
            label: 'Tricycle ID',
            value: tricycleId == null || tricycleId.isEmpty
                ? 'Not available'
                : tricycleId,
            isLast: true,
          ),
          const SizedBox(height: 12),
          Text(
            'Identify your driver with the above Tricycle ID when you get to your pickup point by checking the front of the tricycle.',
            style: theme.textTheme.bodySmall?.copyWith(
              color: const Color(0xFF475569),
              height: 1.4,
            ),
          ),
          if (showCallDriverAction) ...[
            const SizedBox(height: 12),
            SizedBox(
              height: 48,
              child: FilledButton.icon(
                onPressed: callingDriver || onCallDriver == null
                    ? null
                    : () => unawaited(onCallDriver!()),
                icon: callingDriver
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.call_outlined),
                label: Text(
                  callingDriver ? 'Calling driver...' : 'Call Driver',
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _ScheduledRideFareCard extends StatelessWidget {
  const _ScheduledRideFareCard({
    required this.request,
    required this.title,
    required this.showPayAction,
    required this.openingPayment,
    required this.onPay,
  });

  final RideRequest request;
  final String title;
  final bool showPayAction;
  final bool openingPayment;
  final Future<void> Function()? onPay;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final hasFareMessage =
        request.fareMessage != null && request.fareMessage!.trim().isNotEmpty;
    final isSharedScheduledRide =
        request.rideType == RideRequest.rideTypeShared &&
        request.scheduleType == RideRequest.scheduleTypeScheduled;
    final fareAmountNaira = isSharedScheduledRide
        ? request.payableAmountNaira
        : request.fareNaira;
    final fareText = fareAmountNaira == null
        ? (hasFareMessage
              ? 'Please call driver for pricing'
              : 'Calculating fare...')
        : formatNaira(fareAmountNaira);

    return _SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 12),
          _DetailRow(
            icon: Icons.payments_outlined,
            label: 'Fare',
            value: fareText,
          ),
          _DetailRow(
            icon: Icons.receipt_long_outlined,
            label: 'Payment status',
            value: _formatPaymentStatus(request.paymentStatus),
            isLast: !hasFareMessage,
          ),
          if (hasFareMessage) ...[
            const SizedBox(height: 12),
            _MessageStrip(text: request.fareMessage!),
          ],
          if (showPayAction) ...[
            const SizedBox(height: 12),
            SizedBox(
              height: 48,
              child: FilledButton.icon(
                onPressed: openingPayment || onPay == null
                    ? null
                    : () => unawaited(onPay!()),
                icon: openingPayment
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.payments_rounded),
                label: Text(openingPayment ? 'Opening payment...' : 'Pay'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _ScheduledRideGraceCard extends StatelessWidget {
  const _ScheduledRideGraceCard({required this.request});

  final RideRequest request;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return _SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Grace time left',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 12),
          _GraceCountdownText(graceWindowEndsAtMs: request.graceWindowEndsAtMs),
        ],
      ),
    );
  }
}

class _ScheduledRideRecoveryCard extends StatelessWidget {
  const _ScheduledRideRecoveryCard({
    required this.request,
    required this.recovery,
    required this.showInlineCancelAction,
    required this.cancellingRide,
    this.onCancel,
  });

  final RideRequest request;
  final ScheduledRideRecoverySpec recovery;
  final bool showInlineCancelAction;
  final bool cancellingRide;
  final Future<void> Function()? onCancel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return _SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            recovery.title,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            recovery.message,
            style: theme.textTheme.bodyMedium?.copyWith(
              height: 1.45,
              color: const Color(0xFF334155),
            ),
          ),
          if (recovery.showAlternatives) ...[
            const SizedBox(height: 12),
            Text(
              recovery.alternativesTitle ?? 'Available times',
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w700,
                color: const Color(0xFF0F172A),
              ),
            ),
            const SizedBox(height: 8),
            ...request.suggestedAlternatives.map(
              (alternative) => ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.schedule_outlined),
                title: Text(alternative.scheduledTimeLabel),
                subtitle: Text(
                  'Available for a new booking on ${alternative.scheduledDate}',
                ),
                trailing: alternative.availableSeats == null
                    ? null
                    : Text(
                        '${alternative.availableSeats} seat${alternative.availableSeats == 1 ? '' : 's'}',
                      ),
              ),
            ),
          ],
          if (recovery.instructions.isNotEmpty) ...[
            const SizedBox(height: 12),
            Text(
              'Next steps',
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w700,
                color: const Color(0xFF0F172A),
              ),
            ),
            const SizedBox(height: 8),
            ...recovery.instructions.map(
              (instruction) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Padding(
                      padding: EdgeInsets.only(top: 3),
                      child: Icon(
                        Icons.arrow_right_alt_rounded,
                        size: 18,
                        color: Color(0xFF2563EB),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        instruction,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          height: 1.45,
                          color: const Color(0xFF334155),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
          if (showInlineCancelAction) ...[
            const SizedBox(height: 12),
            SizedBox(
              height: 48,
              child: OutlinedButton(
                onPressed: cancellingRide || onCancel == null
                    ? null
                    : () => unawaited(onCancel!()),
                child: Text(
                  cancellingRide ? 'Cancelling ride...' : 'Cancel Ride',
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: Theme.of(context).textTheme.labelLarge?.copyWith(
          color: color,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class _MessageStrip extends StatelessWidget {
  const _MessageStrip({required this.text});

  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: const Color(0xFFE2E8F0)),
      ),
      child: Text(
        text,
        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
          color: const Color(0xFF334155),
          height: 1.4,
        ),
      ),
    );
  }
}

class _GraceCountdownText extends StatefulWidget {
  const _GraceCountdownText({required this.graceWindowEndsAtMs});

  final int? graceWindowEndsAtMs;

  @override
  State<_GraceCountdownText> createState() => _GraceCountdownTextState();
}

class _GraceCountdownTextState extends State<_GraceCountdownText> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    if (widget.graceWindowEndsAtMs != null) {
      _timer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final endsAtMs = widget.graceWindowEndsAtMs;
    final text = endsAtMs == null
        ? 'Grace window in progress'
        : _formatCountdown(endsAtMs);
    return Text(
      text,
      style: Theme.of(context).textTheme.headlineSmall?.copyWith(
        fontWeight: FontWeight.w900,
        color: const Color(0xFF0F172A),
      ),
    );
  }

  String _formatCountdown(int endsAtMs) {
    final remaining = Duration(
      milliseconds: endsAtMs - DateTime.now().millisecondsSinceEpoch,
    );
    final clamped = remaining.isNegative ? Duration.zero : remaining;
    final minutes = clamped.inMinutes.remainder(60).toString().padLeft(2, '0');
    final seconds = clamped.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$minutes:$seconds';
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        boxShadow: const [
          BoxShadow(
            color: Color(0x120F172A),
            blurRadius: 16,
            offset: Offset(0, 8),
          ),
        ],
      ),
      child: child,
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({
    required this.icon,
    required this.label,
    required this.value,
    this.isLast = false,
  });

  final IconData icon;
  final String label;
  final String value;
  final bool isLast;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 10),
      decoration: BoxDecoration(
        border: isLast
            ? null
            : const Border(bottom: BorderSide(color: Color(0xFFE2E8F0))),
      ),
      child: Row(
        children: [
          Icon(icon, size: 18, color: const Color(0xFF2563EB)),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              label,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: const Color(0xFF475569)),
            ),
          ),
          const SizedBox(width: 12),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                fontWeight: FontWeight.w800,
                color: const Color(0xFF0F172A),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ScheduledRideStatusLoadingView extends StatelessWidget {
  const _ScheduledRideStatusLoadingView();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(body: Center(child: CircularProgressIndicator()));
  }
}

String _departureLabel(RideRequest request) {
  return scheduleTimeWithRelativeDayLabel(
    scheduledDate: request.scheduledDate,
    scheduledTimeLabel: request.scheduledTimeLabel,
    scheduledDepartureAt: request.scheduledDepartureAt,
  );
}

String _formatPaymentStatus(String? paymentStatus) {
  final trimmed = paymentStatus?.trim();
  if (trimmed == null || trimmed.isEmpty) return 'Pending';
  return trimmed
      .split(RegExp(r'[_\s]+'))
      .where((part) => part.isNotEmpty)
      .map(
        (part) => '${part[0].toUpperCase()}${part.substring(1).toLowerCase()}',
      )
      .join(' ');
}

String _minuteCountLabel(int minutes) {
  return '$minutes ${minutes == 1 ? 'minute' : 'minutes'}';
}

String _formatTimeOnly(DateTime time) {
  final local = time.toLocal();
  final hour = local.hour == 0
      ? 12
      : (local.hour > 12 ? local.hour - 12 : local.hour);
  final minute = local.minute.toString().padLeft(2, '0');
  final suffix = local.hour >= 12 ? 'PM' : 'AM';
  return '$hour:$minute $suffix';
}
