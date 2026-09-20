import 'dart:async';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../features/auth/auth_service.dart';
import '../map/offline_map_view.dart';
import '../models/map_location.dart';
import '../models/ride_request.dart';
import '../models/scheduled_batch_alternative.dart';
import '../services/pickup_service.dart';
import '../services/ride_config_service.dart';
import '../services/ride_recovery_service.dart';
import '../services/ride_scheduling_runtime.dart';
import '../services/ride_service.dart';
import '../services/ride_session_service.dart';
import '../services/shared_scheduled_ride_onboarding_service.dart';
import '../services/sync_service.dart';
import '../services/wallet_read_model_service.dart';
import '../state/app_controller.dart';
import '../ui/ride_request_wallet_gate.dart';
import '../ui/ride_request_blockers.dart';
import '../ui/schedule_options.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/ride_request_panel.dart';
import '../widgets/shared_scheduled_ride_onboarding_dialog.dart';
import 'scheduled_ride_status_screen.dart';
import 'waiting_for_driver_screen.dart';

class RequestRideScreen extends StatefulWidget {
  const RequestRideScreen({super.key});

  @override
  State<RequestRideScreen> createState() => _RequestRideScreenState();
}

class _RequestRideScreenState extends State<RequestRideScreen> {
  MapLocation? _selectedPickup;
  MapLocation? _selectedDestination;
  LatLng? _draftPickupPoint;
  bool _scheduleEnabled = true;
  String? _selectedScheduleDate;
  String? _selectedScheduleTime;
  bool _sharedRide = true;
  int _seatCount = 1;
  bool _requesting = false;
  bool _recoveringRide = false;
  String? _startupRecoveryKey;
  String? _scheduleSelectionNotice;
  WalletReadModelService? _walletService;
  Stream<WalletBalanceReadModel>? _walletStream;
  RideSchedulingRuntime? _rideSchedulingRuntime;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final walletService = context.read<WalletReadModelService>();
    if (!identical(_walletService, walletService)) {
      _walletService = walletService;
      _walletStream = walletService.watchCurrentUserWallet();
    }
    final rideSchedulingRuntime = context.read<RideSchedulingRuntime?>();
    if (!identical(_rideSchedulingRuntime, rideSchedulingRuntime)) {
      _rideSchedulingRuntime = rideSchedulingRuntime;
      if (rideSchedulingRuntime != null) {
        unawaited(_prepareRideSchedulingQuietly(rideSchedulingRuntime));
      }
    }
    final sharedScheduledPolicy = context
        .read<RideConfigService>()
        .sharedScheduledPolicy;
    if (_scheduleEnabled &&
        sharedScheduledPolicy.enabled &&
        _selectedScheduleDate == null &&
        _selectedScheduleTime == null) {
      _selectNextAvailableSchedule(policy: sharedScheduledPolicy);
    }
    _scheduleStartupRecoveryProbe();
  }

  @override
  Widget build(BuildContext context) {
    final pickupService = context.watch<PickupService>();
    final hasRecoverableStudentRide = context.select(
      (RideSessionService service) => service.hasRecoverableStudentRide,
    );
    final rideConfig = context.watch<RideConfigService>();
    final sharedSeatCapacity = rideConfig.sharedRideSeatCapacity;
    final sharedScheduledPolicy = rideConfig.sharedScheduledPolicy;
    final effectiveScheduleEnabled =
        _scheduleEnabled && sharedScheduledPolicy.enabled;
    final sharedScheduledDispatchLead = Duration(
      minutes: sharedScheduledPolicy.dispatchLeadMinutes,
    );
    final sharedScheduledBookingCutoffBuffer = Duration(
      minutes: sharedScheduledPolicy.bookingCutoffBufferMinutes,
    );
    final sharedScheduledUtcOffset = Duration(
      minutes: sharedScheduledPolicy.utcOffsetMinutes,
    );
    final sharedScheduledLatestArrivalWindow = Duration(
      minutes: sharedScheduledPolicy.latestArrivalWindowMinutes,
    );
    final effectiveSeatCount = _seatCount.clamp(1, sharedSeatCapacity).toInt();
    if (_sharedRide && effectiveSeatCount != _seatCount) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        setState(() => _seatCount = effectiveSeatCount);
      });
    }
    final destinationLocations = pickupService.hubDestinationLocations;
    final scheduleDateOptions = sharedScheduledPolicy.enabled
        ? buildScheduleDateOptions(
            dispatchLead: sharedScheduledDispatchLead,
            bookingCutoffBuffer: sharedScheduledBookingCutoffBuffer,
            utcOffset: sharedScheduledUtcOffset,
            latestArrivalWindow: sharedScheduledLatestArrivalWindow,
            startMinutes: sharedScheduledPolicy.startMinutes,
            endMinutes: sharedScheduledPolicy.endMinutes,
            intervalMinutes: sharedScheduledPolicy.intervalMinutes,
            bookingDaysAhead: sharedScheduledPolicy.bookingDaysAhead,
          )
        : const <ScheduleDateOption>[];
    final availableScheduleDates = scheduleDateOptions
        .map((option) => option.value)
        .toSet();
    final panelScheduleDate =
        effectiveScheduleEnabled &&
            _selectedScheduleDate != null &&
            availableScheduleDates.contains(_selectedScheduleDate)
        ? _selectedScheduleDate
        : null;
    final panelScheduleTimeOptions =
        effectiveScheduleEnabled && panelScheduleDate != null
        ? buildScheduleTimeOptionsForDate(
            scheduledDate: panelScheduleDate,
            dispatchLead: sharedScheduledDispatchLead,
            bookingCutoffBuffer: sharedScheduledBookingCutoffBuffer,
            utcOffset: sharedScheduledUtcOffset,
            latestArrivalWindow: sharedScheduledLatestArrivalWindow,
            startMinutes: sharedScheduledPolicy.startMinutes,
            endMinutes: sharedScheduledPolicy.endMinutes,
            intervalMinutes: sharedScheduledPolicy.intervalMinutes,
          )
        : const <ScheduleTimeOption>[];
    final selectedScheduleTimeOption = _findSelectedScheduleTimeOption(
      panelScheduleTimeOptions,
      _selectedScheduleTime,
    );
    final selectedScheduleTime = panelScheduleDate == null
        ? null
        : _selectedScheduleTime;
    final selectedScheduleTimeIsLocallyAvailable =
        selectedScheduleTimeOption?.isAvailable == true;
    final requestButtonLabel =
        _isSharedScheduledRide && selectedScheduleTime != null
        ? 'Schedule ${selectedScheduleTime.trim()} Ride'
        : 'Request Ride';

    final base = Theme.of(context);
    final scheme = base.colorScheme;

    final themed = base.copyWith(
      inputDecorationTheme: base.inputDecorationTheme.copyWith(
        filled: true,
        fillColor: Colors.white.withValues(alpha: 0.92),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: scheme.outlineVariant),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: BorderSide(color: scheme.outlineVariant),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(14),
          borderSide: const BorderSide(
            color: UnirideTheme.splashGold,
            width: 1.8,
          ),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: UnirideTheme.splashBlueTop,
          foregroundColor: Colors.white,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: UnirideTheme.splashBlueTop,
          textStyle: const TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
    );

    return Theme(
      data: themed,
      child: StreamBuilder<WalletBalanceReadModel>(
        stream: _walletStream,
        builder: (context, walletSnapshot) {
          final wallet =
              walletSnapshot.data ?? WalletBalanceReadModel.unavailable();
          final requestRideBlockReasons = buildRideRequestBlockReasons(
            wallet: wallet,
            requesting: _requesting,
            selectedPickup: _selectedPickup,
            selectedDestination: _selectedDestination,
            scheduleEnabled: effectiveScheduleEnabled,
            selectedScheduleDate: panelScheduleDate,
            selectedScheduleTime: selectedScheduleTime,
          );
          final walletBlockMessage = rideRequestWalletBlockMessage(wallet);
          final localScheduleAdvisory =
              effectiveScheduleEnabled &&
                  panelScheduleDate != null &&
                  selectedScheduleTime != null &&
                  !selectedScheduleTimeIsLocallyAvailable
              ? 'That time is close to pickup. If booking fails, choose another time or request a private ride.'
              : null;
          final requestButtonHelperText =
              walletBlockMessage ??
              _scheduleSelectionNotice ??
              localScheduleAdvisory;
          final canRequestRide = requestRideBlockReasons.isEmpty;

          return LayoutBuilder(
            builder: (context, constraints) {
              final metrics = _HomeLayoutMetrics.resolve(
                availableHeight: constraints.maxHeight,
                availableWidth: constraints.maxWidth,
                sharedRide: _sharedRide,
                scheduleEnabled: effectiveScheduleEnabled,
              );

              final content = Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _ActiveRideButton(
                    veryCompactLayout: metrics.veryCompact,
                    recoveringRide: _recoveringRide,
                    onRecoverRide: _recoverActiveRide,
                    showActiveRideDot: hasRecoverableStudentRide,
                  ),
                  SizedBox(height: metrics.statusToMapGap),
                  if (metrics.useScrollFallback)
                    SizedBox(
                      height: metrics.fallbackMapHeight,
                      child: _MapCard(
                        pickupService: pickupService,
                        selectedPickup: _selectedPickup,
                        draftPickupPoint: _draftPickupPoint,
                        onSelectPickup: (value) =>
                            setState(() => _selectedPickup = value),
                        onLongPressMap: (point) =>
                            _createCustomPickup(context, point),
                      ),
                    )
                  else
                    Expanded(
                      child: _MapCard(
                        pickupService: pickupService,
                        selectedPickup: _selectedPickup,
                        draftPickupPoint: _draftPickupPoint,
                        onSelectPickup: (value) =>
                            setState(() => _selectedPickup = value),
                        onLongPressMap: (point) =>
                            _createCustomPickup(context, point),
                      ),
                    ),
                  SizedBox(height: metrics.mapToPanelGap),
                  RideRequestPanel(
                    selectedPickup: _selectedPickup,
                    selectedDestination: _selectedDestination,
                    destinationOptions: destinationLocations,
                    scheduleEnabled: effectiveScheduleEnabled,
                    scheduleAvailable: sharedScheduledPolicy.enabled,
                    scheduleDateOptions: scheduleDateOptions,
                    selectedScheduleDate: panelScheduleDate,
                    scheduleTimeOptions: panelScheduleTimeOptions,
                    selectedScheduleTime: selectedScheduleTime,
                    sharedRide: _sharedRide,
                    seatCount: effectiveSeatCount,
                    sharedSeatCapacity: sharedSeatCapacity,
                    onChangePickup: () => _openPickupSearch(context),
                    onSharedRideChanged: (value) => setState(() {
                      _sharedRide = value;
                      if (!value) {
                        _seatCount = 1;
                      } else if (_seatCount > sharedSeatCapacity) {
                        _seatCount = sharedSeatCapacity;
                      }
                    }),
                    onSeatCountChanged: (value) =>
                        setState(() => _seatCount = value),
                    onScheduleEnabledChanged: (enabled) {
                      setState(() {
                        _scheduleEnabled = enabled;
                        if (!enabled) {
                          _selectedScheduleDate = null;
                          _selectedScheduleTime = null;
                          _scheduleSelectionNotice = null;
                        } else {
                          _selectNextAvailableSchedule(
                            policy: sharedScheduledPolicy,
                          );
                          _scheduleSelectionNotice = null;
                        }
                      });
                    },
                    onScheduleDateChanged: (value) => setState(() {
                      _selectedScheduleDate = value;
                      _scheduleSelectionNotice = null;
                      final nextTimes = value == null
                          ? const <ScheduleTimeOption>[]
                          : buildScheduleTimeOptionsForDate(
                              scheduledDate: value,
                              dispatchLead: sharedScheduledDispatchLead,
                              bookingCutoffBuffer:
                                  sharedScheduledBookingCutoffBuffer,
                              utcOffset: sharedScheduledUtcOffset,
                              latestArrivalWindow:
                                  sharedScheduledLatestArrivalWindow,
                              startMinutes: sharedScheduledPolicy.startMinutes,
                              endMinutes: sharedScheduledPolicy.endMinutes,
                              intervalMinutes:
                                  sharedScheduledPolicy.intervalMinutes,
                            );
                      final stillSelected = _findSelectedScheduleTimeOption(
                        nextTimes,
                        _selectedScheduleTime,
                      );
                      if (stillSelected == null || !stillSelected.isAvailable) {
                        _selectedScheduleTime =
                            _firstAvailableScheduleTimeLabel(nextTimes);
                      }
                    }),
                    onScheduleTimeChanged: (value) => setState(() {
                      _selectedScheduleTime = value;
                      _scheduleSelectionNotice = null;
                    }),
                    onSelectedDestination: (d) =>
                        setState(() => _selectedDestination = d),
                    onRequestRide: canRequestRide
                        ? () => _handleRequestRidePressed(context, wallet)
                        : null,
                    onRequestRideBlocked: canRequestRide
                        ? null
                        : () => _showRequestRideBlockedDialog(
                            context,
                            requestRideBlockReasons,
                          ),
                    compactLayout: metrics.compact,
                    veryCompactLayout: metrics.veryCompact,
                    requestButtonHeight: metrics.requestButtonHeight,
                    requestButtonLabel: requestButtonLabel,
                    requestButtonHelperText: requestButtonHelperText,
                  ),
                ],
              );

              if (metrics.useScrollFallback) {
                return SingleChildScrollView(
                  physics: const ClampingScrollPhysics(),
                  padding: EdgeInsets.fromLTRB(
                    metrics.horizontalPadding,
                    0,
                    metrics.horizontalPadding,
                    metrics.bottomPadding,
                  ),
                  child: content,
                );
              }

              return Padding(
                padding: EdgeInsets.fromLTRB(
                  metrics.horizontalPadding,
                  0,
                  metrics.horizontalPadding,
                  metrics.bottomPadding,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [Expanded(child: content)],
                ),
              );
            },
          );
        },
      ),
    );
  }

  bool get _isSharedScheduledRide =>
      _sharedRide &&
      _scheduleEnabled &&
      (_selectedScheduleDate?.trim().isNotEmpty ?? false) &&
      (_selectedScheduleTime?.trim().isNotEmpty ?? false);

  ScheduleTimeOption? _findSelectedScheduleTimeOption(
    List<ScheduleTimeOption> options,
    String? timeLabel,
  ) {
    if (timeLabel == null || timeLabel.trim().isEmpty) return null;
    for (final option in options) {
      if (option.timeLabel == timeLabel) return option;
    }
    return null;
  }

  String? _firstAvailableScheduleTimeLabel(List<ScheduleTimeOption> options) {
    for (final option in options) {
      if (option.isAvailable) return option.timeLabel;
    }
    return null;
  }

  void _selectNextAvailableSchedule({
    required SharedScheduledRidePolicy policy,
  }) {
    final schedule = defaultScheduledRideSchedule(
      dispatchLead: Duration(minutes: policy.dispatchLeadMinutes),
      bookingCutoffBuffer: Duration(minutes: policy.bookingCutoffBufferMinutes),
      utcOffset: Duration(minutes: policy.utcOffsetMinutes),
      latestArrivalWindow: Duration(minutes: policy.latestArrivalWindowMinutes),
      startMinutes: policy.startMinutes,
      endMinutes: policy.endMinutes,
      intervalMinutes: policy.intervalMinutes,
      bookingDaysAhead: policy.bookingDaysAhead,
    );
    _selectedScheduleDate = schedule?.scheduledDate;
    _selectedScheduleTime = schedule?.scheduledTimeLabel;
  }

  Future<void> _handleRequestRidePressed(
    BuildContext context,
    WalletBalanceReadModel wallet,
  ) async {
    final walletBlockMessage = rideRequestWalletBlockMessage(wallet);
    if (walletBlockMessage != null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(walletBlockMessage)));
      return;
    }

    if (!_scheduleEnabled) {
      await _showRideRequestNotice(
        context,
        'On-demand rides are coming soon, for now, you can only schedule/book a ride ',
      );
      return;
    }

    if (!_sharedRide) {
      await _showRideRequestNotice(
        context,
        'If you want a private ride, simply select shared ride with 6 seats, which is the total number of seats available.',
      );
      return;
    }

    if (_isSharedScheduledRide) {
      final onboarding = context.read<SharedScheduledRideOnboardingService>();
      if (!onboarding.hasCompleted) {
        final shouldContinue = await SharedScheduledRideOnboardingDialog.show(
          context,
        );
        if (!context.mounted || !shouldContinue) return;
        await onboarding.markCompleted();
        if (!context.mounted) return;
      }
    }

    await _requestRide(context, wallet);
  }

  Future<void> _showRideRequestNotice(BuildContext context, String message) {
    return showDialog<void>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          content: Text(message),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('OK'),
            ),
          ],
        );
      },
    );
  }

  Future<void> _showRequestRideBlockedDialog(
    BuildContext context,
    List<String> reasons,
  ) {
    return showDialog<void>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          title: const Text('Cannot request ride'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('Fix the following before continuing:'),
                const SizedBox(height: 12),
                for (final reason in reasons)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text('• $reason'),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(),
              child: const Text('OK'),
            ),
          ],
        );
      },
    );
  }

  Future<void> _requestRide(
    BuildContext context,
    WalletBalanceReadModel wallet,
  ) async {
    if (_requesting) return;
    final walletBlockMessage = rideRequestWalletBlockMessage(wallet);
    if (walletBlockMessage != null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(walletBlockMessage)));
      return;
    }
    if (!await _ensureRideSchedulingReady()) return;
    if (!context.mounted) return;
    final pickup = _selectedPickup;
    final destination = _selectedDestination;
    if (pickup == null || destination == null) return;
    final rideConfig = context.read<RideConfigService>();
    final sharedScheduledPolicy = rideConfig.sharedScheduledPolicy;
    if (_scheduleEnabled && !sharedScheduledPolicy.enabled) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Scheduled shared rides are temporarily unavailable.'),
        ),
      );
      return;
    }
    final scheduledDate = _scheduleEnabled ? _selectedScheduleDate : null;
    final scheduledTimeLabel = _scheduleEnabled ? _selectedScheduleTime : null;
    if (_scheduleEnabled && !_sharedRide) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Scheduled rides are currently available for shared rides.',
          ),
        ),
      );
      return;
    }
    if (_scheduleEnabled &&
        ((scheduledDate == null || scheduledDate.trim().isEmpty) ||
            (scheduledTimeLabel == null ||
                scheduledTimeLabel.trim().isEmpty))) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Choose an available schedule day and time.'),
        ),
      );
      return;
    }
    final schedule = _scheduleEnabled
        ? buildScheduledRideSchedule(
            scheduledDate: scheduledDate!,
            scheduledTimeLabel: scheduledTimeLabel!,
            dispatchLead: Duration(
              minutes: sharedScheduledPolicy.dispatchLeadMinutes,
            ),
            utcOffset: Duration(
              minutes: sharedScheduledPolicy.utcOffsetMinutes,
            ),
            latestArrivalWindow: Duration(
              minutes: sharedScheduledPolicy.latestArrivalWindowMinutes,
            ),
          )
        : null;
    if (_scheduleEnabled && schedule == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Choose a valid schedule day and time.')),
      );
      return;
    }
    if (_scheduleEnabled &&
        schedule != null &&
        !schedule.canBookSharedScheduled(
          bookingCutoffBuffer: Duration(
            minutes: sharedScheduledPolicy.bookingCutoffBufferMinutes,
          ),
        )) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Shared scheduled rides close ${formatDispatchLeadLabel(Duration(minutes: sharedScheduledPolicy.dispatchLeadMinutes + sharedScheduledPolicy.bookingCutoffBufferMinutes))} before pickup.',
          ),
        ),
      );
      return;
    }
    final sync = context.read<SyncService>();
    final rideSession = context.read<RideSessionService>();
    final app = context.read<AppController>();
    final pickupService = context.read<PickupService>();
    final profile = app.profile;
    final navigator = Navigator.of(context);
    setState(() => _requesting = true);
    try {
      if (_sharedRide && !app.isOnline) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Shared rides need internet to match passengers.'),
          ),
        );
        return;
      }
      if (_sharedRide &&
          (!pickupService.hubPickupLocations.any(
                (location) => location.id == pickup.id,
              ) ||
              !pickupService.hubDestinationLocations.any(
                (location) => location.id == destination.id,
              ))) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Shared rides require a listed pickup and destination hub.',
            ),
          ),
        );
        return;
      }
      if (_sharedRide && _seatCount > rideConfig.sharedRideSeatCapacity) {
        await rideConfig.refresh();
        if (!context.mounted) return;
        final latestCapacity = rideConfig.sharedRideSeatCapacity;
        setState(() => _seatCount = latestCapacity);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'Shared rides allow up to $latestCapacity seat${latestCapacity == 1 ? '' : 's'}. Choose again.',
            ),
          ),
        );
        return;
      }
      final request = await sync.createRideRequest(
        pickup: pickup,
        destination: destination,
        studentName: profile?.name,
        studentPhone: profile?.phone,
        scheduledTimeLabel: schedule?.scheduledTimeLabel,
        scheduleType: schedule == null
            ? RideRequest.scheduleTypeOnDemand
            : RideRequest.scheduleTypeScheduled,
        scheduledDate: schedule?.scheduledDate,
        scheduledDepartureAt: schedule?.scheduledDepartureAt,
        latestArrivalAt: schedule?.latestArrivalAt,
        dispatchAt: schedule?.dispatchAt,
        rideType: _sharedRide
            ? RideRequest.rideTypeShared
            : RideRequest.rideTypePrivate,
        seatCount: _seatCount,
      );
      if (request.isScheduled) {
        await rideSession.saveStudentScheduledStatus(
          request.id,
          status: request.status,
        );
      } else {
        await rideSession.saveStudentWaiting(
          request.id,
          status: request.status,
        );
      }

      if (!app.isOnline) {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text(UserFacingMessages.rideRequestQueued)),
          );
        }
      }

      if (!context.mounted) return;
      await navigator.push(
        MaterialPageRoute(
          builder: (_) => request.isScheduled
              ? ScheduledRideStatusScreen(requestId: request.id)
              : WaitingForDriverScreen(requestId: request.id),
        ),
      );
    } on RideServiceException catch (e) {
      if (e.isInvalidSharedSeatCount) {
        await rideConfig.refresh();
        if (!context.mounted) return;
        final latestCapacity = rideConfig.sharedRideSeatCapacity;
        setState(
          () => _seatCount = _seatCount.clamp(1, latestCapacity).toInt(),
        );
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'Shared ride capacity changed. Choose up to $latestCapacity seat${latestCapacity == 1 ? '' : 's'}.',
            ),
          ),
        );
        return;
      }
      if (e.isScheduledBatchFull) {
        if (!context.mounted) return;
        final alternative = await _showScheduledBatchFullDialog(
          context,
          requestedTimeLabel: scheduledTimeLabel?.trim(),
          alternatives: e.scheduledBatchAlternatives,
        );
        if (!context.mounted || alternative == null) return;
        setState(() {
          _scheduleEnabled = true;
          _selectedScheduleDate = alternative.scheduledDate;
          _selectedScheduleTime = alternative.scheduledTimeLabel;
          _scheduleSelectionNotice =
              'Selected ${alternative.scheduledTimeLabel}. Tap Schedule Ride to book this time.';
        });
        return;
      }
      if (e.isScheduledCutoffPassed) {
        await rideConfig.refresh();
        if (!context.mounted) return;
        setState(() {
          _selectNextAvailableSchedule(
            policy: rideConfig.sharedScheduledPolicy,
          );
          _scheduleEnabled = true;
          _scheduleSelectionNotice =
              'That time just closed. Choose another available time.';
        });
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(e.message)));
        return;
      }
      if (!context.mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) {
        setState(() => _requesting = false);
      } else {
        _requesting = false;
      }
    }
  }

  Future<bool> _ensureRideSchedulingReady() async {
    final runtime = _rideSchedulingRuntime;
    if (runtime == null || runtime.isReady) return true;

    setState(() => _requesting = true);
    try {
      await runtime.ensureSubmissionReady();
      return mounted;
    } catch (_) {
      if (!mounted) return false;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not prepare ride scheduling. Please try again.'),
        ),
      );
      return false;
    } finally {
      if (mounted) {
        setState(() => _requesting = false);
      } else {
        _requesting = false;
      }
    }
  }

  Future<void> _prepareRideSchedulingQuietly(
    RideSchedulingRuntime runtime,
  ) async {
    try {
      await runtime.prepare();
      if (!mounted) return;
      unawaited(runtime.ensureRealtimeReady().catchError((Object _) {}));
    } catch (_) {
      // Submission retries through the same runtime and reports any failure.
    }
  }

  Future<void> _openPickupSearch(BuildContext context) async {
    final selected = await showModalBottomSheet<MapLocation>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => Consumer2<PickupService, RideSchedulingRuntime?>(
        builder: (context, pickups, runtime, _) => _PickupSearchSheet(
          locations: pickups.hubPickupLocations,
          selectedId: _selectedPickup?.id,
          loading:
              runtime != null && !runtime.isReady && runtime.lastError == null,
          onRetry: runtime?.lastError == null
              ? null
              : () => unawaited(_prepareRideSchedulingQuietly(runtime!)),
        ),
      ),
    );
    if (!context.mounted || selected == null) return;
    setState(() => _selectedPickup = selected);
  }

  Future<ScheduledBatchAlternative?> _showScheduledBatchFullDialog(
    BuildContext context, {
    required String? requestedTimeLabel,
    required List<ScheduledBatchAlternative> alternatives,
  }) {
    final requested = requestedTimeLabel == null || requestedTimeLabel.isEmpty
        ? 'That time'
        : requestedTimeLabel;
    return showDialog<ScheduledBatchAlternative>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: Text('$requested is full'),
          content: alternatives.isEmpty
              ? const Text(
                  'No nearby batches are available on this route right now.',
                )
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text('Choose another available time.'),
                    const SizedBox(height: 12),
                    ...alternatives.map((alternative) {
                      final seats = alternative.availableSeats;
                      final seatLabel = seats == null
                          ? null
                          : '$seats seat${seats == 1 ? '' : 's'} left';
                      return ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(
                          scheduleDateTimeLabel(
                            scheduledDate: alternative.scheduledDate,
                            scheduledTimeLabel: alternative.scheduledTimeLabel,
                          ),
                        ),
                        subtitle: seatLabel == null ? null : Text(seatLabel),
                        trailing: const Text('Use this time'),
                        onTap: () => Navigator.of(context).pop(alternative),
                      );
                    }),
                  ],
                ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Keep Current Time'),
            ),
          ],
        );
      },
    );
  }

  Future<void> _createCustomPickup(BuildContext context, LatLng point) async {
    setState(() => _draftPickupPoint = point);

    final pickupService = context.read<PickupService>();
    final controller = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (context) {
        return AlertDialog(
          title: const Text('Name this location'),
          content: TextField(
            controller: controller,
            decoration: const InputDecoration(hintText: 'e.g. Hostel Front'),
            autofocus: true,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => Navigator.of(context).pop(controller.text),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(controller.text),
              child: const Text('Save Pickup'),
            ),
          ],
        );
      },
    );

    if (!mounted) return;
    setState(() => _draftPickupPoint = null);

    final trimmed = name?.trim();
    if (trimmed == null || trimmed.isEmpty) return;

    final created = await pickupService.addCustomPickup(
      name: trimmed,
      point: point,
    );
    if (!mounted) return;
    setState(() => _selectedPickup = created);
  }

  Future<void> _recoverActiveRide() async {
    if (_recoveringRide) return;

    FocusScope.of(context).unfocus();
    setState(() => _recoveringRide = true);

    try {
      final recovered = await context
          .read<RideRecoveryService>()
          .recoverCurrentUser(context, force: true, replaceCurrentRoute: false);
      if (!mounted || recovered) return;

      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('No active ride found.')));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Could not load your active ride right now.'),
        ),
      );
    } finally {
      if (mounted) {
        setState(() => _recoveringRide = false);
      }
    }
  }

  void _scheduleStartupRecoveryProbe() {
    final auth = context.read<AuthService?>();
    final controller = context.read<AppController>();
    final userId = auth?.currentUser?.uid;
    final userType = controller.userType;
    final profile = controller.profile;

    if (userId == null || userType == null || profile == null) {
      _startupRecoveryKey = null;
      return;
    }

    if (userType != UserType.student) {
      _startupRecoveryKey = null;
      return;
    }

    final key = '$userId|${userType.name}';
    if (_startupRecoveryKey == key) return;
    _startupRecoveryKey = key;

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      unawaited(_recoverAfterLocalPreparation());
    });
  }

  Future<void> _recoverAfterLocalPreparation() async {
    try {
      await _rideSchedulingRuntime?.ensureLocalReady();
      if (!mounted) return;
      await context.read<RideRecoveryService>().recoverStartup(context);
    } catch (_) {
      // Explicit submission and recovery retain their own retry controls.
    }
  }
}

class _MapCard extends StatelessWidget {
  const _MapCard({
    required this.pickupService,
    required this.selectedPickup,
    required this.draftPickupPoint,
    required this.onSelectPickup,
    required this.onLongPressMap,
  });

  final PickupService pickupService;
  final MapLocation? selectedPickup;
  final LatLng? draftPickupPoint;
  final ValueChanged<MapLocation> onSelectPickup;
  final ValueChanged<LatLng> onLongPressMap;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color: const Color(0xFFF7FAFC),
        borderRadius: BorderRadius.circular(22),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.08),
            blurRadius: 18,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      clipBehavior: Clip.antiAlias,
      child: OfflineMapView(
        hubLocations: pickupService.hubLocations,
        customLocations: pickupService.customLocations,
        selectedLocation: selectedPickup,
        onSelectPickup: onSelectPickup,
        draftPickupPoint: draftPickupPoint,
        onLongPressMap: onLongPressMap,
      ),
    );
  }
}

class _HomeLayoutMetrics {
  const _HomeLayoutMetrics({
    required this.compact,
    required this.veryCompact,
    required this.useScrollFallback,
    required this.horizontalPadding,
    required this.bottomPadding,
    required this.statusToMapGap,
    required this.mapToPanelGap,
    required this.requestButtonHeight,
    required this.fallbackMapHeight,
  });

  final bool compact;
  final bool veryCompact;
  final bool useScrollFallback;
  final double horizontalPadding;
  final double bottomPadding;
  final double statusToMapGap;
  final double mapToPanelGap;
  final double requestButtonHeight;
  final double fallbackMapHeight;

  static _HomeLayoutMetrics resolve({
    required double availableHeight,
    required double availableWidth,
    required bool sharedRide,
    required bool scheduleEnabled,
  }) {
    final veryCompact = availableHeight < 610;
    final compact = availableHeight < 700;
    final horizontalPadding = compact ? 18.0 : 22.0;
    final bottomPadding = veryCompact
        ? 10.0
        : compact
        ? 12.0
        : 20.0;
    final statusToMapGap = veryCompact
        ? 8.0
        : compact
        ? 12.0
        : 22.0;
    final mapToPanelGap = veryCompact
        ? 10.0
        : compact
        ? 14.0
        : 22.0;
    final requestButtonHeight = veryCompact
        ? 52.0
        : compact
        ? 58.0
        : 68.0;
    final fieldIconExtent = veryCompact
        ? 42.0
        : compact
        ? 46.0
        : 50.0;
    final fieldVerticalPadding = veryCompact
        ? 6.0
        : compact
        ? 8.0
        : 12.0;
    final cardPaddingVertical = veryCompact
        ? 20.0
        : compact
        ? 24.0
        : 32.0;
    final segmentHeight = veryCompact
        ? 40.0
        : compact
        ? 43.0
        : 47.0;
    final panelGap = veryCompact
        ? 8.0
        : compact
        ? 10.0
        : 14.0;
    final segmentTopGap = veryCompact ? 8.0 : 12.0;
    final dropdownHeight = compact ? 54.0 : 60.0;
    final scheduleIconExtent = veryCompact
        ? 42.0
        : compact
        ? 46.0
        : 50.0;
    final schedulePaddingVertical = veryCompact
        ? 16.0
        : compact
        ? 20.0
        : 28.0;

    final fieldHeight = fieldIconExtent + (fieldVerticalPadding * 2);
    final selectionCardHeight =
        cardPaddingVertical +
        fieldHeight +
        1 +
        fieldHeight +
        segmentTopGap +
        segmentHeight +
        (sharedRide ? segmentTopGap + dropdownHeight : 0);
    final scheduleCardHeight =
        schedulePaddingVertical +
        scheduleIconExtent +
        (scheduleEnabled ? panelGap + dropdownHeight : 0);
    final statusHeight = veryCompact
        ? 34.0
        : compact
        ? 38.0
        : 42.0;
    final panelHeight =
        selectionCardHeight +
        panelGap +
        scheduleCardHeight +
        panelGap +
        requestButtonHeight;
    final reservedHeight =
        bottomPadding +
        statusHeight +
        statusToMapGap +
        mapToPanelGap +
        panelHeight;
    final minMapHeight = veryCompact
        ? 132.0
        : compact
        ? 170.0
        : 220.0;
    final remainingForMap = availableHeight - reservedHeight;
    final fallbackMapHeight = (availableWidth - (horizontalPadding * 2)) * 0.62;

    return _HomeLayoutMetrics(
      compact: compact,
      veryCompact: veryCompact,
      useScrollFallback: remainingForMap < minMapHeight,
      horizontalPadding: horizontalPadding,
      bottomPadding: bottomPadding,
      statusToMapGap: statusToMapGap,
      mapToPanelGap: mapToPanelGap,
      requestButtonHeight: requestButtonHeight,
      fallbackMapHeight: fallbackMapHeight
          .clamp(minMapHeight, 260.0)
          .toDouble(),
    );
  }
}

class _PickupSearchSheet extends StatefulWidget {
  const _PickupSearchSheet({
    required this.locations,
    required this.selectedId,
    this.loading = false,
    this.onRetry,
  });

  final List<MapLocation> locations;
  final String? selectedId;
  final bool loading;
  final VoidCallback? onRetry;

  @override
  State<_PickupSearchSheet> createState() => _PickupSearchSheetState();
}

class _PickupSearchSheetState extends State<_PickupSearchSheet> {
  final _controller = TextEditingController();

  @override
  Widget build(BuildContext context) {
    final query = _controller.text.trim().toLowerCase();
    final filtered = query.isEmpty
        ? widget.locations
        : widget.locations
              .where((l) => l.name.toLowerCase().contains(query))
              .toList();

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          left: 16,
          right: 16,
          bottom: MediaQuery.of(context).viewInsets.bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 6),
            TextField(
              controller: _controller,
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search landmarks…',
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 12),
            if (widget.locations.isEmpty && widget.loading)
              const LinearProgressIndicator(),
            if (widget.locations.isEmpty && widget.onRetry != null)
              TextButton.icon(
                onPressed: widget.onRetry,
                icon: const Icon(Icons.refresh),
                label: const Text('Retry loading pickups'),
              ),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                itemCount: filtered.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, index) {
                  final l = filtered[index];
                  final selected = l.id == widget.selectedId;
                  return ListTile(
                    leading: Icon(selected ? Icons.check_circle : Icons.place),
                    title: Text(l.name),
                    onTap: () => Navigator.of(context).pop(l),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }
}

class _ActiveRideButton extends StatelessWidget {
  const _ActiveRideButton({
    required this.veryCompactLayout,
    required this.recoveringRide,
    required this.onRecoverRide,
    required this.showActiveRideDot,
  });

  final bool veryCompactLayout;
  final bool recoveringRide;
  final Future<void> Function() onRecoverRide;
  final bool showActiveRideDot;

  @override
  Widget build(BuildContext context) {
    final semanticLabel = showActiveRideDot
        ? 'My Active Ride. Active ride available.'
        : 'My Active Ride.';
    return Align(
      alignment: Alignment.centerLeft,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          SizedBox(
            height: veryCompactLayout ? 34 : 38,
            child: Semantics(
              button: true,
              enabled: !recoveringRide,
              label: recoveringRide ? 'Checking active ride.' : semanticLabel,
              child: FilledButton.icon(
                onPressed: recoveringRide ? null : onRecoverRide,
                icon: recoveringRide
                    ? SizedBox(
                        width: veryCompactLayout ? 15 : 16,
                        height: veryCompactLayout ? 15 : 16,
                        child: const CircularProgressIndicator(
                          strokeWidth: 2,
                          valueColor: AlwaysStoppedAnimation<Color>(
                            Colors.white,
                          ),
                        ),
                      )
                    : const Icon(Icons.local_taxi_rounded, size: 18),
                label: Text(
                  recoveringRide ? 'Checking ride...' : 'My Active Ride',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFE24D18),
                  foregroundColor: Colors.white,
                  disabledBackgroundColor: const Color(0xFFF18B66),
                  disabledForegroundColor: Colors.white,
                  elevation: 0,
                  padding: EdgeInsets.symmetric(
                    horizontal: veryCompactLayout ? 12 : 14,
                    vertical: 0,
                  ),
                  minimumSize: const Size(0, 0),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                  textStyle: Theme.of(
                    context,
                  ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w800),
                ),
              ),
            ),
          ),
          Positioned(
            top: -4,
            right: -4,
            child: IgnorePointer(
              child: ExcludeSemantics(
                child: AnimatedScale(
                  scale: showActiveRideDot ? 1 : 0,
                  duration: const Duration(milliseconds: 180),
                  curve: Curves.easeOut,
                  child: Container(
                    width: 14,
                    height: 14,
                    decoration: BoxDecoration(
                      color: const Color(0xFF22C55E),
                      shape: BoxShape.circle,
                      border: Border.all(color: Colors.white, width: 2),
                    ),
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
