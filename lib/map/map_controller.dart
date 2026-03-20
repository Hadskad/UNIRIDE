import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_map_mbtiles/flutter_map_mbtiles.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

class OfflineMapTileConfig {
  const OfflineMapTileConfig({
    required this.tileProvider,
    required this.minZoom,
    required this.maxZoom,
    required this.minNativeZoom,
    required this.maxNativeZoom,
  });

  final MbTilesTileProvider tileProvider;
  final double minZoom;
  final double maxZoom;
  final int minNativeZoom;
  final int maxNativeZoom;
}

class OfflineMapController {
  OfflineMapController({
    required this.assetMbtilesPath,
    this.deviceFileName = 'unimaid-2.mbtiles',
  });

  final String assetMbtilesPath;
  final String deviceFileName;

  MbTilesTileProvider? _tileProvider;
  OfflineMapTileConfig? _tileConfig;

  Future<MbTilesTileProvider> initTileProvider() async {
    final cached = _tileProvider;
    if (cached != null) return cached;

    final mbtilesPath = await _ensureMbtilesOnDevice();
    final provider = MbTilesTileProvider.fromPath(
      path: mbtilesPath,
      // FlutterMap may request a few tiles beyond the exported bounds (especially near edges).
      // Returning a transparent tile avoids hard exceptions while still rendering the available area.
      silenceTileNotFound: true,
    );
    _tileProvider = provider;
    return provider;
  }

  Future<OfflineMapTileConfig> initTileConfig({
    required double requestedMinZoom,
    required double requestedMaxZoom,
  }) async {
    final cached = _tileConfig;
    if (cached != null) return cached;

    final provider = await initTileProvider();

    double? availableMin;
    double? availableMax;
    try {
      final metadata = provider.mbtiles.getMetadata();
      availableMin = metadata.minZoom;
      availableMax = metadata.maxZoom;
    } catch (_) {
      // If metadata cannot be read, fall back to the requested zoom bounds.
      availableMin = null;
      availableMax = null;
    }

    final resolvedMin =
        availableMin == null ? requestedMinZoom : _maxDouble(requestedMinZoom, availableMin);
    final resolvedMax =
        availableMax == null ? requestedMaxZoom : _minDouble(requestedMaxZoom, availableMax);

    final safeMin = resolvedMin.isFinite ? resolvedMin : requestedMinZoom;
    final safeMax = resolvedMax.isFinite ? resolvedMax : requestedMaxZoom;
    final normalizedMax = safeMax < safeMin ? safeMin : safeMax;

    final minNative = (availableMin ?? safeMin).floor();
    final maxNative = (availableMax ?? normalizedMax).floor();
    final safeMinNative = minNative < 0 ? 0 : minNative;
    final safeMaxNative = maxNative < safeMinNative ? safeMinNative : maxNative;

    final config = OfflineMapTileConfig(
      tileProvider: provider,
      minZoom: safeMin,
      maxZoom: normalizedMax,
      minNativeZoom: safeMinNative,
      maxNativeZoom: safeMaxNative,
    );
    _tileConfig = config;
    return config;
  }

  Future<String> _ensureMbtilesOnDevice() async {
    final dir = await getApplicationDocumentsDirectory();
    final path = p.join(dir.path, deviceFileName);
    final file = File(path);
    if (await file.exists()) {
      final len = await file.length();
      if (len > 0) return path;
    }

    final data = await rootBundle.load(assetMbtilesPath);
    await file.create(recursive: true);
    await file.writeAsBytes(
      data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
      flush: true,
    );
    return path;
  }

  void dispose() {
    _tileProvider?.dispose();
    _tileProvider = null;
    _tileConfig = null;
  }
}

double _minDouble(double a, double b) => a < b ? a : b;
double _maxDouble(double a, double b) => a > b ? a : b;
