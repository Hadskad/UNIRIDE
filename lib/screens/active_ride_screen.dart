import 'dart:async';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app/uniride_theme.dart';
import '../map/map_controller.dart';
import '../models/ride_offer.dart';
import '../services/driver_location_service.dart';
import '../services/ride_service.dart';
import '../services/ride_action_service.dart';
import '../services/ride_session_service.dart';
import '../state/app_controller.dart';
import '../ui/formatters.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/driver_tracking_panel.dart';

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
  final String versionText;

  @override
  State<ActiveRideScreen> createState() => _ActiveRideScreenState();
}

class _ActiveRideScreenState extends State<ActiveRideScreen> {
  static const _statusCompleted = 'completed';
  static const _statusWaiting = 'waiting';
  static const _statusCancelled = 'cancelled';

  late final OfflineMapController _mapController = OfflineMapController(
    assetMbtilesPath: 'assets/mbtiles/unimaid-2.mbtiles',
  );
  late final Future<OfflineMapTileConfig> _tileConfigFuture = _mapController
      .initTileConfig(requestedMinZoom: 14, requestedMaxZoom: 18);

  bool _updating = false;
  bool _calling = false;
  bool _refreshingDetails = false;
  bool _allowExit = false;
  Timer? _statusTimer;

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
    _studentName = widget.studentName;
    _studentPhone = widget.studentPhone;
    _fareNaira = widget.fareNaira;
    _driverToPickupMeters = widget.driverToPickupMeters;
    _routeBaseFareNaira = widget.routeBaseFareNaira;
    _driverPickupSurchargeNaira = widget.driverPickupSurchargeNaira;
    _fareMessage = widget.fareMessage;

    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_persistRideSession());
      unawaited(_refreshStudentDetailsIfNeeded());
    });

    _statusTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      final online = context.read<AppController>().isOnline;
      if (!online) return;
      unawaited(_pollRideStatus());
    });
  }

  @override
  void dispose() {
    _statusTimer?.cancel();
    _mapController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final offer = widget.offer;
    final controller = context.watch<AppController>();
    final locationService = context.watch<DriverLocationService>();
    final driverLoc = locationService.location;
    final trackingSummary = locationService.driverSummary;

    final studentName = (_studentName?.trim().isNotEmpty ?? false)
        ? _studentName!.trim()
        : 'Not available';
    final studentPhone = (_studentPhone?.trim().isNotEmpty ?? false)
        ? _studentPhone!.trim()
        : '';
    final canCall = studentPhone.isNotEmpty;

    final pickupDetail = (widget.pickupDetail?.trim().isNotEmpty ?? false)
        ? widget.pickupDetail!.trim()
        : 'Drop-off: ${offer.destinationName}';
    final scheduledTimeLabel = widget.scheduledTimeLabel?.trim();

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
                          onRefresh: controller.isOnline && !_refreshingDetails
                              ? () => unawaited(
                                  _refreshStudentDetails(showError: true),
                                )
                              : null,
                        ),
                        const SizedBox(height: 10),
                        DriverTrackingPanel(
                          summary: trackingSummary,
                          compact: true,
                        ),
                        const SizedBox(height: 10),
                        _FareCard(
                          fareNaira: _fareNaira,
                          driverToPickupMeters: _driverToPickupMeters,
                          routeBaseFareNaira: _routeBaseFareNaira,
                          driverPickupSurchargeNaira:
                              _driverPickupSurchargeNaira,
                          fareMessage: _fareMessage,
                        ),
                        if (scheduledTimeLabel != null &&
                            scheduledTimeLabel.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          _ScheduleCard(scheduledTimeLabel: scheduledTimeLabel),
                        ],
                        const SizedBox(height: 10),
                        _PassengerCard(
                          passengerName: studentName,
                          passengerPhone: studentPhone,
                          calling: _calling,
                          onCall: (!canCall || _calling)
                              ? null
                              : () => _callPhone(studentPhone),
                        ),
                        const SizedBox(height: 12),
                        _PickupCard(
                          pickupName: offer.pickupName,
                          pickupDetail: pickupDetail,
                        ),
                        const SizedBox(height: 14),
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

    await sessions.clear();
    await _allowAndPop(navigator);
  }

  Future<void> _pollRideStatus() async {
    final rideService = context.read<RideService>();
    final sessions = context.read<RideSessionService>();
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    RideStatusSnapshot snapshot;
    try {
      snapshot = await rideService.fetchRideStatus(rideId: widget.offer.id);
    } catch (_) {
      return;
    }
    if (!mounted) return;

    final nextFare = snapshot.fareNaira;
    final nextDriverToPickup = snapshot.driverToPickupMeters;
    final nextRouteBaseFare = snapshot.routeBaseFareNaira;
    final nextDriverPickupSurcharge = snapshot.driverPickupSurchargeNaira;
    final nextFareMessage = snapshot.fareMessage;
    if (nextFare != null ||
        nextDriverToPickup != null ||
        nextRouteBaseFare != null ||
        nextDriverPickupSurcharge != null ||
        nextFareMessage != null) {
      setState(() {
        if (nextFare != null) {
          _fareNaira = nextFare;
        }
        if (nextDriverToPickup != null) {
          _driverToPickupMeters = nextDriverToPickup;
        }
        if (nextRouteBaseFare != null) {
          _routeBaseFareNaira = nextRouteBaseFare;
        }
        if (nextDriverPickupSurcharge != null) {
          _driverPickupSurchargeNaira = nextDriverPickupSurcharge;
        }
        if (nextFareMessage != null) {
          _fareMessage = nextFareMessage;
        }
      });
    }

    final status = snapshot.status.trim().toLowerCase();
    if (status == _statusCancelled) {
      await sessions.clear();
      messenger.showSnackBar(
        const SnackBar(content: Text('Ride was cancelled by the student.')),
      );
      await _allowAndPop(navigator);
      return;
    }

    if (status == _statusWaiting) {
      // Request is no longer assigned to this driver (released back to pool).
      await sessions.clear();
      await _allowAndPop(navigator);
    }
  }

  Future<void> _allowAndPop(NavigatorState navigator) async {
    if (!_allowExit && mounted) {
      setState(() => _allowExit = true);
      await Future<void>.delayed(Duration.zero);
    }
    if (!mounted) return;
    navigator.pop();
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

  static String _normalizePhone(String input) {
    final trimmed = input.trim();
    if (trimmed.isEmpty) return '';
    return trimmed.replaceAll(RegExp(r'[^0-9\\+]'), '');
  }

  Future<void> _refreshStudentDetailsIfNeeded() async {
    final name = _studentName?.trim();
    final phone = _studentPhone?.trim();
    final missing =
        name == null || name.isEmpty || phone == null || phone.isEmpty;
    if (!missing) return;
    await _refreshStudentDetails();
  }

  Future<void> _refreshStudentDetails({bool showError = false}) async {
    if (_refreshingDetails) return;
    if (!context.read<AppController>().isOnline) return;

    setState(() => _refreshingDetails = true);
    try {
      final snapshot = await context.read<RideService>().fetchRideStatus(
        rideId: widget.offer.id,
      );
      if (!mounted) return;

      final nextName = snapshot.studentName?.trim();
      final nextPhone = snapshot.studentPhone?.trim();
      final nextFare = snapshot.fareNaira;
      final nextDriverToPickup = snapshot.driverToPickupMeters;
      final nextRouteBaseFare = snapshot.routeBaseFareNaira;
      final nextDriverPickupSurcharge = snapshot.driverPickupSurchargeNaira;
      final nextFareMessage = snapshot.fareMessage;

      setState(() {
        if (nextName != null && nextName.isNotEmpty) {
          _studentName = nextName;
        }
        if (nextPhone != null && nextPhone.isNotEmpty) {
          _studentPhone = nextPhone;
        }
        if (nextFare != null) {
          _fareNaira = nextFare;
        }
        if (nextDriverToPickup != null) {
          _driverToPickupMeters = nextDriverToPickup;
        }
        if (nextRouteBaseFare != null) {
          _routeBaseFareNaira = nextRouteBaseFare;
        }
        if (nextDriverPickupSurcharge != null) {
          _driverPickupSurchargeNaira = nextDriverPickupSurcharge;
        }
        if (nextFareMessage != null) {
          _fareMessage = nextFareMessage;
        }
      });
      await _persistRideSession();
    } catch (e) {
      if (!mounted) return;
      if (showError) {
        final online = context.read<AppController>().isOnline;
        final msg = online
            ? UserFacingMessages.forNetworkException(e)
            : UserFacingMessages.noInternet;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(msg)));
      }
    } finally {
      if (mounted) setState(() => _refreshingDetails = false);
    }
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
  const _SyncStatusRow({required this.online, required this.onRefresh});

  final bool online;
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
        IconButton(
          tooltip: 'Refresh',
          onPressed: onRefresh,
          icon: Icon(
            Icons.refresh,
            color: Colors.white.withValues(
              alpha: onRefresh == null ? 0.5 : 0.9,
            ),
            size: 18,
          ),
        ),
      ],
    );
  }
}

class _PassengerCard extends StatelessWidget {
  const _PassengerCard({
    required this.passengerName,
    required this.passengerPhone,
    required this.calling,
    required this.onCall,
  });

  final String passengerName;
  final String passengerPhone;
  final bool calling;
  final VoidCallback? onCall;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);
    final initials = _initials(passengerName);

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
            Center(
              child: Container(
                width: 74,
                height: 74,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: Colors.black.withValues(alpha: 0.06),
                  border: Border.all(
                    color: Colors.black.withValues(alpha: 0.08),
                  ),
                ),
                child: Center(
                  child: Text(
                    initials,
                    style: base.textTheme.headlineMedium?.copyWith(
                      fontWeight: FontWeight.w400,
                      color: Colors.black.withValues(alpha: 0.65),
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 12),
            Text(
              passengerName,
              textAlign: TextAlign.center,
              style: base.textTheme.headlineSmall?.copyWith(
                fontWeight: FontWeight.w600,
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 4),
            Wrap(
              alignment: WrapAlignment.center,
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 8,
              runSpacing: 4,
              children: [
                Text(
                  passengerPhone,
                  textAlign: TextAlign.center,
                  style: base.textTheme.titleMedium?.copyWith(
                    color: Colors.black.withValues(alpha: 0.6),
                    fontWeight: FontWeight.w600,
                  ),
                ),
                Icon(
                  Icons.call,
                  size: 18,
                  color: Colors.black.withValues(alpha: 0.55),
                ),
              ],
            ),
            const SizedBox(height: 14),
            SizedBox(
              height: 52,
              child: FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: UnirideTheme.splashGold,
                  foregroundColor: Colors.black,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(18),
                  ),
                  textStyle: const TextStyle(
                    fontWeight: FontWeight.w900,
                    letterSpacing: 0.8,
                  ),
                ),
                onPressed: onCall,
                icon: calling
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.black,
                        ),
                      )
                    : const Icon(Icons.call),
                label: const Text('CALL STUDENT'),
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
    if (parts.isEmpty || parts.first == '—') return '';
    if (parts.length == 1) {
      return parts.first.characters.take(2).toString().toUpperCase();
    }
    final first = parts.first.characters.first.toString();
    final last = parts.last.characters.first.toString();
    return (first + last).toUpperCase();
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
    String? breakdown;

    final fareText = fareNaira == null
        ? 'Please call driver for pricing'
        : formatNaira(fareNaira!);

    if (DateTime.now().microsecondsSinceEpoch < 0) {
      breakdown = null;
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
            if (fareMessage != null && fareMessage!.isNotEmpty) ...[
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
