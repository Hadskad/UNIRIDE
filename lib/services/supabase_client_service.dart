import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:flutter/foundation.dart';

class SupabaseClientService {
  static const Duration defaultRealtimeTimeout = Duration(seconds: 20);

  SupabaseClientService.fromEnvironment()
    : url = _readConfiguredUrl(),
      publishableKey = _readConfiguredPublishableKey(),
      realtimeTimeout = defaultRealtimeTimeout;

  final String? url;
  final String? publishableKey;
  SupabaseClient? client;
  bool ownsInitializedInstance = false;
  final Duration realtimeTimeout;
  bool _disposed = false;
  Future<void>? _initialization;

  bool get isConfigured => client != null;
  bool get canInitialize =>
      (url?.trim().isNotEmpty ?? false) &&
      (publishableKey?.trim().isNotEmpty ?? false);

  static String? _readConfiguredUrl() {
    final raw = const String.fromEnvironment('UNIRIDE_SUPABASE_URL').trim();
    return raw.isEmpty ? null : raw;
  }

  static String? _readConfiguredPublishableKey() {
    final raw = const String.fromEnvironment(
      'UNIRIDE_SUPABASE_PUBLISHABLE_KEY',
    ).trim();
    return raw.isEmpty ? null : raw;
  }

  Future<void> ensureInitialized() {
    final existing = _initialization;
    if (existing != null) return existing;
    if (_disposed || isConfigured || !canInitialize) {
      return Future<void>.value();
    }

    final initialization = _initialize();
    _initialization = initialization;
    return initialization.whenComplete(() {
      if (identical(_initialization, initialization)) {
        _initialization = null;
      }
    });
  }

  Future<void> _initialize() async {
    final configuredUrl = url;
    final configuredKey = publishableKey;
    if (_disposed ||
        configuredUrl == null ||
        configuredKey == null ||
        configuredUrl.trim().isEmpty ||
        configuredKey.trim().isEmpty) {
      return;
    }

    // Give private-channel auth joins more headroom than the library default.
    await Supabase.initialize(
      url: configuredUrl,
      anonKey: configuredKey,
      realtimeClientOptions: RealtimeClientOptions(
        logLevel: kReleaseMode ? null : RealtimeLogLevel.info,
        timeout: defaultRealtimeTimeout,
      ),
    );
    client = Supabase.instance.client;
    ownsInitializedInstance = true;
  }

  Future<void> dispose() async {
    if (_disposed || !ownsInitializedInstance || !isConfigured) return;
    _disposed = true;
    await Supabase.instance.dispose();
  }
}
