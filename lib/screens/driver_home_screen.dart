import 'dart:async';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../map/offline_map_view.dart';
import '../models/ride_offer.dart';
import '../services/android_driver_tracking_snapshot_service.dart';
import '../services/driver_request_service.dart';
import '../services/driver_location_service.dart';
import '../services/pickup_service.dart';
import '../state/app_controller.dart';
import '../ui/user_facing_messages.dart';
import '../widgets/driver_tracking_panel.dart';
import 'driver_requests_list.dart';

Future<void> showDriverRequestsBottomSheet(BuildContext context) async {
  await showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    backgroundColor: Theme.of(context).colorScheme.surface,
    builder: (context) {
      final height = MediaQuery.of(context).size.height;
      return SafeArea(
        child: SizedBox(
          height: (height * 0.85).clamp(420, height),
          child: const DriverRequestsList(),
        ),
      );
    },
  );
}

class DriverHomeScreen extends StatefulWidget {
  const DriverHomeScreen({super.key});

  @override
  State<DriverHomeScreen> createState() => _DriverHomeScreenState();
}

class _DriverHomeScreenState extends State<DriverHomeScreen> {
  late final AppController _controller;

  bool _loadingOffers = true;
  String? _offersError;
  List<RideOffer> _offers = const [];
  Timer? _offersTimer;

  @override
  void initState() {
    super.initState();
    _controller = context.read<AppController>()
      ..addListener(_onControllerChanged);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted) return;
      _applyAvailability(_controller.driverAvailable);
      await _refreshOffers();
    });
  }

  @override
  void dispose() {
    _controller.removeListener(_onControllerChanged);
    _offersTimer?.cancel();
    _offersTimer = null;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final networkOnline = controller.isOnline;
    final available = controller.driverAvailable;
    final locationService = context.watch<DriverLocationService>();
    final nativeTrackingSnapshotService = context
        .watch<AndroidDriverTrackingSnapshotService>();
    final pickupService = context.watch<PickupService>();

    final requestCount = _offers.length;
    final nearbyText = _nearbySummary(_offers);
    final location = locationService.location;
    final trackingSummary = locationService.driverSummary;
    final nativeTrackingPreview = nativeTrackingSnapshotService.previewText;
    final nativeDiagnosticsPreview =
        nativeTrackingSnapshotService.diagnosticsPreviewText;
    final userPoint = location == null
        ? null
        : LatLng(location.lat, location.lng);

    return Padding(
      padding: const EdgeInsets.all(12),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(26),
        child: Stack(
          children: [
            Positioned.fill(
              child: Container(
                color: Colors.white.withValues(alpha: 0.06),
                child: OfflineMapView(
                  hubLocations: pickupService.hubLocations,
                  customLocations: pickupService.customLocations,
                  enableInternalUserTracking: false,
                  externalUserPoint: userPoint,
                  externalUserAccuracyMeters:
                      locationService.userAccuracyMeters,
                  externalLocationError: locationService.mapErrorMessage,
                  selectedLocation: null,
                  onSelectPickup: null,
                  draftPickupPoint: null,
                  onLongPressMap: null,
                ),
              ),
            ),
            Positioned(
              top: 14,
              left: 0,
              right: 0,
              child: Center(
                child: _OnlinePill(
                  available: available,
                  onToggle: (next) =>
                      unawaited(_handleAvailabilityToggle(next)),
                ),
              ),
            ),
            if (available && (_loadingOffers || requestCount > 0))
              Positioned(
                top: 86,
                right: 14,
                child: _RequestsBadge(
                  loading: _loadingOffers,
                  count: requestCount,
                ),
              ),
            Positioned(
              left: 14,
              right: 14,
              bottom: 14,
              child: _BottomCard(
                trackingSummary: trackingSummary,
                nativeTrackingPreview: nativeTrackingPreview,
                nativeDiagnosticsPreview: nativeDiagnosticsPreview,
                nearbyText: nearbyText,
                errorText: _composeError(
                  offersError: _offersError,
                  networkOnline: networkOnline,
                  available: available,
                ),
                onViewRequests: () => _openRequestsSheet(context),
                canViewRequests: (location != null) && available,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _openRequestsSheet(BuildContext context) async {
    await showDriverRequestsBottomSheet(context);
  }

  Future<void> _refreshOffers() async {
    final available = context.read<AppController>().driverAvailable;
    if (!available) {
      if (!mounted) return;
      setState(() {
        _loadingOffers = false;
        _offersError = null;
        _offers = const [];
      });
      return;
    }

    if (!context.read<AppController>().isOnline) {
      if (!mounted) return;
      setState(() {
        _loadingOffers = false;
        _offersError = UserFacingMessages.noInternet;
        _offers = const [];
      });
      return;
    }

    final requestService = context.read<DriverRequestService>();
    if (!requestService.isConfigured) {
      if (!mounted) return;
      setState(() {
        _loadingOffers = false;
        _offersError = 'Requests are not configured on this build.';
        _offers = const [];
      });
      return;
    }

    final locationService = context.read<DriverLocationService>();
    final location = locationService.location;
    if (location == null) {
      if (!mounted) return;
      setState(() {
        _loadingOffers = false;
        _offersError = locationService.driverSummary.detail;
        _offers = const [];
      });
      return;
    }

    setState(() {
      _loadingOffers = true;
      _offersError = null;
    });

    try {
      final offers = await requestService.fetchAvailableRides(
        lat: location.lat,
        lng: location.lng,
      );
      if (!mounted) return;
      if (!context.read<AppController>().driverAvailable) return;
      setState(() {
        _offers = offers;
        _loadingOffers = false;
        _offersError = null;
      });
    } catch (e) {
      if (!mounted) return;
      if (!context.read<AppController>().driverAvailable) return;
      setState(() {
        _offers = const [];
        _loadingOffers = false;
        _offersError = UserFacingMessages.forNetworkException(e);
      });
    }
  }

  String _nearbySummary(List<RideOffer> offers) {
    if (offers.isEmpty) return 'Nearby: none';

    final seen = <String>{};
    final names = <String>[];
    for (final o in offers) {
      final name = o.pickupName.trim();
      if (name.isEmpty) continue;
      if (!seen.add(name)) continue;
      names.add(name);
      if (names.length >= 3) break;
    }

    return names.isEmpty ? 'Nearby: none' : 'Nearby: ${names.join(', ')}';
  }

  void _onControllerChanged() {
    _applyAvailability(_controller.driverAvailable);
  }

  void _applyAvailability(bool available) {
    if (!available) {
      _offersTimer?.cancel();
      _offersTimer = null;
      if (!mounted) return;
      setState(() {
        _loadingOffers = false;
        _offersError = null;
        _offers = const [];
      });
      return;
    }

    _offersTimer ??= Timer.periodic(
      const Duration(seconds: 8),
      (_) => _refreshOffers(),
    );
    unawaited(_refreshOffers());
  }

  Future<void> _handleAvailabilityToggle(bool next) async {
    if (next) {
      final locationService = context.read<DriverLocationService>();
      final approved =
          locationService.permissionState ==
              DriverLocationPermissionState.always
          ? true
          : await _confirmBackgroundLocationRationale();
      if (!approved) return;
    }
    await _controller.setDriverAvailable(next);
  }

  Future<bool> _confirmBackgroundLocationRationale() async {
    return await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('Keep driver mode live in background?'),
            content: const Text(
              'When you go ONLINE, Uniride keeps sharing your location while the app is minimized or the screen is locked. Android will show an ongoing notification while driver tracking is active.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('Continue'),
              ),
            ],
          ),
        ) ??
        false;
  }

  String? _composeError({
    required String? offersError,
    required bool networkOnline,
    required bool available,
  }) {
    final primary = offersError;
    if (primary != null && primary.trim().isNotEmpty) return primary;
    if (available && !networkOnline) return UserFacingMessages.noInternet;
    return null;
  }
}

class _OnlinePill extends StatelessWidget {
  const _OnlinePill({required this.available, required this.onToggle});

  final bool available;
  final ValueChanged<bool> onToggle;

  @override
  Widget build(BuildContext context) {
    final bg = available
        ? const Color(0xFF41B349)
        : Colors.white.withValues(alpha: 0.22);
    final fg = available ? Colors.white : Colors.white.withValues(alpha: 0.9);

    return Semantics(
      button: true,
      toggled: available,
      label: available ? 'Driver is online' : 'Driver is offline',
      hint: available ? 'Double tap to go offline' : 'Double tap to go online',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: () => onToggle(!available),
          borderRadius: BorderRadius.circular(999),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            padding: const EdgeInsets.fromLTRB(18, 10, 12, 10),
            decoration: BoxDecoration(
              color: bg,
              borderRadius: BorderRadius.circular(999),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.18),
                  blurRadius: 16,
                  offset: const Offset(0, 8),
                ),
              ],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  available ? 'ONLINE' : 'OFFLINE',
                  style: TextStyle(
                    color: fg,
                    fontWeight: FontWeight.w900,
                    letterSpacing: 0.6,
                  ),
                ),
                const SizedBox(width: 12),
                _ToggleKnob(isOn: available),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _ToggleKnob extends StatelessWidget {
  const _ToggleKnob({required this.isOn});

  final bool isOn;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 34,
      height: 34,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(999),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: 10,
            offset: const Offset(0, 6),
          ),
        ],
      ),
      child: Icon(
        isOn ? Icons.check : Icons.remove,
        size: 18,
        color: isOn
            ? const Color(0xFF41B349)
            : Colors.black.withValues(alpha: 0.45),
      ),
    );
  }
}

class _RequestsBadge extends StatelessWidget {
  const _RequestsBadge({required this.loading, required this.count});

  final bool loading;
  final int count;

  @override
  Widget build(BuildContext context) {
    final label = loading ? 'Loading…' : '$count Requests';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: const Color(0xFFFF6A1A),
        borderRadius: BorderRadius.circular(14),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.18),
            blurRadius: 16,
            offset: const Offset(0, 10),
          ),
        ],
      ),
      child: Text(
        label,
        style: const TextStyle(
          color: Colors.white,
          fontWeight: FontWeight.w900,
        ),
      ),
    );
  }
}

class _BottomCard extends StatelessWidget {
  const _BottomCard({
    required this.trackingSummary,
    required this.nativeTrackingPreview,
    required this.nativeDiagnosticsPreview,
    required this.nearbyText,
    required this.errorText,
    required this.onViewRequests,
    required this.canViewRequests,
  });

  final DriverTrackingSummary trackingSummary;
  final String? nativeTrackingPreview;
  final String? nativeDiagnosticsPreview;
  final String nearbyText;
  final String? errorText;
  final VoidCallback onViewRequests;
  final bool canViewRequests;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return Card(
      elevation: 12,
      shadowColor: Colors.black.withValues(alpha: 0.22),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Driver Mode',
              style: base.textTheme.labelLarge?.copyWith(
                fontWeight: FontWeight.w900,
                color: Colors.black.withValues(alpha: 0.58),
                letterSpacing: 0.5,
              ),
            ),
            const SizedBox(height: 8),
            DriverTrackingPanel(summary: trackingSummary, compact: true),
            if (nativeTrackingPreview != null) ...[
              const SizedBox(height: 10),
              Text(
                nativeTrackingPreview!,
                style: base.textTheme.bodySmall?.copyWith(
                  color: Colors.black.withValues(alpha: 0.62),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            if (nativeDiagnosticsPreview != null) ...[
              const SizedBox(height: 10),
              Text(
                nativeDiagnosticsPreview!,
                style: base.textTheme.bodySmall?.copyWith(
                  color: Colors.black.withValues(alpha: 0.66),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            const SizedBox(height: 10),
            Text(
              nearbyText,
              style: base.textTheme.bodySmall?.copyWith(
                color: Colors.black.withValues(alpha: 0.6),
              ),
            ),
            if (errorText != null) ...[
              const SizedBox(height: 10),
              Text(
                errorText!,
                style: base.textTheme.bodySmall?.copyWith(
                  color: base.colorScheme.error,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
            const SizedBox(height: 14),
            SizedBox(
              height: 52,
              child: FilledButton(
                style: FilledButton.styleFrom(
                  backgroundColor: UnirideTheme.splashGold,
                  foregroundColor: Colors.black,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(16),
                  ),
                  textStyle: const TextStyle(
                    fontWeight: FontWeight.w900,
                    letterSpacing: 0.6,
                  ),
                ),
                onPressed: canViewRequests ? onViewRequests : null,
                child: const Text('VIEW REQUESTS'),
              ),
            ),
            const SizedBox(height: 10),
            Text(
              'Uniride',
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
}
