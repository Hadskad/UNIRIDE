import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import '../models/map_location.dart';
import '../ui/manual_retry_throttle.dart';
import '../ui/user_facing_messages.dart';
import 'campus_locations.dart';
import 'map_controller.dart';
import '../widgets/pickup_bottom_sheet.dart';
import '../widgets/pickup_marker.dart';
import '../widgets/state_panel.dart';

class OfflineMapView extends StatefulWidget {
  const OfflineMapView({
    super.key,
    this.assetMbtilesPath = 'assets/mbtiles/unimaid-2.mbtiles',
    this.hubLocations = const [],
    this.customLocations = const [],
    this.minZoom = 14,
    this.maxZoom = 18,
    this.initialLatitude = CampusLocations.defaultLatitude,
    this.initialLongitude = CampusLocations.defaultLongitude,
    this.initialZoom = CampusLocations.defaultZoom,
    this.selectedLocation,
    this.onSelectPickup,
    this.draftPickupPoint,
    this.onLongPressMap,
    this.enableInternalUserTracking = true,
    this.externalUserPoint,
    this.externalUserAccuracyMeters,
    this.externalLocationError,
    this.externalDriverPoint,
    this.externalDriverLabel = 'Driver',
    this.enablePickupSelection = true,
  });

  final String assetMbtilesPath;
  final List<MapLocation> hubLocations;
  final List<MapLocation> customLocations;
  final double minZoom;
  final double maxZoom;
  final double initialLatitude;
  final double initialLongitude;
  final double initialZoom;

  final MapLocation? selectedLocation;
  final ValueChanged<MapLocation>? onSelectPickup;
  final LatLng? draftPickupPoint;
  final ValueChanged<LatLng>? onLongPressMap;
  final bool enableInternalUserTracking;
  final LatLng? externalUserPoint;
  final double? externalUserAccuracyMeters;
  final String? externalLocationError;
  final LatLng? externalDriverPoint;
  final String externalDriverLabel;
  final bool enablePickupSelection;

  @override
  State<OfflineMapView> createState() => _OfflineMapViewState();
}

class _OfflineMapViewState extends State<OfflineMapView> {
  OfflineMapController? _controller;
  Future<OfflineMapTileConfig>? _tileConfigFuture;
  final MapController _mapController = MapController();
  int? _autoCenteredHubsHash;

  StreamSubscription<Position>? _positionSub;
  LatLng? _userPoint;
  double? _userAccuracyMeters;
  bool _centeredOnUserOnce = false;
  bool _permissionPrompted = false;
  String? _locationError;
  late final String _locateHeroTag =
      'offlineMapLocateMe_${identityHashCode(this)}';
  late final ManualRetryController _mapLoadRetry = ManualRetryController();
  late final ManualRetryController _locationRetry = ManualRetryController();

  @override
  void initState() {
    super.initState();
    _mapLoadRetry.addListener(_handleRetryStateChanged);
    _locationRetry.addListener(_handleRetryStateChanged);
    _resetController();
    if (widget.enableInternalUserTracking) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        unawaited(_initUserLocationTracking());
      });
    }
  }

  @override
  void didUpdateWidget(covariant OfflineMapView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.assetMbtilesPath != widget.assetMbtilesPath ||
        oldWidget.minZoom != widget.minZoom ||
        oldWidget.maxZoom != widget.maxZoom) {
      _mapLoadRetry.reset();
      _resetController();
    }
    if (oldWidget.enableInternalUserTracking &&
        !widget.enableInternalUserTracking) {
      unawaited(_positionSub?.cancel());
      _positionSub = null;
      _locationError = null;
    }
    if (!oldWidget.enableInternalUserTracking &&
        widget.enableInternalUserTracking) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        unawaited(_initUserLocationTracking());
      });
    }
  }

  void _handleRetryStateChanged() {
    if (mounted) setState(() {});
  }

  void _resetController() {
    _tileConfigFuture = _createTileConfigFuture();
  }

  Future<OfflineMapTileConfig> _createTileConfigFuture() {
    _controller?.dispose();
    final controller = OfflineMapController(
      assetMbtilesPath: widget.assetMbtilesPath,
    );
    _controller = controller;
    return controller.initTileConfig(
      requestedMinZoom: widget.minZoom,
      requestedMaxZoom: widget.maxZoom,
    );
  }

  Future<void> _retryTileConfig() async {
    await _mapLoadRetry.run(() async {
      final retryFuture = _createTileConfigFuture();
      setState(() => _tileConfigFuture = retryFuture);
      try {
        await retryFuture;
        return true;
      } catch (_) {
        return false;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<OfflineMapTileConfig>(
      future: _tileConfigFuture!,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return StatePanel(
            icon: Icons.map_outlined,
            title: 'Offline map unavailable',
            message:
                '${UserFacingMessages.mapMissing}\n\nMissing: ${widget.assetMbtilesPath}',
            action: TextButton.icon(
              onPressed: _mapLoadRetry.canRun
                  ? () => unawaited(_retryTileConfig())
                  : null,
              icon: const Icon(Icons.refresh),
              label: Text(_mapLoadRetry.buttonLabel('Retry')),
            ),
          );
        }

        final config = snapshot.data!;
        final tileProvider = config.tileProvider;

        final initialZoom = widget.initialZoom.clamp(
          config.minZoom,
          config.maxZoom,
        );
        final desiredCenter = _desiredInitialCenter(widget.hubLocations);
        final hubsHash = _hashHubs(widget.hubLocations);

        if (widget.hubLocations.isNotEmpty &&
            _autoCenteredHubsHash != hubsHash) {
          _autoCenteredHubsHash = hubsHash;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted) return;
            _mapController.move(desiredCenter, initialZoom, id: 'auto-center');
          });
        }
        final hubMarkers = widget.hubLocations.map((l) {
          final isSelected = widget.selectedLocation?.id == l.id;
          return Marker(
            point: l.point,
            width: 160,
            height: 70,
            alignment: Alignment.bottomCenter,
            child: PickupMarker(
              kind: PickupMarkerKind.hub,
              label: l.name,
              isSelected: isSelected,
              onTap: widget.enablePickupSelection
                  ? () => _onMarkerTap(context, l)
                  : null,
            ),
          );
        }).toList();

        final customMarkers = widget.customLocations.map((l) {
          final isSelected = widget.selectedLocation?.id == l.id;
          return Marker(
            point: l.point,
            width: 160,
            height: 70,
            alignment: Alignment.bottomCenter,
            child: PickupMarker(
              kind: PickupMarkerKind.custom,
              label: l.name,
              isSelected: isSelected,
              onTap: widget.enablePickupSelection
                  ? () => _onMarkerTap(context, l)
                  : null,
            ),
          );
        }).toList();

        final draftPoint = widget.draftPickupPoint;
        final draftMarkers = draftPoint == null
            ? const <Marker>[]
            : [
                Marker(
                  point: draftPoint,
                  width: 160,
                  height: 70,
                  alignment: Alignment.bottomCenter,
                  child: const PickupMarker(
                    kind: PickupMarkerKind.draft,
                    label: 'New pickup point',
                    onTap: null,
                  ),
                ),
              ];
        final driverPoint = widget.externalDriverPoint;
        final driverMarkers = driverPoint == null
            ? const <Marker>[]
            : [
                Marker(
                  point: driverPoint,
                  width: 88,
                  height: 76,
                  alignment: Alignment.bottomCenter,
                  child: _DriverLocationMarker(
                    label: widget.externalDriverLabel,
                  ),
                ),
              ];

        final userPoint = widget.enableInternalUserTracking
            ? _userPoint
            : widget.externalUserPoint;
        final userAccuracy = widget.enableInternalUserTracking
            ? _userAccuracyMeters
            : widget.externalUserAccuracyMeters;
        final locationError = widget.enableInternalUserTracking
            ? _locationError
            : widget.externalLocationError;

        return Stack(
          children: [
            FlutterMap(
              mapController: _mapController,
              options: MapOptions(
                initialCenter: desiredCenter,
                initialZoom: initialZoom,
                minZoom: config.minZoom,
                maxZoom: config.maxZoom,
                onLongPress: (tapPosition, point) =>
                    widget.onLongPressMap?.call(point),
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
                MarkerLayer(markers: hubMarkers),
                MarkerLayer(markers: customMarkers),
                if (draftMarkers.isNotEmpty) MarkerLayer(markers: draftMarkers),
                if (driverMarkers.isNotEmpty)
                  MarkerLayer(markers: driverMarkers),
                if (userPoint != null)
                  CircleLayer(
                    circles: [
                      if (userAccuracy != null && userAccuracy.isFinite)
                        CircleMarker(
                          point: userPoint,
                          radius: _clampAccuracyMeters(userAccuracy),
                          useRadiusInMeter: true,
                          color: const Color(
                            0xFF1E88E5,
                          ).withValues(alpha: 0.12),
                          borderStrokeWidth: 1,
                          borderColor: const Color(
                            0xFF1E88E5,
                          ).withValues(alpha: 0.30),
                        ),
                      CircleMarker(
                        point: userPoint,
                        radius: 6,
                        color: const Color(0xFF1E88E5),
                        borderStrokeWidth: 2,
                        borderColor: Colors.white,
                      ),
                    ],
                  ),
              ],
            ),
            Positioned(
              right: 12,
              bottom: 12,
              child: FloatingActionButton.small(
                heroTag: _locateHeroTag,
                onPressed: () => unawaited(_onLocateMePressed()),
                child: const Icon(Icons.location_on),
              ),
            ),
            if (locationError != null)
              Positioned(
                left: 12,
                right: 12,
                top: 12,
                child: _LocationMessageBanner(
                  message: locationError,
                  retryLabel: _locationRetry.buttonLabel('Enable'),
                  showRetry: widget.enableInternalUserTracking,
                  onRetry: widget.enableInternalUserTracking
                      ? _locationRetry.canRun
                            ? () => unawaited(_retryUserLocationTracking())
                            : null
                      : null,
                ),
              ),
          ],
        );
      },
    );
  }

  Future<void> _onMarkerTap(BuildContext context, MapLocation location) async {
    if (!widget.enablePickupSelection) return;
    widget.onSelectPickup?.call(location);
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (context) => PickupBottomSheet(
        name: location.name,
        latitude: location.latitude,
        longitude: location.longitude,
        onConfirm: () {
          widget.onSelectPickup?.call(location);
          Navigator.of(context).pop();
        },
      ),
    );
  }

  @override
  void dispose() {
    unawaited(_positionSub?.cancel());
    _positionSub = null;
    _controller?.dispose();
    _mapLoadRetry.dispose();
    _locationRetry.dispose();
    _mapController.dispose();
    super.dispose();
  }

  Future<void> _onLocateMePressed() async {
    if (!widget.enableInternalUserTracking) {
      final externalPoint = widget.externalUserPoint;
      if (externalPoint != null) {
        _centerMapOnUser(externalPoint);
      }
      return;
    }

    final allowed = await _ensureLocationPermission(forcePrompt: true);
    if (!allowed) return;

    final point = _userPoint;
    if (point != null) {
      _centerMapOnUser(point);
      return;
    }

    await _refreshSingleFix();
    final next = _userPoint;
    if (next != null) _centerMapOnUser(next);
  }

  void _centerMapOnUser(LatLng point) {
    try {
      _mapController.move(point, _mapController.camera.zoom, id: 'locate-me');
    } catch (_) {
      // Map not attached yet.
    }
  }

  void _maybeCenterOnFirstFix(LatLng point) {
    if (_centeredOnUserOnce) return;
    _centeredOnUserOnce = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _centerMapOnUser(point);
    });
  }

  Future<void> _retryUserLocationTracking() async {
    await _locationRetry.run(
      () => _initUserLocationTracking(forcePrompt: true),
    );
  }

  Future<bool> _initUserLocationTracking({bool forcePrompt = false}) async {
    final allowed = await _ensureLocationPermission(forcePrompt: forcePrompt);
    if (!allowed) return false;

    final hasFix = await _refreshSingleFix();
    if (!hasFix) return false;
    await _startPositionStream();
    return true;
  }

  Future<bool> _refreshSingleFix() async {
    try {
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 20),
        ),
      );
      if (!mounted) return false;
      final point = LatLng(position.latitude, position.longitude);
      setState(() {
        _userPoint = point;
        _userAccuracyMeters = position.accuracy;
        _locationError = null;
      });
      _maybeCenterOnFirstFix(point);
      return true;
    } catch (_) {
      if (!mounted) return false;
      setState(() {
        _locationError =
            'Could not get your location. Please enable location and try again.';
      });
      return false;
    }
  }

  Future<void> _startPositionStream() async {
    await _positionSub?.cancel();
    _positionSub = null;

    final settings = _streamLocationSettings();
    _positionSub = Geolocator.getPositionStream(locationSettings: settings).listen(
      (position) {
        if (!mounted) return;
        final point = LatLng(position.latitude, position.longitude);
        setState(() {
          _userPoint = point;
          _userAccuracyMeters = position.accuracy;
          _locationError = null;
        });
        _maybeCenterOnFirstFix(point);
      },
      onError: (_) {
        if (!mounted) return;
        setState(() {
          _locationError =
              'Could not get your location. Please enable location and try again.';
        });
      },
    );
  }

  LocationSettings _streamLocationSettings() {
    // Target update rule:
    // - ~2 meters distance OR ~2 seconds interval (Android supports intervalDuration).
    return switch (defaultTargetPlatform) {
      TargetPlatform.android => AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 2,
        intervalDuration: const Duration(seconds: 2),
      ),
      TargetPlatform.iOS => AppleSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 2,
      ),
      _ => const LocationSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 2,
      ),
    };
  }

  Future<bool> _ensureLocationPermission({required bool forcePrompt}) async {
    final serviceEnabled = await Geolocator.isLocationServiceEnabled();
    if (!serviceEnabled) {
      if (mounted) {
        setState(() {
          _locationError = 'Location services are disabled.';
        });
      }
      return false;
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      if (!_permissionPrompted || forcePrompt) {
        _permissionPrompted = true;
        permission = await Geolocator.requestPermission();
      }
    }

    if (permission == LocationPermission.denied ||
        permission == LocationPermission.deniedForever) {
      if (mounted) {
        setState(() {
          _locationError =
              'Location permission required to show your position on the map.';
          _userPoint = null;
          _userAccuracyMeters = null;
        });
      }
      return false;
    }

    if (mounted && _locationError != null) {
      setState(() => _locationError = null);
    }
    return true;
  }

  static double _clampAccuracyMeters(double value) {
    if (!value.isFinite) return 0;
    if (value < 5) return 5;
    if (value > 60) return 60;
    return value;
  }

  LatLng _desiredInitialCenter(List<MapLocation> hubs) {
    if (hubs.isEmpty) {
      return LatLng(widget.initialLatitude, widget.initialLongitude);
    }

    var minLat = hubs.first.latitude;
    var maxLat = hubs.first.latitude;
    var minLng = hubs.first.longitude;
    var maxLng = hubs.first.longitude;

    for (final h in hubs.skip(1)) {
      if (h.latitude < minLat) minLat = h.latitude;
      if (h.latitude > maxLat) maxLat = h.latitude;
      if (h.longitude < minLng) minLng = h.longitude;
      if (h.longitude > maxLng) maxLng = h.longitude;
    }

    return LatLng((minLat + maxLat) / 2, (minLng + maxLng) / 2);
  }

  int _hashHubs(List<MapLocation> hubs) {
    var hash = 0;
    for (final h in hubs) {
      hash = hash ^ h.id.hashCode ^ h.name.hashCode;
    }
    return hash;
  }
}

class _LocationMessageBanner extends StatelessWidget {
  const _LocationMessageBanner({
    required this.message,
    required this.retryLabel,
    required this.showRetry,
    this.onRetry,
  });

  final String message;
  final String retryLabel;
  final bool showRetry;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Material(
      elevation: 8,
      borderRadius: BorderRadius.circular(14),
      color: Colors.white.withValues(alpha: 0.95),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        child: Row(
          children: [
            const Icon(Icons.info_outline, color: Color(0xFF0B4F9B)),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                message,
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                  color: Colors.black.withValues(alpha: 0.85),
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            if (showRetry) ...[
              const SizedBox(width: 8),
              TextButton(onPressed: onRetry, child: Text(retryLabel)),
            ],
          ],
        ),
      ),
    );
  }
}

class _DriverLocationMarker extends StatelessWidget {
  const _DriverLocationMarker({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: Colors.black.withValues(alpha: 0.72),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: Colors.white.withValues(alpha: 0.35)),
          ),
          child: Text(
            label,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w900,
            ),
          ),
        ),
        const SizedBox(height: 4),
        const Icon(
          Icons.location_pin,
          color: Color(0xFFFFC83D),
          size: 42,
          shadows: [
            Shadow(
              color: Color(0x66000000),
              blurRadius: 8,
              offset: Offset(0, 3),
            ),
          ],
        ),
      ],
    );
  }
}
