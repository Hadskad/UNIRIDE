import 'package:flutter/services.dart';

abstract interface class GoogleCodeScannerGateway {
  Future<void> prepareScanner();

  Future<String?> scanQrCode();

  Future<bool> makePlayServicesAvailable();
}

enum GoogleCodeScannerFailureKind {
  playServicesUnavailable,
  playServicesUpdateRequired,
  moduleUnavailable,
  permissionDenied,
  pipelineFailure,
  busy,
  unsupported,
  emptyResult,
  unknown,
}

class GoogleCodeScannerException implements Exception {
  const GoogleCodeScannerException({
    required this.kind,
    required this.code,
    required this.canResolvePlayServices,
  });

  final GoogleCodeScannerFailureKind kind;
  final String code;
  final bool canResolvePlayServices;

  @override
  String toString() => 'GoogleCodeScannerException($code)';
}

class MethodChannelGoogleCodeScannerGateway
    implements GoogleCodeScannerGateway {
  const MethodChannelGoogleCodeScannerGateway({
    MethodChannel channel = const MethodChannel(
      'com.neurax.uniride/google_code_scanner',
    ),
  }) : _channel = channel;

  final MethodChannel _channel;

  @override
  Future<void> prepareScanner() async {
    try {
      final ready = await _channel.invokeMethod<bool>('prepareScanner');
      if (ready == true) return;
      throw const GoogleCodeScannerException(
        kind: GoogleCodeScannerFailureKind.moduleUnavailable,
        code: 'scanner_module_unavailable',
        canResolvePlayServices: false,
      );
    } on PlatformException catch (error) {
      throw _scannerExceptionFrom(error);
    } on MissingPluginException {
      throw const GoogleCodeScannerException(
        kind: GoogleCodeScannerFailureKind.unsupported,
        code: 'scanner_unsupported',
        canResolvePlayServices: false,
      );
    }
  }

  @override
  Future<String?> scanQrCode() async {
    try {
      final value = await _channel.invokeMethod<String>('scanQrCode');
      final normalized = value?.trim();
      if (normalized == null) return null;
      if (normalized.isEmpty) {
        throw const GoogleCodeScannerException(
          kind: GoogleCodeScannerFailureKind.emptyResult,
          code: 'scanner_empty_result',
          canResolvePlayServices: false,
        );
      }
      return normalized;
    } on PlatformException catch (error) {
      throw _scannerExceptionFrom(error);
    } on MissingPluginException {
      throw const GoogleCodeScannerException(
        kind: GoogleCodeScannerFailureKind.unsupported,
        code: 'scanner_unsupported',
        canResolvePlayServices: false,
      );
    }
  }

  @override
  Future<bool> makePlayServicesAvailable() async {
    try {
      return await _channel.invokeMethod<bool>('makePlayServicesAvailable') ??
          false;
    } on PlatformException catch (error) {
      throw _scannerExceptionFrom(error);
    } on MissingPluginException {
      throw const GoogleCodeScannerException(
        kind: GoogleCodeScannerFailureKind.unsupported,
        code: 'scanner_unsupported',
        canResolvePlayServices: false,
      );
    }
  }

  GoogleCodeScannerException _scannerExceptionFrom(PlatformException error) {
    final details = error.details;
    final canResolve = details is Map && details['resolvable'] == true;
    return GoogleCodeScannerException(
      kind: _failureKindFor(error.code),
      code: error.code,
      canResolvePlayServices: canResolve,
    );
  }

  GoogleCodeScannerFailureKind _failureKindFor(String code) {
    return switch (code) {
      'play_services_unavailable' =>
        GoogleCodeScannerFailureKind.playServicesUnavailable,
      'play_services_update_required' =>
        GoogleCodeScannerFailureKind.playServicesUpdateRequired,
      'scanner_module_unavailable' =>
        GoogleCodeScannerFailureKind.moduleUnavailable,
      'scanner_permission_denied' =>
        GoogleCodeScannerFailureKind.permissionDenied,
      'scanner_pipeline_failure' =>
        GoogleCodeScannerFailureKind.pipelineFailure,
      'scanner_busy' => GoogleCodeScannerFailureKind.busy,
      'scanner_unsupported' => GoogleCodeScannerFailureKind.unsupported,
      'scanner_empty_result' => GoogleCodeScannerFailureKind.emptyResult,
      _ => GoogleCodeScannerFailureKind.unknown,
    };
  }
}
