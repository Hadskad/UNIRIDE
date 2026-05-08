import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';

import '../app/uniride_theme.dart';
import '../map/offline_map_view.dart';
import '../models/ride_offer.dart';
import '../services/android_driver_tracking_snapshot_service.dart';
import '../services/driver_location_service.dart';
import '../services/driver_offers_realtime_service.dart';
import '../services/driver_request_service.dart';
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
  DriverOffersRealtimeService? _offersRealtime;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final offersRealtime = context.read<DriverOffersRealtimeService>();
      _offersRealtime = offersRealtime;
      offersRealtime.attachHomeView();
    });
  }

  @override
  void dispose() {
    _offersRealtime?.detachHomeView();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<AppController>();
    final networkOnline = controller.isOnline;
    final available = controller.driverAvailable;
    final locationService = context.watch<DriverLocationService>();
    final requestService = context.watch<DriverRequestService>();
    final driverOffersRealtime = context.watch<DriverOffersRealtimeService>();
    final nativeTrackingSnapshotService = context
        .watch<AndroidDriverTrackingSnapshotService>();
    final pickupService = context.watch<PickupService>();

    final offers = driverOffersRealtime.offers;
    final requestCount = offers.length;
    final nearbyText = _nearbySummary(offers);
    final location = locationService.location;
    final trackingSummary = locationService.driverSummary;
    final nativeTrackingPreview = nativeTrackingSnapshotService.previewText;
    final nativeDiagnosticsPreview =
        nativeTrackingSnapshotService.diagnosticsPreviewText;
    final showRealtimeBanner =
        !kReleaseMode || const String.fromEnvironment('APP_ENV') == 'staging';
    final userPoint = location == null
        ? null
        : LatLng(location.lat, location.lng);
    final maxBottomCardHeight = (MediaQuery.of(context).size.height * 0.72)
        .clamp(360.0, 620.0);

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
            if (available && (driverOffersRealtime.loading || requestCount > 0))
              Positioned(
                top: 86,
                right: 14,
                child: _RequestsBadge(
                  loading: driverOffersRealtime.loading,
                  count: requestCount,
                ),
              ),
            Positioned(
              left: 14,
              right: 14,
              bottom: 14,
              child: _BottomCard(
                trackingSummary: trackingSummary,
                showRealtimeBanner: showRealtimeBanner,
                realtimeState: driverOffersRealtime.subscriptionState.name,
                realtimeMessage: driverOffersRealtime.subscriptionMessage,
                realtimeTopic: driverOffersRealtime.currentTopic,
                maxHeight: maxBottomCardHeight,
                deliverySource: _deliverySource(
                  fallbackPollingEnabled:
                      driverOffersRealtime.fallbackPollingEnabled,
                  pollingDeliveredAt:
                      driverOffersRealtime.lastPollingDeliveryAt,
                  realtimeDeliveredAt:
                      driverOffersRealtime.lastRealtimeDeliveryAt,
                ),
                deliveryMessage: _deliveryMessage(
                  fallbackPollingEnabled:
                      driverOffersRealtime.fallbackPollingEnabled,
                  pollingDeliveredAt:
                      driverOffersRealtime.lastPollingDeliveryAt,
                  pollingMessage:
                      driverOffersRealtime.lastPollingDeliveryMessage,
                  realtimeDeliveredAt:
                      driverOffersRealtime.lastRealtimeDeliveryAt,
                  realtimeMessage:
                      driverOffersRealtime.lastRealtimeDeliveryMessage,
                ),
                lastRealtimeDeliveryMessage:
                    driverOffersRealtime.lastRealtimeDeliveryMessage,
                lastRealtimeFailureMessage:
                    driverOffersRealtime.lastRealtimeFailureMessage,
                lastFallbackActivationReason:
                    driverOffersRealtime.lastFallbackActivationReason,
                fallbackMode: driverOffersRealtime.fallbackMode,
                degradedRecoveryReason:
                    driverOffersRealtime.degradedRecoveryReason,
                nativeTrackingPreview: nativeTrackingPreview,
                nativeDiagnosticsPreview: nativeDiagnosticsPreview,
                nearbyText: nearbyText,
                errorText: _composeError(
                  offersError: driverOffersRealtime.error,
                  networkOnline: networkOnline,
                  available: available,
                  requestsConfigured: requestService.isConfigured,
                  locationMessage: location == null
                      ? trackingSummary.detail
                      : null,
                ),
                onViewRequests: () => _openRequestsSheet(context),
                canViewRequests:
                    requestService.isConfigured &&
                    (location != null) &&
                    available,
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

  String _deliverySource({
    required bool fallbackPollingEnabled,
    required DateTime? pollingDeliveredAt,
    required DateTime? realtimeDeliveredAt,
  }) {
    if (!fallbackPollingEnabled) {
      return realtimeDeliveredAt == null
          ? 'pollingFallbackDisabled'
          : 'realtime';
    }
    if (pollingDeliveredAt == null && realtimeDeliveredAt == null) {
      return 'notStarted';
    }
    if (pollingDeliveredAt == null) {
      return 'realtime';
    }
    if (realtimeDeliveredAt == null) {
      return 'pollingFallback';
    }
    return realtimeDeliveredAt.isAfter(pollingDeliveredAt)
        ? 'realtime'
        : 'pollingFallback';
  }

  String _deliveryMessage({
    required bool fallbackPollingEnabled,
    required DateTime? pollingDeliveredAt,
    required String pollingMessage,
    required DateTime? realtimeDeliveredAt,
    required String realtimeMessage,
  }) {
    final source = _deliverySource(
      fallbackPollingEnabled: fallbackPollingEnabled,
      pollingDeliveredAt: pollingDeliveredAt,
      realtimeDeliveredAt: realtimeDeliveredAt,
    );
    switch (source) {
      case 'realtime':
        return realtimeMessage;
      case 'pollingFallback':
        return pollingMessage;
      case 'pollingFallbackDisabled':
        return 'polling_fallback_disabled';
      case 'notStarted':
        return 'no_delivery_observed';
      default:
        return 'no_delivery_observed';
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

  Future<void> _handleAvailabilityToggle(bool next) async {
    if (next) {
      final locationService = context.read<DriverLocationService>();
      final approved =
          locationService.permissionState ==
              DriverLocationPermissionState.always
          ? true
          : await _confirmBackgroundLocationRationale();
      if (!approved) return;
      if (!mounted) return;
    }
    await context.read<AppController>().setDriverAvailable(next);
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
    required bool requestsConfigured,
    required String? locationMessage,
  }) {
    final primary = offersError;
    if (primary != null && primary.trim().isNotEmpty) return primary;
    if (!requestsConfigured) {
      return 'Requests are not configured on this build.';
    }
    if (available && !networkOnline) return UserFacingMessages.noInternet;
    if (available &&
        locationMessage != null &&
        locationMessage.trim().isNotEmpty) {
      return locationMessage;
    }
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
    required this.showRealtimeBanner,
    required this.realtimeState,
    required this.realtimeMessage,
    required this.realtimeTopic,
    required this.maxHeight,
    required this.deliverySource,
    required this.deliveryMessage,
    required this.lastRealtimeDeliveryMessage,
    required this.lastRealtimeFailureMessage,
    required this.lastFallbackActivationReason,
    required this.fallbackMode,
    required this.degradedRecoveryReason,
    required this.nativeTrackingPreview,
    required this.nativeDiagnosticsPreview,
    required this.nearbyText,
    required this.errorText,
    required this.onViewRequests,
    required this.canViewRequests,
  });

  final DriverTrackingSummary trackingSummary;
  final bool showRealtimeBanner;
  final String realtimeState;
  final String realtimeMessage;
  final String? realtimeTopic;
  final double maxHeight;
  final String deliverySource;
  final String deliveryMessage;
  final String lastRealtimeDeliveryMessage;
  final String lastRealtimeFailureMessage;
  final String lastFallbackActivationReason;
  final String fallbackMode;
  final String degradedRecoveryReason;
  final String? nativeTrackingPreview;
  final String? nativeDiagnosticsPreview;
  final String nearbyText;
  final String? errorText;
  final VoidCallback onViewRequests;
  final bool canViewRequests;

  @override
  Widget build(BuildContext context) {
    final base = Theme.of(context);

    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: maxHeight),
      child: Card(
        elevation: 12,
        shadowColor: Colors.black.withValues(alpha: 0.22),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
          child: SingleChildScrollView(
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
                if (showRealtimeBanner) ...[
                  const SizedBox(height: 10),
                  _DriverRealtimeStatusBanner(
                    state: realtimeState,
                    message: realtimeMessage,
                    topic: realtimeTopic,
                  ),
                  const SizedBox(height: 10),
                  _DriverDeliverySourceBanner(
                    source: deliverySource,
                    message: deliveryMessage,
                    lastRealtimeDeliveryMessage: lastRealtimeDeliveryMessage,
                    lastRealtimeFailureMessage: lastRealtimeFailureMessage,
                    lastFallbackActivationReason: lastFallbackActivationReason,
                    fallbackMode: fallbackMode,
                    degradedRecoveryReason: degradedRecoveryReason,
                  ),
                ],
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
        ),
      ),
    );
  }
}

class _DriverDeliverySourceBanner extends StatelessWidget {
  const _DriverDeliverySourceBanner({
    required this.source,
    required this.message,
    required this.lastRealtimeDeliveryMessage,
    required this.lastRealtimeFailureMessage,
    required this.lastFallbackActivationReason,
    required this.fallbackMode,
    required this.degradedRecoveryReason,
  });

  final String source;
  final String message;
  final String lastRealtimeDeliveryMessage;
  final String lastRealtimeFailureMessage;
  final String lastFallbackActivationReason;
  final String fallbackMode;
  final String degradedRecoveryReason;

  @override
  Widget build(BuildContext context) {
    final colors = _colorsForSource(source);
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: colors.$1,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: colors.$2, width: 1.2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            source,
            style: theme.textTheme.titleMedium?.copyWith(
              color: colors.$3,
              fontWeight: FontWeight.w900,
              letterSpacing: 0.4,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            message,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: colors.$3,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            'lastRealtimeDeliveryMessage=$lastRealtimeDeliveryMessage',
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            'lastRealtimeFailureMessage=$lastRealtimeFailureMessage',
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            'lastFallbackActivationReason=$lastFallbackActivationReason',
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            'fallbackMode=$fallbackMode',
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            'degradedRecoveryReason=$degradedRecoveryReason',
            style: theme.textTheme.bodySmall?.copyWith(
              color: colors.$3.withValues(alpha: 0.9),
              fontWeight: FontWeight.w800,
            ),
          ),
        ],
      ),
    );
  }

  (Color, Color, Color) _colorsForSource(String value) {
    switch (value) {
      case 'realtime':
        return (
          const Color(0xFFE9F8ED),
          const Color(0xFFB2E0BC),
          const Color(0xFF166534),
        );
      case 'pollingFallback':
        return (
          const Color(0xFFFFF5D8),
          const Color(0xFFE9D08A),
          const Color(0xFF7A4E00),
        );
      case 'pollingFallbackDisabled':
        return (
          const Color(0xFFFBE7EA),
          const Color(0xFFE8A9B1),
          const Color(0xFF8A1626),
        );
      case 'notStarted':
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
      default:
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
    }
  }
}

class _DriverRealtimeStatusBanner extends StatelessWidget {
  const _DriverRealtimeStatusBanner({
    required this.state,
    required this.message,
    required this.topic,
  });

  final String state;
  final String message;
  final String? topic;

  @override
  Widget build(BuildContext context) {
    final colors = _colorsForState(state);
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: colors.$1,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: colors.$2, width: 1.2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            state,
            style: theme.textTheme.titleMedium?.copyWith(
              color: colors.$3,
              fontWeight: FontWeight.w900,
              letterSpacing: 0.4,
            ),
          ),
          const SizedBox(height: 6),
          SelectableText(
            message,
            style: theme.textTheme.bodyMedium?.copyWith(
              color: colors.$3,
              fontWeight: FontWeight.w800,
            ),
          ),
          if (topic != null && topic!.trim().isNotEmpty) ...[
            const SizedBox(height: 6),
            SelectableText(
              topic!,
              style: theme.textTheme.bodySmall?.copyWith(
                color: colors.$3.withValues(alpha: 0.88),
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ],
      ),
    );
  }

  (Color, Color, Color) _colorsForState(String value) {
    switch (value) {
      case 'subscribed':
        return (
          const Color(0xFFE9F8ED),
          const Color(0xFFB2E0BC),
          const Color(0xFF166534),
        );
      case 'starting':
        return (
          const Color(0xFFFFF5D8),
          const Color(0xFFE9D08A),
          const Color(0xFF7A4E00),
        );
      case 'failed':
        return (
          const Color(0xFFFFE6E6),
          const Color(0xFFE5A6A6),
          const Color(0xFF8B1E1E),
        );
      case 'couldNotStart':
      case 'disconnected':
      case 'notStarted':
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
      default:
        return (
          const Color(0xFFEAEAF2),
          const Color(0xFFC9CAD9),
          const Color(0xFF35384A),
        );
    }
  }
}
